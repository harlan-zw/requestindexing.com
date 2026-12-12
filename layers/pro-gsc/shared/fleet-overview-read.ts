import type { ComparisonCoverage, ComparisonCoveragePlan, CoverageWindow } from './comparison-coverage'
import { resolveCohortComparisonCoverage, resolveComparisonCoverage } from './comparison-coverage'

export const FLEET_OVERVIEW_CONCURRENCY = 4
export const FLEET_OVERVIEW_MAX_RETRIES = 2

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 502, 503, 504])
const MIN_RETRY_AFTER_MS = 400
const MAX_RETRY_AFTER_MS = 3_500
const RETRY_JITTER_MS = 250

export type FleetReadOutcome<T> = { _tag: 'ok', data: T } | { _tag: 'err', error: unknown }

export interface FleetDailyRow {
  date: string
  clicks: number
  impressions: number
  position: number
  ctr: number
}

export interface FleetDetailPayload {
  daily?: FleetDailyRow[]
  previousDaily?: FleetDailyRow[]
  totals?: Record<string, number>
  previousTotals?: Record<string, number>
}

export interface FleetCoveragePayload {
  searchType: string
  coveragePlan: ComparisonCoveragePlan & { requested: CoverageWindow }
}

export type FleetSiteGscReadResult
  = | {
    _tag: 'ok'
    dates: FleetDailyRow[]
    prevDates: FleetDailyRow[] | null
    comparisonCoverage: ComparisonCoverage
    comparisonCoverageFailed: boolean
  }
  | {
    _tag: 'err'
    error: unknown
    comparisonCoverage: ComparisonCoverage
    comparisonCoverageFailed: boolean
  }
  | { _tag: 'aborted' }

export interface FleetRetryOptions {
  maxRetries?: number
  signal?: AbortSignal
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
}

export interface FleetSiteGscReadInput extends FleetRetryOptions {
  siteId: string
  current: CoverageWindow
  previous: CoverageWindow | null
  readCoverage: (siteId: string, start: string, end: string) => Promise<FleetReadOutcome<FleetCoveragePayload>>
  readDetail: (siteId: string, current: CoverageWindow, previous: CoverageWindow | null) => Promise<FleetReadOutcome<FleetDetailPayload>>
  /** Invoked when a combined `q + qc` read hits a 409 coverage race so callers can evict cached coverage. */
  onCoverageMismatch?: (siteId: string) => void
}

interface ErrorLike {
  name?: unknown
  type?: unknown
  status?: unknown
  statusCode?: unknown
  response?: { headers?: { get?: (name: string) => string | null } }
  cause?: unknown
}

const NON_RETRYABLE_RPC_TYPES = new Set([
  'validation',
  'request-validation',
  'response-validation',
  'schema-load',
])

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const candidate = error as ErrorLike
  if (candidate.name === 'AbortError' || candidate.type === 'aborted')
    return true
  return candidate.cause !== undefined && candidate.cause !== error && isAbortError(candidate.cause)
}

export function readFleetErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object')
    return null
  const candidate = error as ErrorLike
  const status = typeof candidate.status === 'number'
    ? candidate.status
    : typeof candidate.statusCode === 'number'
      ? candidate.statusCode
      : null
  if (status !== null)
    return status
  if (candidate.cause && candidate.cause !== error)
    return readFleetErrorStatus(candidate.cause)
  return null
}

/**
 * True when a fleet read failed with a transient capacity or transport error
 * (503/429/502/504/408 or a non-aborted network drop/timeout) that may clear on retry.
 */
export function isRetryableFleetReadError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || isAbortError(error))
    return false
  const candidate = error as ErrorLike
  if (typeof candidate.type === 'string' && NON_RETRYABLE_RPC_TYPES.has(candidate.type))
    return false
  if (candidate.type === 'connection' || candidate.type === 'timeout')
    return true
  const status = readFleetErrorStatus(error)
  if (status !== null)
    return RETRYABLE_HTTP_STATUSES.has(status)
  return candidate.type === 'fetch' || candidate.name === 'TimeoutError'
}

function readRetryAfterHeader(error: unknown): string | null {
  if (!error || typeof error !== 'object')
    return null
  const candidate = error as ErrorLike
  const value = candidate.response?.headers?.get?.('retry-after') ?? null
  if (value)
    return value
  if (candidate.cause && candidate.cause !== error)
    return readRetryAfterHeader(candidate.cause)
  return null
}

export function parseFleetRetryDelayMs(
  error: unknown,
  attempt: number,
  random: () => number = Math.random,
): number {
  const jitter = Math.floor(Math.max(0, Math.min(1, random())) * RETRY_JITTER_MS)
  const retryAfter = readRetryAfterHeader(error)
  if (retryAfter) {
    const seconds = Number(retryAfter.trim())
    if (Number.isFinite(seconds) && seconds > 0) {
      const clamped = Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(seconds * 1000)))
      return clamped + jitter
    }
  }
  const base = attempt === 0 ? 500 : 1_200
  return base + jitter
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted)
    return Promise.resolve()
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      if (timer !== undefined)
        clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function withFleetTransientRetry<T>(
  run: () => Promise<FleetReadOutcome<T>>,
  options: FleetRetryOptions = {},
): Promise<FleetReadOutcome<T>> {
  const maxRetries = options.maxRetries ?? FLEET_OVERVIEW_MAX_RETRIES
  const sleep = options.sleep ?? abortableSleep
  const random = options.random ?? Math.random

  let attempt = 0
  while (true) {
    const outcome = await run()
    if (outcome._tag === 'ok')
      return outcome
    if (options.signal?.aborted || attempt >= maxRetries || !isRetryableFleetReadError(outcome.error))
      return outcome
    const delayMs = parseFleetRetryDelayMs(outcome.error, attempt, random)
    await sleep(delayMs, options.signal)
    if (options.signal?.aborted)
      return outcome
    attempt++
  }
}

/**
 * Load one Site's Search Console series for the fleet overview.
 *
 * Checks comparison coverage first when comparison is enabled. If both windows
 * are covered, fetches current and comparison in one `/data/detail` request
 * (`q` + `qc`) instead of two parallel requests. Retries transient 503/429
 * capacity responses and falls back to a current-only read if a combined
 * comparison read hits a 409 coverage race.
 */
export async function fetchFleetSiteGsc(input: FleetSiteGscReadInput): Promise<FleetSiteGscReadResult> {
  const retryOpts: FleetRetryOptions = {
    maxRetries: input.maxRetries,
    signal: input.signal,
    sleep: input.sleep,
    random: input.random,
  }

  let coverage: ComparisonCoverage = { _tag: 'Disabled' }
  let coverageFailed = false

  if (input.previous) {
    const coverStart = input.previous.start < input.current.start ? input.previous.start : input.current.start
    const coverEnd = input.previous.end > input.current.end ? input.previous.end : input.current.end
    const coverageOutcome = await withFleetTransientRetry(
      () => input.readCoverage(input.siteId, coverStart, coverEnd),
      retryOpts,
    )
    if (input.signal?.aborted)
      return { _tag: 'aborted' }
    coverageFailed = coverageOutcome._tag === 'err'
    const payload = coverageOutcome._tag === 'ok' ? coverageOutcome.data : null
    const plan = payload?.searchType === 'web'
      && payload.coveragePlan.requested.start === coverStart
      && payload.coveragePlan.requested.end === coverEnd
      ? payload.coveragePlan
      : null
    coverage = resolveComparisonCoverage(input.current, input.previous, plan)
  }

  const requestComparison = coverage._tag === 'Complete' ? input.previous : null
  const detailOutcome = await withFleetTransientRetry(
    () => input.readDetail(input.siteId, input.current, requestComparison),
    retryOpts,
  )
  if (input.signal?.aborted)
    return { _tag: 'aborted' }

  // If a combined `q + qc` read hits a 409 race between the coverage cache and
  // registered-host admission, retry current-only so the Site's primary figures
  // still render while marking comparison unavailable.
  if (detailOutcome._tag === 'err' && requestComparison && readFleetErrorStatus(detailOutcome.error) === 409) {
    input.onCoverageMismatch?.(input.siteId)
    const fallbackOutcome = await withFleetTransientRetry(
      () => input.readDetail(input.siteId, input.current, null),
      retryOpts,
    )
    if (input.signal?.aborted)
      return { _tag: 'aborted' }
    if (fallbackOutcome._tag === 'err') {
      return {
        _tag: 'err',
        error: fallbackOutcome.error,
        comparisonCoverage: { _tag: 'Unavailable', reason: 'read-failed' },
        comparisonCoverageFailed: false,
      }
    }
    return {
      _tag: 'ok',
      dates: fallbackOutcome.data.daily ?? [],
      prevDates: null,
      comparisonCoverage: { _tag: 'Unavailable', reason: 'read-failed' },
      comparisonCoverageFailed: false,
    }
  }

  if (detailOutcome._tag === 'err') {
    return {
      _tag: 'err',
      error: detailOutcome.error,
      comparisonCoverage: requestComparison ? { _tag: 'Unavailable', reason: 'read-failed' } : coverage,
      comparisonCoverageFailed: coverageFailed,
    }
  }

  // Legacy/live-proxy `/data/detail` paths can answer HTTP 200 with `daily` and
  // `previousTotals` while omitting `previousDaily`. Fall back to a single-window
  // previous read inside the same concurrency slot before marking Unavailable.
  if (requestComparison && !detailOutcome.data.previousDaily) {
    const prevOutcome = await withFleetTransientRetry(
      () => input.readDetail(input.siteId, requestComparison, null),
      retryOpts,
    )
    if (input.signal?.aborted)
      return { _tag: 'aborted' }
    if (prevOutcome._tag === 'err') {
      return {
        _tag: 'ok',
        dates: detailOutcome.data.daily ?? [],
        prevDates: null,
        comparisonCoverage: { _tag: 'Unavailable', reason: 'read-failed' },
        comparisonCoverageFailed: false,
      }
    }
    return {
      _tag: 'ok',
      dates: detailOutcome.data.daily ?? [],
      prevDates: prevOutcome.data.daily ?? [],
      comparisonCoverage: coverage,
      comparisonCoverageFailed: false,
    }
  }

  return {
    _tag: 'ok',
    dates: detailOutcome.data.daily ?? [],
    prevDates: requestComparison ? detailOutcome.data.previousDaily ?? null : null,
    comparisonCoverage: coverage,
    comparisonCoverageFailed: coverageFailed,
  }
}

export interface FleetComparisonEntryLike {
  gsc: unknown
  gscLoading: boolean
  gscError?: unknown
  comparisonCoverage?: ComparisonCoverage
  comparisonCoverageFailed?: boolean
}

/**
 * Resolve fleet comparison coverage for the active cohort without letting
 * settled-error Sites (already excluded from partial rollup totals and named
 * by the partial-error strip) trigger a contradictory comparison notice.
 */
export function resolveIncludedFleetComparison(
  entries: readonly (FleetComparisonEntryLike | undefined)[],
  compareEnabled: boolean,
): { coverage: ComparisonCoverage, failed: boolean } {
  if (!compareEnabled || entries.length === 0)
    return { coverage: { _tag: 'Disabled' }, failed: false }

  const active = entries.filter((entry) => {
    if (!entry || entry.gscLoading || entry.gsc)
      return true
    return !entry.gscError
  })

  if (active.length === 0)
    return { coverage: { _tag: 'Disabled' }, failed: false }

  return {
    coverage: resolveCohortComparisonCoverage(active.map(entry => entry?.comparisonCoverage), true),
    failed: active.some(entry => Boolean(entry?.comparisonCoverageFailed)),
  }
}

/**
 * Site IDs that need a retry: Sites whose primary read failed, plus ready
 * Sites whose comparison read or comparison coverage check failed.
 */
export function collectRetryableFleetSiteIds(
  sites: readonly { id: string }[],
  siteData: ReadonlyMap<string, FleetComparisonEntryLike>,
  compareEnabled: boolean,
): string[] {
  const ids: string[] = []
  for (const site of sites) {
    const entry = siteData.get(site.id)
    if (!entry || entry.gscLoading)
      continue
    const primaryFailed = !entry.gsc && Boolean(entry.gscError)
    const comparisonFailed = compareEnabled && Boolean(entry.gsc) && (
      entry.comparisonCoverage?._tag === 'Unavailable'
      || Boolean(entry.comparisonCoverageFailed)
    )
    if (primaryFailed || comparisonFailed)
      ids.push(site.id)
  }
  return ids
}

/**
 * True when the comparison notice is showing a retryable read/coverage failure
 * (never when the notice reports genuinely `Incomplete` coverage).
 */
export function canRetryFleetComparison(
  coverage: ComparisonCoverage,
  coverageFailed: boolean,
  loadingCount: number,
  retryableSiteCount: number,
): boolean {
  if (loadingCount > 0 || retryableSiteCount === 0)
    return false
  return coverage._tag === 'Unavailable' || (coverage._tag === 'Unknown' && coverageFailed)
}
