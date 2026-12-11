import type { CompareMode } from '@gscdump/sdk/period'

export interface CoverageWindow { start: string, end: string }
export interface ComparisonCoveragePlan {
  tables: Array<{ required: boolean, coveredSpans: CoverageWindow[] }>
}
export interface WindowDayCoverage {
  requestedDays: number
  coveredDays: number
  /** Visual coverage cells (oldest first, at most 28 cells). */
  cells: boolean[]
  partial: boolean
}
export type ComparisonCoverage
  = | { _tag: 'Disabled' }
    | { _tag: 'Unknown' }
    | { _tag: 'Complete' }
    | { _tag: 'Unavailable', reason: 'read-failed' }
    | { _tag: 'Incomplete', window: 'current' | 'comparison' }

const DAY_MS = 86_400_000
const MAX_VISUAL_CELLS = 28

function isoDayAt(startMs: number, offsetDays: number): string {
  return new Date(startMs + offsetDays * DAY_MS).toISOString().slice(0, 10)
}

/**
 * Measure day-level coverage strictly within `window` from the ledger plan.
 * Returns null when no required tables are present or the window is invalid.
 */
export function resolveWindowCoverage(
  window: CoverageWindow,
  plan: ComparisonCoveragePlan | null | undefined,
): WindowDayCoverage | null {
  const required = plan?.tables.filter(table => table.required)
  if (!required?.length)
    return null
  const startMs = Date.parse(`${window.start}T00:00:00Z`)
  const endMs = Date.parse(`${window.end}T00:00:00Z`)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs)
    return null
  const requestedDays = Math.floor((endMs - startMs) / DAY_MS) + 1
  if (requestedDays <= 0)
    return null

  const coveredMask = Array.from<boolean>({ length: requestedDays })
  let coveredDays = 0
  for (let i = 0; i < requestedDays; i++) {
    const day = isoDayAt(startMs, i)
    const covered = required.every(table => table.coveredSpans.some(span => span.start <= day && span.end >= day))
    coveredMask[i] = covered
    if (covered)
      coveredDays++
  }

  let cells: boolean[]
  if (requestedDays <= MAX_VISUAL_CELLS) {
    cells = coveredMask
  }
  else {
    cells = Array.from({ length: MAX_VISUAL_CELLS }, (_, cellIndex) => {
      const from = Math.floor((cellIndex * requestedDays) / MAX_VISUAL_CELLS)
      const to = Math.max(from + 1, Math.floor(((cellIndex + 1) * requestedDays) / MAX_VISUAL_CELLS))
      let coveredInBucket = 0
      for (let i = from; i < to; i++) {
        if (coveredMask[i])
          coveredInBucket++
      }
      return coveredInBucket * 2 >= (to - from)
    })
  }

  return {
    requestedDays,
    coveredDays,
    cells,
    partial: coveredDays < requestedDays,
  }
}

// Each ledger span includes successful zero-row days. Result rows and outer
// min/max bounds cannot distinguish those days from missing sync history.
function holdsWindow(spans: readonly CoverageWindow[], window: CoverageWindow): boolean {
  return spans.some(span => span.start <= window.start && span.end >= window.end)
}

export function resolveComparisonCoverage(current: CoverageWindow, comparison: CoverageWindow | null, plan: ComparisonCoveragePlan | null | undefined): ComparisonCoverage {
  if (!comparison)
    return { _tag: 'Disabled' }
  const required = plan?.tables.filter(table => table.required)
  if (!required?.length)
    return { _tag: 'Unknown' }
  if (!required.every(table => holdsWindow(table.coveredSpans, current)))
    return { _tag: 'Incomplete', window: 'current' }
  if (!required.every(table => holdsWindow(table.coveredSpans, comparison)))
    return { _tag: 'Incomplete', window: 'comparison' }
  return { _tag: 'Complete' }
}

/**
 * The comparison a read carries. The read starts with the selected comparison
 * while coverage checks, so a Complete answer needs no second read. Only a
 * refusal drops the comparison. `comparisonShown` decides whether it shows.
 */
export function resolveComparisonReadMode(selected: CompareMode, coverage: ComparisonCoverage): CompareMode {
  return coverage._tag === 'Incomplete' || coverage._tag === 'Unavailable' ? 'none' : selected
}

/** Whether a read's comparison may show. Only Complete coverage certifies it. */
export function comparisonShown(coverage: ComparisonCoverage): boolean {
  return coverage._tag === 'Complete'
}

// An aggregate must compare the same Sites in both windows. Dropping only one
// unsupported previous total would compare different populations.
export function resolveCohortComparisonCoverage(states: readonly (ComparisonCoverage | undefined)[], enabled: boolean): ComparisonCoverage {
  if (!enabled)
    return { _tag: 'Disabled' }
  const incomplete = states.find(state => state?._tag === 'Incomplete')
  if (incomplete)
    return incomplete
  const unavailable = states.find(state => state?._tag === 'Unavailable')
  if (unavailable)
    return unavailable
  return states.length > 0 && states.every(state => state?._tag === 'Complete')
    ? { _tag: 'Complete' }
    : { _tag: 'Unknown' }
}

/**
 * Factual comparison-coverage notice copy. When a Fleet rollup hides cohort
 * growth while individual covered Site rows still render growth, state that
 * distinction instead of claiming all growth values are hidden.
 */
export function comparisonNoticeMessage(input: {
  coverage: ComparisonCoverage
  failed?: boolean
  partialSiteComparison?: boolean
}): string | null {
  const { coverage, failed = false, partialSiteComparison = false } = input
  if (coverage._tag === 'Complete' || coverage._tag === 'Disabled')
    return null
  if (partialSiteComparison) {
    if (coverage._tag === 'Unavailable')
      return 'Fleet totals hide growth because comparison data could not load for every Site. Covered Site rows still show growth. Reload to try again.'
    if (coverage._tag === 'Incomplete') {
      return coverage.window === 'current'
        ? 'Fleet totals hide growth because at least one Site lacks the full selected period. Covered Site rows still show growth.'
        : 'Fleet totals hide growth because at least one Site lacks the full comparison period. Covered Site rows still show growth.'
    }
    return failed
      ? 'Fleet totals hide growth because comparison coverage could not be checked for every Site. Covered Site rows still show growth. Reload to try again.'
      : 'Checking comparison coverage across Sites. Fleet totals hide growth until every Site covers both periods.'
  }
  if (coverage._tag === 'Unavailable')
    return 'Comparison data could not load. Growth values are hidden. Reload to try again.'
  if (coverage._tag === 'Incomplete') {
    return coverage.window === 'current'
      ? 'Comparison is unavailable because the record does not cover the full selected period. Growth values are hidden.'
      : 'Comparison is unavailable because the record does not cover the full comparison period. Growth values are hidden.'
  }
  return failed
    ? 'Comparison coverage could not be checked. Growth values are hidden. Reload to try again.'
    : 'Checking comparison coverage. Growth values are hidden until both periods are covered.'
}
