import type { BingDataTotalsV1, BingDataV1, BingSitemapViewV1, BingSiteStateV1 } from '@gscdump/contracts/v1/http'
import type { DateRangeResult, Period } from '@gscdump/sdk/period'
import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import type { FleetGscTotals, FleetSortDirection } from './fleet-search-console'
import { isCustomPeriod, periodToDateRange } from '@gscdump/sdk/period'
import { computeFleetMetricDelta } from './fleet-search-console'
import { extractPagePath } from './fleet-search-console-dimensions'

export type FleetBingCrawlData = Extract<BingDataV1, { dataset: 'crawl' }>

export const FLEET_BING_PERFORMANCE_PATHS = [
  '/pro/dashboard/webmaster-tools/overview',
  '/pro/dashboard/webmaster-tools/queries',
  '/pro/dashboard/webmaster-tools/pages',
] as const

export const FLEET_BING_INDEXING_PATHS = [
  '/pro/dashboard/webmaster-tools/indexing',
] as const

function siteSurfacePath(siteId: string, surface: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}/${surface}`
}

export const FLEET_BING_PATHS = [
  ...FLEET_BING_PERFORMANCE_PATHS,
  ...FLEET_BING_INDEXING_PATHS,
] as const

/** True when `path` is one of the Across Sites Bing Performance sibling views. */
export function isFleetBingPerformancePath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '')
  return (FLEET_BING_PERFORMANCE_PATHS as readonly string[]).includes(normalized)
}

/** True when `path` is an Across Sites Bing Indexing view. */
export function isFleetBingIndexingPath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '')
  return (FLEET_BING_INDEXING_PATHS as readonly string[]).includes(normalized)
}

/** True when `path` is any Across Sites Bing Webmaster Tools view. */
export function isFleetBingPath(path: string): boolean {
  return isFleetBingPerformancePath(path) || isFleetBingIndexingPath(path)
}

export type FleetBingMetricKey = 'clicks' | 'impressions' | 'ctr'
export type FleetBingSortKey = 'site' | 'clicks' | 'impressions' | 'ctr'
export type FleetBingDimensionKind = 'keywords' | 'pages'
export type FleetBingDimensionSortKey = 'label' | 'site' | 'clicks' | 'impressions' | 'ctr' | 'position'
export type FleetBingIndexingMetricKey = 'inIndex' | 'crawledPages' | 'crawlErrors' | 'blockedByRobotsTxt'
export type FleetBingIndexingSortKey = 'site' | 'inIndex' | 'crawledPages' | 'crawlErrors' | 'blockedByRobotsTxt' | 'sitemap'

export interface FleetBingSiteInput {
  /** App public Site id, used in `/pro/dashboard/sites/:id/...` routes. */
  id: string
  /** Engine Site id (`s_...`), used for gscdump v1 proxy reads and Bing fleet matching. */
  gscdumpSiteId: string | null
  label: string
  hostname: string
}

export interface FleetBingDailyRow {
  date: string
  clicks: number
  impressions: number
  ctr: number
}

export interface FleetBingTotals {
  clicks: number
  impressions: number
  /** Null when impressions are 0. */
  ctr: number | null
}

export interface FleetBingTrafficPayload {
  status: 'loading' | 'ready' | 'error'
  sync: BingDataV1['sync'] | null
  rows: readonly { date: string, clicks: number, impressions: number }[]
  /** Windows that succeeded for this Site; narrower than requested when a comparison fetch failed. */
  fetchedWindows?: readonly BingFetchDateWindow[]
  /** True when the current window succeeded but a separate comparison window fetch failed. */
  comparisonFailed?: boolean
  error: unknown
}

export interface FleetBingSetupAction {
  verb: 'Connect Bing' | 'Link Site' | 'Verify' | 'Reconnect Bing'
  label: string
  tone: 'neutral' | 'warning'
  to: string
}

export type FleetBingFreshness
  = | { _tag: 'delayed', label: string, tone: 'warning' }
    | { _tag: 'synced', date: string, label: string, tone: 'neutral' | 'warning' }
    | { _tag: 'awaiting-data', label: string, tone: 'neutral' }
    | { _tag: 'setup', label: string, tone: 'neutral' | 'warning' }

export interface FleetBingRollup {
  current: FleetBingTotals | null
  previous: FleetBingTotals | null
  deltas: Record<FleetBingMetricKey, MetricDelta>
  collectingCount: number
  readyCount: number
  awaitingCount: number
  loadingCount: number
  errorCount: number
  unlinkedCount: number
  totalCount: number
  delayedCount: number
  comparisonFailedCount: number
  canCompare: boolean
  complete: boolean
  partial: boolean
  partialCoverage: boolean
}

export interface FleetBingSiteRow {
  site: FleetBingSiteInput
  status: 'loading' | 'error' | 'ready' | 'awaiting' | 'unlinked'
  setup: FleetBingSetupAction | null
  current: FleetBingTotals | null
  previous: FleetBingTotals | null
  deltas: Record<FleetBingMetricKey, MetricDelta>
  clicksSharePct: number | null
  impressionsSharePct: number | null
  sparkline: Record<FleetBingMetricKey, number[]>
  prevSparkline: Record<FleetBingMetricKey, number[]>
  freshness: FleetBingFreshness
  delayed: boolean
}

export interface FleetBingDimensionPayload {
  status: 'loading' | 'ready' | 'error'
  sync: BingDataTotalsV1['sync'] | null
  rows: readonly (
    | { keyword: string, clicks: number, impressions: number, averageImpressionPosition: number | null }
    | { page: string, clicks: number, impressions: number, averageImpressionPosition: number | null }
  )[]
  error: unknown
}

export interface FleetBingDimensionStatus {
  totalSites: number
  collectingSites: number
  readySites: number
  awaitingSites: number
  loadingSites: number
  delayedSites: number
  failedSites: readonly { site: FleetBingSiteInput, error: unknown }[]
  isInitialLoading: boolean
  isRefreshing: boolean
  allFailed: boolean
  partial: boolean
}

export interface FleetBingQueryRow {
  id: string
  query: string
  site: FleetBingSiteInput
  sitePath: string
  clicks: number
  impressions: number
  ctr: number | null
  position: number | null
  sortLabel: string
  sortSite: string
}

export interface FleetBingPageRow {
  id: string
  page: string
  displayPath: string
  site: FleetBingSiteInput
  sitePath: string
  clicks: number
  impressions: number
  ctr: number | null
  position: number | null
  sortLabel: string
  sortSite: string
}

export interface FleetBingCrawlPayload {
  status: 'loading' | 'ready' | 'error'
  data: FleetBingCrawlData | null
  error: unknown
}

export interface FleetBingIndexingDailyRow {
  date: string
  inIndex: number
  crawledPages: number
  crawlErrors: number
  blockedByRobotsTxt: number
}

export interface FleetBingStatusCodeCount {
  label: string
  value: number
}

export interface FleetBingIndexingTotals {
  inIndex: number
  inIndexChange7d: number | null
  crawledPages7d: number
  crawlErrors7d: number
  /** Number of reported days included in `crawledPages7d` and `crawlErrors7d` (1..7). */
  crawlWindowDays: number
  blockedByRobotsTxt: number
  inLinks: number
}

export interface FleetBingIndexingRollup {
  totals: FleetBingIndexingTotals | null
  daily: FleetBingIndexingDailyRow[]
  statusCodes: FleetBingStatusCodeCount[]
  latestDate: string | null
  sitemapsSubmitted: number
  sitemapsMissing: number
  collectingCount: number
  readyCount: number
  loadingCount: number
  errorCount: number
  unlinkedCount: number
  totalCount: number
  delayedCount: number
}

export interface FleetBingIndexingSiteRow {
  site: FleetBingSiteInput
  status: 'loading' | 'error' | 'ready' | 'empty' | 'unlinked'
  setup: FleetBingSetupAction | null
  latestDate: string | null
  inIndex: number | null
  inIndexChange7d: number | null
  inIndexSharePct: number | null
  crawledPages7d: number | null
  crawlErrors7d: number | null
  crawlWindowDays: number | null
  blockedByRobotsTxt: number | null
  inLinks: number | null
  sitemap: BingSitemapViewV1 | null
  sparkline: Record<FleetBingIndexingMetricKey, number[]>
  freshness: FleetBingFreshness
  delayed: boolean
}

const NONE_DELTA: MetricDelta = { _tag: 'none' }
const DAY_MS = 86_400_000
const MAX_BING_FETCH_DAYS = 366
const STALE_SYNC_DAYS = 4
const BING_INTEGRATION_PATH = '/pro/dashboard/integrations#bing'

const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

function emptyDeltas(): Record<FleetBingMetricKey, MetricDelta> {
  return {
    clicks: NONE_DELTA,
    impressions: NONE_DELTA,
    ctr: NONE_DELTA,
  }
}

function toGscTotals(totals: FleetBingTotals | null | undefined): FleetGscTotals | null {
  if (!totals)
    return null
  return {
    clicks: totals.clicks,
    impressions: totals.impressions,
    ctr: totals.ctr,
    position: null,
  }
}

export function computeFleetBingDeltas(
  current: FleetBingTotals | null | undefined,
  previous: FleetBingTotals | null | undefined,
): Record<FleetBingMetricKey, MetricDelta> {
  if (!current || !previous)
    return emptyDeltas()
  const cur = toGscTotals(current)
  const prev = toGscTotals(previous)
  return {
    clicks: computeFleetMetricDelta('clicks', cur, prev),
    impressions: computeFleetMetricDelta('impressions', cur, prev),
    ctr: computeFleetMetricDelta('ctr', cur, prev),
  }
}

function nonNegative(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function formatUtcShortDay(isoDate: string): string {
  const parsed = Date.parse(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(parsed))
    return isoDate
  return shortDateFormatter.format(new Date(parsed))
}

function diffIsoDays(olderIso: string, newerIso: string): number | null {
  const older = Date.parse(`${olderIso}T00:00:00Z`)
  const newer = Date.parse(`${newerIso}T00:00:00Z`)
  if (!Number.isFinite(older) || !Number.isFinite(newer))
    return null
  return Math.max(0, Math.floor((newer - older) / DAY_MS))
}

function sharePercent(part: number, total: number | null | undefined): number | null {
  if (total == null || !(total > 0) || !(part >= 0))
    return null
  return Math.round((part / total) * 100)
}

export interface BingFetchDateWindow {
  startDate: string
  endDate: string
}

function shiftIsoDate(day: string, deltaDays: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`)
  if (!Number.isFinite(ms))
    return day
  return new Date(ms + deltaDays * DAY_MS).toISOString().slice(0, 10)
}

function inclusiveDaySpan(start: string, end: string): number {
  const days = diffIsoDays(start, end)
  return days == null ? MAX_BING_FETCH_DAYS + 1 : days + 1
}

function clampBingFetchWindow(start: string, end: string): BingFetchDateWindow {
  if (inclusiveDaySpan(start, end) <= MAX_BING_FETCH_DAYS)
    return { startDate: start, endDate: end }
  return { startDate: shiftIsoDate(end, 1 - MAX_BING_FETCH_DAYS), endDate: end }
}

/**
 * True when a Bing dataset payload has completed at least one successful sync,
 * even when Bing returned zero rows (`providerStartDate` / `providerEndDate` null).
 */
export function hasBingCompletedSync(
  payload: Pick<FleetBingTrafficPayload, 'status' | 'sync'> | null | undefined,
): boolean {
  if (!payload || payload.status !== 'ready' || !payload.sync)
    return false
  if (payload.sync._tag === 'ready' || payload.sync._tag === 'unavailable')
    return Boolean(payload.sync.observedAt)
  return false
}

/** True when a Bing payload has a stored snapshot with provider bounds. */
export function hasBingTrafficSnapshot(
  payload: Pick<FleetBingTrafficPayload, 'status' | 'sync'> | null | undefined,
): boolean {
  return Boolean(
    hasBingCompletedSync(payload)
    && payload?.sync
    && payload.sync._tag !== 'missing'
    && payload.sync.providerStartDate
    && payload.sync.providerEndDate,
  )
}

/**
 * Latest common provider end date across linked Sites that have a snapshot.
 * Anchoring preset periods to this date keeps comparisons aligned when Bing
 * reports 1 to 2 days behind UTC today.
 */
const BING_ROLLING_PRESETS: ReadonlySet<string> = new Set(['7d', '28d', '3m', '6m', '12m'])
const BING_PARTIAL_CALENDAR_PRESETS: ReadonlySet<string> = new Set(['this-week', 'this-month', 'this-quarter', 'this-year'])

/**
 * Resolve a Bing reporting date range. Rolling presets (`7d`, `28d`, `3m`, `6m`,
 * `12m`) anchor to `anchorDate` so they end on the latest recorded Bing day.
 * Calendar presets (`last-month`, `this-month`, `this-week`, etc.) resolve
 * against the actual current UTC date so provider lag never shifts them into
 * the wrong month, with in-progress presets capped to `anchorDate` when it
 * falls inside the active period.
 */
export function resolveFleetBingDateRange(
  period: Period,
  anchorDate: string | null,
  now: Date = new Date(),
): DateRangeResult {
  if (isCustomPeriod(period))
    return periodToDateRange(period, { stableData: false })

  if (BING_ROLLING_PRESETS.has(period)) {
    const anchorMs = anchorDate ? Date.parse(`${anchorDate}T12:00:00Z`) : Number.NaN
    if (Number.isFinite(anchorMs)) {
      // `periodToDateRange(..., { stableData: false })` anchors `end` to `today - 1d`,
      // so advancing `now` by 1 day pins rolling presets to `anchorDate`.
      return periodToDateRange(period, {
        stableData: false,
        timezone: 'UTC',
        now: new Date(anchorMs + DAY_MS),
      })
    }
    return periodToDateRange(period, { stableData: false, timezone: 'UTC', now })
  }

  // Advance `now` by +1d because `periodToDateRange(..., { stableData: false })`
  // computes `endIso = today - 1d`, keeping calendar boundaries on the actual UTC date.
  const calendarRange = periodToDateRange(period, {
    stableData: false,
    timezone: 'UTC',
    now: new Date(now.getTime() + DAY_MS),
  })

  if (
    anchorDate
    && BING_PARTIAL_CALENDAR_PRESETS.has(period)
    && anchorDate >= calendarRange.start
    && anchorDate < calendarRange.end
  ) {
    return periodToDateRange(`custom:${calendarRange.start}:${anchorDate}`, { stableData: false })
  }

  return calendarRange
}

export function resolveFleetBingAnchorDate(
  sites: readonly Pick<FleetBingSiteInput, 'id'>[],
  collectingIds: ReadonlySet<string>,
  payloads: ReadonlyMap<string, Pick<FleetBingTrafficPayload, 'status' | 'sync'>>,
): string | null {
  let minEnd: string | null = null
  for (const site of sites) {
    if (!collectingIds.has(site.id))
      continue
    const payload = payloads.get(site.id)
    // Wait until every collecting Site has settled so partial responses never
    // shift fetch windows mid-flight and restart the cohort read.
    if (!payload || payload.status === 'loading')
      return null
    if (!hasBingTrafficSnapshot(payload) || !payload.sync || payload.sync._tag === 'missing' || !payload.sync.providerEndDate)
      continue
    if (minEnd === null || payload.sync.providerEndDate < minEnd)
      minEnd = payload.sync.providerEndDate
  }
  return minEnd
}

/**
 * Plan one or two <= 366-day Bing traffic fetch windows so both the active
 * period and year-over-year comparisons fit without truncating retained rows.
 */
export function resolveFleetBingFetchWindows(
  window: { start: string, end: string },
  compareWindow: { start: string, end: string } | null,
  anchor: BingFetchDateWindow,
): BingFetchDateWindow[] {
  const primaryStart = window.start < anchor.startDate ? window.start : anchor.startDate
  const primaryEnd = window.end > anchor.endDate ? window.end : anchor.endDate
  const primary = inclusiveDaySpan(primaryStart, primaryEnd) <= MAX_BING_FETCH_DAYS
    ? { startDate: primaryStart, endDate: primaryEnd }
    : clampBingFetchWindow(window.start, window.end)

  if (!compareWindow)
    return [primary]

  if (primary.startDate <= compareWindow.start && primary.endDate >= compareWindow.end)
    return [primary]

  const mergedStart = compareWindow.start < primary.startDate ? compareWindow.start : primary.startDate
  const mergedEnd = compareWindow.end > primary.endDate ? compareWindow.end : primary.endDate
  if (inclusiveDaySpan(mergedStart, mergedEnd) <= MAX_BING_FETCH_DAYS)
    return [{ startDate: mergedStart, endDate: mergedEnd }]

  return [primary, clampBingFetchWindow(compareWindow.start, compareWindow.end)]
}

function fetchedCoversRange(
  fetched: BingFetchDateWindow | readonly BingFetchDateWindow[] | null | undefined,
  range: { start: string, end: string },
): boolean {
  if (!fetched)
    return true
  const windows = Array.isArray(fetched) ? fetched : [fetched]
  return windows.some(win => win.startDate <= range.start && win.endDate >= range.end)
}

/**
 * True when `window`, the Site's Bing provider bounds, and at least one
 * successful fetch window share at least one common ISO date.
 */
export function bingWindowHasSharedCoverage(
  sync: BingDataV1['sync'] | null | undefined,
  fetched: BingFetchDateWindow | readonly BingFetchDateWindow[] | null | undefined,
  window: { start: string, end: string },
): boolean {
  if (!sync || sync._tag === 'missing' || !sync.providerStartDate || !sync.providerEndDate)
    return false
  const overlapStart = sync.providerStartDate > window.start ? sync.providerStartDate : window.start
  const overlapEnd = sync.providerEndDate < window.end ? sync.providerEndDate : window.end
  if (overlapStart > overlapEnd)
    return false
  if (!fetched)
    return true
  const windows = Array.isArray(fetched) ? fetched : [fetched]
  if (!windows.length)
    return false
  return windows.some(win => win.startDate <= overlapEnd && win.endDate >= overlapStart)
}

/** True when a Site's Bing provider bounds overlap `[start, end]` by at least one day. */
export function bingSyncOverlapsWindow(
  sync: BingDataV1['sync'] | null | undefined,
  start: string,
  end: string,
): boolean {
  return bingWindowHasSharedCoverage(sync, null, { start, end })
}

/** True when a Site's Bing provider bounds cover `[start, end]` inclusively. */
export function bingSyncCoversWindow(
  sync: BingDataV1['sync'] | null | undefined,
  start: string,
  end: string,
): boolean {
  if (!sync || sync._tag === 'missing')
    return false
  if (!sync.providerStartDate || !sync.providerEndDate)
    return false
  return sync.providerStartDate <= start && sync.providerEndDate >= end
}

/** True when both `window` and `compareWindow` fit inside provider bounds and fetched windows. */
export function bingCoversComparisonWindows(
  sync: BingDataV1['sync'] | null | undefined,
  window: { start: string, end: string },
  compareWindow: { start: string, end: string },
  fetchedWindow?: BingFetchDateWindow | readonly BingFetchDateWindow[] | null,
): boolean {
  if (!bingSyncCoversWindow(sync, window.start, window.end))
    return false
  if (!bingSyncCoversWindow(sync, compareWindow.start, compareWindow.end))
    return false
  if (!fetchedCoversRange(fetchedWindow, window))
    return false
  if (!fetchedCoversRange(fetchedWindow, compareWindow))
    return false
  return true
}

/** Resolve the honest setup action for a Site that is not collecting from Bing. */
export function resolveFleetBingSetupAction(
  site: FleetBingSiteInput,
  state: BingSiteStateV1 | undefined,
): FleetBingSetupAction | null {
  switch (state?._tag) {
    case 'collecting':
      return null
    case 'verification-required':
      return {
        verb: 'Verify',
        label: 'Verification required',
        tone: 'warning',
        to: siteSurfacePath(site.id, 'webmaster-tools/crawl'),
      }
    case 'reauthorization-required':
      return {
        verb: 'Reconnect Bing',
        label: 'Reconnect Bing',
        tone: 'warning',
        to: BING_INTEGRATION_PATH,
      }
    case 'linkable':
      return {
        verb: 'Link Site',
        label: 'Ready to link',
        tone: 'neutral',
        to: BING_INTEGRATION_PATH,
      }
    case 'grant-required':
      return state.reason === 'reauthorization-required'
        ? { verb: 'Reconnect Bing', label: 'Reconnect Bing', tone: 'warning', to: BING_INTEGRATION_PATH }
        : { verb: 'Connect Bing', label: 'Bing not connected', tone: 'neutral', to: BING_INTEGRATION_PATH }
    default:
      return {
        verb: 'Connect Bing',
        label: 'Not linked to Bing',
        tone: 'neutral',
        to: BING_INTEGRATION_PATH,
      }
  }
}

export function resolveFleetBingFreshness(
  sync: BingDataV1['sync'] | null | undefined,
  setup: FleetBingSetupAction | null,
  nowDate: string = new Date().toISOString().slice(0, 10),
): FleetBingFreshness {
  if (setup)
    return { _tag: 'setup', label: setup.label, tone: setup.tone }
  if (!sync || sync._tag === 'missing')
    return { _tag: 'awaiting-data', label: 'Awaiting first collection', tone: 'neutral' }
  if (sync._tag === 'unavailable')
    return { _tag: 'delayed', label: 'Collection delayed', tone: 'warning' }
  const date = sync.providerEndDate ?? sync.observedAt.slice(0, 10)
  const daysOld = diffIsoDays(date, nowDate)
  return {
    _tag: 'synced',
    date,
    label: formatUtcShortDay(date),
    tone: daysOld != null && daysOld > STALE_SYNC_DAYS ? 'warning' : 'neutral',
  }
}

/** Filter and sort one Site's Bing daily traffic rows to `[start, end]`. */
export function sliceBingTrafficWindow(
  rows: readonly { date: string, clicks: number, impressions: number }[],
  start: string,
  end: string,
): { totals: FleetBingTotals, daily: FleetBingDailyRow[] } {
  let clicks = 0
  let impressions = 0
  const daily: FleetBingDailyRow[] = []

  const filtered = rows
    .filter(row => row.date >= start && row.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date))

  for (const row of filtered) {
    const c = nonNegative(row.clicks)
    const i = nonNegative(row.impressions)
    clicks += c
    impressions += i
    daily.push({
      date: row.date,
      clicks: c,
      impressions: i,
      ctr: i > 0 ? c / i : 0,
    })
  }

  return {
    totals: {
      clicks,
      impressions,
      ctr: impressions > 0 ? clicks / impressions : null,
    },
    daily,
  }
}

export function buildBingMetricSparkline(
  rows: readonly FleetBingDailyRow[],
  metric: FleetBingMetricKey,
): number[] {
  if (!rows.length)
    return []
  return rows.map((row) => {
    if (metric === 'clicks')
      return row.clicks
    if (metric === 'impressions')
      return row.impressions
    return row.impressions > 0 ? row.ctr * 100 : Number.NaN
  })
}

function buildAllBingSparklines(rows: readonly FleetBingDailyRow[]): Record<FleetBingMetricKey, number[]> {
  return {
    clicks: buildBingMetricSparkline(rows, 'clicks'),
    impressions: buildBingMetricSparkline(rows, 'impressions'),
    ctr: buildBingMetricSparkline(rows, 'ctr'),
  }
}

/**
 * Aggregate Bing daily traffic totals across collecting Sites in `[window.start, window.end]`.
 *
 * Cohort honesty:
 * - While any collecting Site is still loading, `current` stays null so a partial
 *   subset never flashes as the Fleet total.
 * - `previous` and `deltas` appear only when `compareWindow` is provided AND every
 *   ready collecting Site's provider bounds cover `compareWindow`.
 */
export function aggregateFleetBingRollup(
  sites: readonly Pick<FleetBingSiteInput, 'id'>[],
  collectingIds: ReadonlySet<string>,
  payloads: ReadonlyMap<string, FleetBingTrafficPayload>,
  options: {
    window: { start: string, end: string }
    compareWindow: { start: string, end: string } | null
    fetchedWindow?: BingFetchDateWindow | readonly BingFetchDateWindow[] | null
  },
): FleetBingRollup {
  const totalCount = sites.length
  let collectingCount = 0
  let readyCount = 0
  let awaitingCount = 0
  let loadingCount = 0
  let errorCount = 0
  let delayedCount = 0
  let comparisonFailedCount = 0
  let coveredCount = 0
  let clicks = 0
  let impressions = 0
  let prevClicks = 0
  let prevImpressions = 0
  let allReadyCoverCurrent = true
  let allReadyCoverCompare = options.compareWindow !== null

  for (const site of sites) {
    if (!collectingIds.has(site.id))
      continue
    collectingCount++
    const payload = payloads.get(site.id)
    if (!payload || payload.status === 'loading') {
      loadingCount++
      continue
    }
    if (payload.status === 'error') {
      errorCount++
      continue
    }
    if (!hasBingCompletedSync(payload)) {
      awaitingCount++
      continue
    }
    readyCount++
    if (payload.sync?._tag === 'unavailable')
      delayedCount++
    if (payload.comparisonFailed)
      comparisonFailedCount++
    const siteFetched = payload.fetchedWindows ?? options.fetchedWindow
    const overlapsCurrent = bingWindowHasSharedCoverage(payload.sync, siteFetched, options.window)
    if (!fetchedCoversRange(siteFetched, options.window) || !bingSyncCoversWindow(payload.sync, options.window.start, options.window.end))
      allReadyCoverCurrent = false
    if (overlapsCurrent) {
      coveredCount++
      const currentSlice = sliceBingTrafficWindow(payload.rows, options.window.start, options.window.end)
      clicks += currentSlice.totals.clicks
      impressions += currentSlice.totals.impressions
    }
    if (options.compareWindow) {
      if (!payload.comparisonFailed && bingCoversComparisonWindows(payload.sync, options.window, options.compareWindow, siteFetched)) {
        const prevSlice = sliceBingTrafficWindow(payload.rows, options.compareWindow.start, options.compareWindow.end)
        prevClicks += prevSlice.totals.clicks
        prevImpressions += prevSlice.totals.impressions
      }
      else {
        allReadyCoverCompare = false
      }
    }
  }

  const unlinkedCount = Math.max(0, totalCount - collectingCount)
  const partialCoverage = readyCount > 0 && !allReadyCoverCurrent
  const complete = collectingCount > 0 && readyCount === collectingCount && allReadyCoverCurrent
  const partial = readyCount > 0 && (readyCount < collectingCount || partialCoverage)
  const canCompare = options.compareWindow !== null && readyCount > 0 && coveredCount === readyCount && loadingCount === 0 && allReadyCoverCompare

  if (collectingCount === 0 || loadingCount > 0 || readyCount === 0 || coveredCount === 0) {
    return {
      current: null,
      previous: null,
      deltas: emptyDeltas(),
      collectingCount,
      readyCount,
      awaitingCount,
      loadingCount,
      errorCount,
      unlinkedCount,
      totalCount,
      delayedCount,
      comparisonFailedCount,
      canCompare: false,
      complete,
      partial,
      partialCoverage,
    }
  }

  const current: FleetBingTotals = {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
  }
  const previous: FleetBingTotals | null = canCompare
    ? {
        clicks: prevClicks,
        impressions: prevImpressions,
        ctr: prevImpressions > 0 ? prevClicks / prevImpressions : null,
      }
    : null

  return {
    current,
    previous,
    deltas: computeFleetBingDeltas(current, previous),
    collectingCount,
    readyCount,
    awaitingCount,
    loadingCount,
    errorCount,
    unlinkedCount,
    totalCount,
    delayedCount,
    comparisonFailedCount,
    canCompare,
    complete,
    partial,
    partialCoverage,
  }
}

/**
 * Aggregate Bing daily traffic rows across ready collecting Sites with a stored
 * snapshot, sorted ascending by date. Sites awaiting their first snapshot are
 * excluded rather than blanking the Fleet series; dates outside the common
 * provider bounds across Sites with snapshots are omitted so shorter coverage
 * never draws a false Fleet drop.
 */
export function aggregateFleetBingDailySeries(
  sites: readonly Pick<FleetBingSiteInput, 'id'>[],
  collectingIds: ReadonlySet<string>,
  payloads: ReadonlyMap<string, FleetBingTrafficPayload>,
  window: { start: string, end: string },
): FleetBingDailyRow[] {
  const readyPayloads: FleetBingTrafficPayload[] = []
  let commonStart = window.start
  let commonEnd = window.end

  for (const site of sites) {
    if (!collectingIds.has(site.id))
      continue
    const payload = payloads.get(site.id)
    if (!hasBingTrafficSnapshot(payload) || !payload?.sync || payload.sync._tag === 'missing')
      continue
    readyPayloads.push(payload)
    if (payload.sync.providerStartDate! > commonStart)
      commonStart = payload.sync.providerStartDate!
    if (payload.sync.providerEndDate! < commonEnd)
      commonEnd = payload.sync.providerEndDate!
  }

  if (!readyPayloads.length || commonStart > commonEnd)
    return []

  const byDate = new Map<string, { clicks: number, impressions: number }>()
  for (const payload of readyPayloads) {
    for (const row of payload.rows) {
      if (row.date < commonStart || row.date > commonEnd)
        continue
      const existing = byDate.get(row.date) ?? { clicks: 0, impressions: 0 }
      existing.clicks += nonNegative(row.clicks)
      existing.impressions += nonNegative(row.impressions)
      byDate.set(row.date, existing)
    }
  }

  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, agg]) => ({
      date,
      clicks: agg.clicks,
      impressions: agg.impressions,
      ctr: agg.impressions > 0 ? agg.clicks / agg.impressions : 0,
    }))
}

/** Build per-Site scoreboard rows combining ready Bing metrics and honest setup rows. */
export function buildFleetBingSiteRows(
  sites: readonly FleetBingSiteInput[],
  bingStates: ReadonlyMap<string, BingSiteStateV1>,
  payloads: ReadonlyMap<string, FleetBingTrafficPayload>,
  options: {
    window: { start: string, end: string }
    compareWindow: { start: string, end: string } | null
    fetchedWindow?: BingFetchDateWindow | readonly BingFetchDateWindow[] | null
    fleetTotals: FleetBingTotals | null
    nowDate?: string
  },
): FleetBingSiteRow[] {
  return sites.map((site) => {
    const bingState = bingStates.get(site.id)
    const setup = resolveFleetBingSetupAction(site, bingState)

    if (setup) {
      return {
        site,
        status: 'unlinked',
        setup,
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllBingSparklines([]),
        prevSparkline: buildAllBingSparklines([]),
        freshness: resolveFleetBingFreshness(null, setup, options.nowDate),
        delayed: false,
      }
    }

    const payload = payloads.get(site.id)
    if (!payload || payload.status === 'loading') {
      return {
        site,
        status: 'loading',
        setup: null,
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllBingSparklines([]),
        prevSparkline: buildAllBingSparklines([]),
        freshness: resolveFleetBingFreshness(null, null, options.nowDate),
        delayed: false,
      }
    }

    if (payload.status === 'error') {
      return {
        site,
        status: 'error',
        setup: null,
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllBingSparklines([]),
        prevSparkline: buildAllBingSparklines([]),
        freshness: { _tag: 'delayed', label: 'Could not load Bing data', tone: 'warning' },
        delayed: false,
      }
    }

    if (!hasBingCompletedSync(payload)) {
      return {
        site,
        status: 'awaiting',
        setup: null,
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllBingSparklines([]),
        prevSparkline: buildAllBingSparklines([]),
        freshness: resolveFleetBingFreshness(payload.sync, null, options.nowDate),
        delayed: payload.sync?._tag === 'unavailable',
      }
    }

    const siteFetched = payload.fetchedWindows ?? options.fetchedWindow
    const overlapsCurrent = bingWindowHasSharedCoverage(payload.sync, siteFetched, options.window)
    if (!overlapsCurrent) {
      return {
        site,
        status: 'ready',
        setup: null,
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllBingSparklines([]),
        prevSparkline: buildAllBingSparklines([]),
        freshness: resolveFleetBingFreshness(payload.sync, null, options.nowDate),
        delayed: payload.sync?._tag === 'unavailable',
      }
    }

    const currentSlice = sliceBingTrafficWindow(payload.rows, options.window.start, options.window.end)
    const canCompareSite = options.compareWindow !== null
      && !payload.comparisonFailed
      && bingCoversComparisonWindows(payload.sync, options.window, options.compareWindow, siteFetched)
    const prevSlice = canCompareSite && options.compareWindow
      ? sliceBingTrafficWindow(payload.rows, options.compareWindow.start, options.compareWindow.end)
      : null

    return {
      site,
      status: 'ready',
      setup: null,
      current: currentSlice.totals,
      previous: prevSlice?.totals ?? null,
      deltas: computeFleetBingDeltas(currentSlice.totals, prevSlice?.totals ?? null),
      clicksSharePct: sharePercent(currentSlice.totals.clicks, options.fleetTotals?.clicks),
      impressionsSharePct: sharePercent(currentSlice.totals.impressions, options.fleetTotals?.impressions),
      sparkline: buildAllBingSparklines(currentSlice.daily),
      prevSparkline: buildAllBingSparklines(prevSlice?.daily ?? []),
      freshness: resolveFleetBingFreshness(payload.sync, null, options.nowDate),
      delayed: payload.sync?._tag === 'unavailable',
    }
  })
}

export function defaultFleetBingSortDirection(key: FleetBingSortKey): FleetSortDirection {
  return key === 'site' ? 'asc' : 'desc'
}

export function nextFleetBingSortState(
  current: { key: FleetBingSortKey, direction: FleetSortDirection },
  clicked: FleetBingSortKey,
): { key: FleetBingSortKey, direction: FleetSortDirection } {
  if (current.key === clicked)
    return { key: clicked, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key: clicked, direction: defaultFleetBingSortDirection(clicked) }
}

const ROW_STATUS_RANK: Record<FleetBingSiteRow['status'], number> = {
  ready: 0,
  awaiting: 1,
  loading: 2,
  error: 3,
  unlinked: 4,
}

export function sortFleetBingSiteRows(
  rows: readonly FleetBingSiteRow[],
  sortKey: FleetBingSortKey,
  direction: FleetSortDirection,
): FleetBingSiteRow[] {
  const dir = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sortKey === 'site')
      return a.site.hostname.localeCompare(b.site.hostname) * dir

    if (a.status !== 'ready' || b.status !== 'ready') {
      const rankDiff = ROW_STATUS_RANK[a.status] - ROW_STATUS_RANK[b.status]
      return rankDiff !== 0 ? rankDiff : a.site.hostname.localeCompare(b.site.hostname)
    }

    const aVal = a.current?.[sortKey] ?? null
    const bVal = b.current?.[sortKey] ?? null
    if (aVal == null && bVal == null)
      return a.site.hostname.localeCompare(b.site.hostname)
    if (aVal == null)
      return 1
    if (bVal == null)
      return -1
    const diff = (aVal - bVal) * dir
    return diff !== 0 ? diff : a.site.hostname.localeCompare(b.site.hostname)
  })
}

export function buildFleetBingScopeTooltip(options: {
  selectedHostname?: string | null
  singleHostname?: string | null
  readyCount: number
  collectingCount: number
  totalCount: number
  compareCaption?: string | null
  note?: string | null
}): string {
  const scopePart = options.selectedHostname
    ? options.selectedHostname
    : options.singleHostname
      ? options.singleHostname
      : options.collectingCount < options.totalCount
        ? `${options.readyCount} of ${options.collectingCount} linked Sites (${options.totalCount} total)`
        : `${options.readyCount} of ${options.collectingCount} linked Sites`
  const parts = [`${scopePart}.`]
  if (options.compareCaption)
    parts.push(`Compared ${options.compareCaption}.`)
  parts.push('Totals read recorded Bing Webmaster Tools data for linked Sites.')
  if (options.note)
    parts.push(options.note)
  return parts.join(' ')
}

/** Summarize loading, ready, and failed state across collecting Sites for Queries or Pages. */
export function summarizeFleetBingDimensionStatus(
  allSites: readonly FleetBingSiteInput[],
  collectingSites: readonly FleetBingSiteInput[],
  payloads: ReadonlyMap<string, FleetBingDimensionPayload>,
): FleetBingDimensionStatus {
  const collectingCount = collectingSites.length
  let readySites = 0
  let awaitingSites = 0
  let loadingSites = 0
  let delayedSites = 0
  const failedSites: { site: FleetBingSiteInput, error: unknown }[] = []

  for (const site of collectingSites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status === 'loading') {
      loadingSites++
      continue
    }
    if (entry.status === 'error') {
      failedSites.push({ site, error: entry.error })
      continue
    }
    if (!hasBingCompletedSync(entry)) {
      awaitingSites++
      continue
    }
    readySites++
    if (entry.sync?._tag === 'unavailable')
      delayedSites++
  }

  return {
    totalSites: allSites.length,
    collectingSites: collectingCount,
    readySites,
    awaitingSites,
    loadingSites,
    delayedSites,
    failedSites,
    isInitialLoading: collectingCount > 0 && readySites === 0 && loadingSites > 0,
    isRefreshing: readySites > 0 && loadingSites > 0,
    allFailed: collectingCount > 0 && readySites === 0 && awaitingSites === 0 && loadingSites === 0 && failedSites.length === collectingCount,
    partial: readySites > 0 && (loadingSites > 0 || failedSites.length > 0 || awaitingSites > 0),
  }
}

export function mergeFleetBingQueryRows(
  collectingSites: readonly FleetBingSiteInput[],
  payloads: ReadonlyMap<string, FleetBingDimensionPayload>,
): FleetBingQueryRow[] {
  const rows: FleetBingQueryRow[] = []

  for (const site of collectingSites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const sitePath = siteSurfacePath(site.id, 'webmaster-tools')
    const seen = new Set<string>()

    for (const raw of entry.rows) {
      if (!('keyword' in raw) || !raw.keyword || seen.has(raw.keyword))
        continue
      const clicks = nonNegative(raw.clicks)
      const impressions = nonNegative(raw.impressions)
      if (clicks === 0 && impressions === 0)
        continue
      seen.add(raw.keyword)
      rows.push({
        id: `${site.id}:${raw.keyword}`,
        query: raw.keyword,
        site,
        sitePath,
        clicks,
        impressions,
        ctr: impressions > 0 ? clicks / impressions : null,
        position: raw.averageImpressionPosition != null && raw.averageImpressionPosition >= 1 ? raw.averageImpressionPosition : null,
        sortLabel: raw.keyword,
        sortSite: site.hostname,
      })
    }
  }

  return rows
}

export function mergeFleetBingPageRows(
  collectingSites: readonly FleetBingSiteInput[],
  payloads: ReadonlyMap<string, FleetBingDimensionPayload>,
): FleetBingPageRow[] {
  const rows: FleetBingPageRow[] = []

  for (const site of collectingSites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const sitePath = siteSurfacePath(site.id, 'webmaster-tools')
    const seen = new Set<string>()

    for (const raw of entry.rows) {
      if (!('page' in raw) || !raw.page || seen.has(raw.page))
        continue
      const clicks = nonNegative(raw.clicks)
      const impressions = nonNegative(raw.impressions)
      if (clicks === 0 && impressions === 0)
        continue
      seen.add(raw.page)
      const displayPath = extractPagePath(raw.page)
      rows.push({
        id: `${site.id}:${raw.page}`,
        page: raw.page,
        displayPath,
        site,
        sitePath,
        clicks,
        impressions,
        ctr: impressions > 0 ? clicks / impressions : null,
        position: raw.averageImpressionPosition != null && raw.averageImpressionPosition >= 1 ? raw.averageImpressionPosition : null,
        sortLabel: displayPath,
        sortSite: site.hostname,
      })
    }
  }

  return rows
}

export function defaultFleetBingDimensionSortDirection(key: FleetBingDimensionSortKey): FleetSortDirection {
  return key === 'label' || key === 'site' || key === 'position' ? 'asc' : 'desc'
}

export function nextFleetBingDimensionSortState(
  current: { key: FleetBingDimensionSortKey, direction: FleetSortDirection },
  clicked: FleetBingDimensionSortKey,
): { key: FleetBingDimensionSortKey, direction: FleetSortDirection } {
  if (current.key === clicked)
    return { key: clicked, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key: clicked, direction: defaultFleetBingDimensionSortDirection(clicked) }
}

export function sortFleetBingDimensionRows<T extends { sortLabel: string, sortSite: string, clicks: number, impressions: number, ctr: number | null, position: number | null }>(
  rows: readonly T[],
  sortKey: FleetBingDimensionSortKey,
  direction: FleetSortDirection,
): T[] {
  const dir = direction === 'asc' ? 1 : -1
  const tieBreak = (a: T, b: T) =>
    (b.clicks - a.clicks)
    || (b.impressions - a.impressions)
    || a.sortLabel.localeCompare(b.sortLabel)
    || a.sortSite.localeCompare(b.sortSite)

  return [...rows].sort((a, b) => {
    if (sortKey === 'label') {
      const cmp = a.sortLabel.localeCompare(b.sortLabel) * dir
      return cmp !== 0 ? cmp : tieBreak(a, b)
    }
    if (sortKey === 'site') {
      const cmp = a.sortSite.localeCompare(b.sortSite) * dir
      return cmp !== 0 ? cmp : tieBreak(a, b)
    }
    const aVal = a[sortKey]
    const bVal = b[sortKey]
    if (aVal == null && bVal == null)
      return tieBreak(a, b)
    if (aVal == null)
      return 1
    if (bVal == null)
      return -1
    const diff = (aVal - bVal) * dir
    return diff !== 0 ? diff : tieBreak(a, b)
  })
}

// --- Bing Indexing & Crawl across Sites ---

function sortCrawlRowsAscending(rows: FleetBingCrawlData['rows']): FleetBingCrawlData['rows'] {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date))
}

function summarizeSiteCrawl(rows: FleetBingCrawlData['rows']) {
  const ordered = sortCrawlRowsAscending(rows)
  const latest = ordered.at(-1) ?? null
  if (!latest)
    return null

  const latestMs = Date.parse(`${latest.date}T00:00:00Z`)
  const cutoff7dMs = Number.isFinite(latestMs) ? latestMs - 6 * DAY_MS : null
  const baselineTargetMs = Number.isFinite(latestMs) ? latestMs - 7 * DAY_MS : null

  let crawledPages7d = 0
  let crawlErrors7d = 0
  let crawlWindowDays = 0
  let baselineRow: FleetBingCrawlData['rows'][number] | null = null

  for (const row of ordered) {
    const ms = Date.parse(`${row.date}T00:00:00Z`)
    if (cutoff7dMs !== null && Number.isFinite(ms) && ms >= cutoff7dMs) {
      crawledPages7d += nonNegative(row.crawledPages)
      crawlErrors7d += nonNegative(row.crawlErrors)
      crawlWindowDays++
    }
    if (baselineTargetMs !== null && Number.isFinite(ms) && ms === baselineTargetMs)
      baselineRow = row
  }

  return {
    ordered,
    latest,
    inIndex: nonNegative(latest.inIndex),
    inIndexChange7d: baselineRow ? nonNegative(latest.inIndex) - nonNegative(baselineRow.inIndex) : null,
    crawledPages7d,
    crawlErrors7d,
    crawlWindowDays,
    blockedByRobotsTxt: nonNegative(latest.blockedByRobotsTxt),
    inLinks: nonNegative(latest.inLinks),
  }
}

function buildIndexingSparklines(rows: FleetBingCrawlData['rows']): Record<FleetBingIndexingMetricKey, number[]> {
  return {
    inIndex: rows.map(row => nonNegative(row.inIndex)),
    crawledPages: rows.map(row => nonNegative(row.crawledPages)),
    crawlErrors: rows.map(row => nonNegative(row.crawlErrors)),
    blockedByRobotsTxt: rows.map(row => nonNegative(row.blockedByRobotsTxt)),
  }
}

/**
 * Aggregate Bing crawl & index statistics across collecting Sites.
 *
 * Cohort honesty:
 * - While any collecting Site is still loading, `totals` stays null.
 * - Fleet daily points require every reporting Site to have reported that date
 *   so a missing day on one Site never draws a false drop.
 * - Latest totals and HTTP response codes anchor to the latest common date
 *   reported by every reporting Site, never mixing different dates.
 * - `inIndexChange7d` requires the exact date 7 days before that common date.
 */
export function aggregateFleetBingIndexingRollup(
  sites: readonly Pick<FleetBingSiteInput, 'id'>[],
  bingStates: ReadonlyMap<string, BingSiteStateV1>,
  payloads: ReadonlyMap<string, FleetBingCrawlPayload>,
): FleetBingIndexingRollup {
  const totalCount = sites.length
  let collectingCount = 0
  let readyCount = 0
  let loadingCount = 0
  let errorCount = 0
  let delayedCount = 0
  let sitemapsSubmitted = 0
  let sitemapsMissing = 0

  const reportingSiteMaps: Map<string, FleetBingCrawlData['rows'][number]>[] = []

  for (const site of sites) {
    const state = bingStates.get(site.id)
    if (state?._tag !== 'collecting')
      continue
    collectingCount++
    if (state.sitemap._tag === 'submitted')
      sitemapsSubmitted++
    else if (state.sitemap._tag === 'missing')
      sitemapsMissing++

    const payload = payloads.get(site.id)
    if (!payload || payload.status === 'loading') {
      loadingCount++
      continue
    }
    if (payload.status === 'error' || !payload.data) {
      errorCount++
      continue
    }
    readyCount++
    if (payload.data.sync._tag === 'unavailable')
      delayedCount++

    const ordered = sortCrawlRowsAscending(payload.data.rows)
    if (!ordered.length)
      continue
    const byDate = new Map<string, FleetBingCrawlData['rows'][number]>()
    for (const row of ordered)
      byDate.set(row.date, row)
    reportingSiteMaps.push(byDate)
  }

  const unlinkedCount = Math.max(0, totalCount - collectingCount)
  const reportingCount = reportingSiteMaps.length

  const dateAgg = new Map<string, FleetBingIndexingDailyRow & { siteCount: number }>()
  for (const siteMap of reportingSiteMaps) {
    for (const [date, row] of siteMap.entries()) {
      const existing = dateAgg.get(date) ?? {
        date,
        inIndex: 0,
        crawledPages: 0,
        crawlErrors: 0,
        blockedByRobotsTxt: 0,
        siteCount: 0,
      }
      existing.inIndex += nonNegative(row.inIndex)
      existing.crawledPages += nonNegative(row.crawledPages)
      existing.crawlErrors += nonNegative(row.crawlErrors)
      existing.blockedByRobotsTxt += nonNegative(row.blockedByRobotsTxt)
      existing.siteCount++
      dateAgg.set(date, existing)
    }
  }

  // Only emit dates covered by every reporting Site so missing days never draw false drops.
  const daily: FleetBingIndexingDailyRow[] = reportingCount > 0
    ? [...dateAgg.values()]
        .filter(entry => entry.siteCount === reportingCount)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map(({ siteCount: _count, ...row }) => row)
    : []

  const latestCommon = daily.at(-1) ?? null
  const latestDate = latestCommon?.date ?? null

  const codeTotals = {
    code2xx: 0,
    code301: 0,
    code302: 0,
    code4xx: 0,
    code5xx: 0,
    allOtherCodes: 0,
  }
  let inLinks = 0

  if (latestDate) {
    for (const siteMap of reportingSiteMaps) {
      const row = siteMap.get(latestDate)
      if (!row)
        continue
      inLinks += nonNegative(row.inLinks)
      codeTotals.code2xx += nonNegative(row.code2xx)
      codeTotals.code301 += nonNegative(row.code301)
      codeTotals.code302 += nonNegative(row.code302)
      codeTotals.code4xx += nonNegative(row.code4xx)
      codeTotals.code5xx += nonNegative(row.code5xx)
      codeTotals.allOtherCodes += nonNegative(row.allOtherCodes)
    }
  }

  const statusCodes: FleetBingStatusCodeCount[] = [
    { label: '2xx', value: codeTotals.code2xx },
    { label: '301', value: codeTotals.code301 },
    { label: '302', value: codeTotals.code302 },
    { label: '4xx', value: codeTotals.code4xx },
    { label: '5xx', value: codeTotals.code5xx },
    { label: 'Other', value: codeTotals.allOtherCodes },
  ].filter(code => code.value > 0)

  let totals: FleetBingIndexingTotals | null = null
  if (collectingCount > 0 && loadingCount === 0 && readyCount > 0 && latestCommon && latestDate) {
    const latestMs = Date.parse(`${latestDate}T00:00:00Z`)
    const cutoff7dMs = Number.isFinite(latestMs) ? latestMs - 6 * DAY_MS : null
    const exactBaselineDate = Number.isFinite(latestMs)
      ? new Date(latestMs - 7 * DAY_MS).toISOString().slice(0, 10)
      : null
    const baselineRow = exactBaselineDate ? daily.find(row => row.date === exactBaselineDate) ?? null : null

    let crawledPages7d = 0
    let crawlErrors7d = 0
    let crawlWindowDays = 0
    for (const row of daily) {
      const ms = Date.parse(`${row.date}T00:00:00Z`)
      if (cutoff7dMs !== null && Number.isFinite(ms) && ms >= cutoff7dMs && ms <= latestMs) {
        crawledPages7d += row.crawledPages
        crawlErrors7d += row.crawlErrors
        crawlWindowDays++
      }
    }

    totals = {
      inIndex: latestCommon.inIndex,
      inIndexChange7d: baselineRow ? latestCommon.inIndex - baselineRow.inIndex : null,
      crawledPages7d,
      crawlErrors7d,
      crawlWindowDays,
      blockedByRobotsTxt: latestCommon.blockedByRobotsTxt,
      inLinks,
    }
  }

  return {
    totals,
    daily,
    statusCodes,
    latestDate,
    sitemapsSubmitted,
    sitemapsMissing,
    collectingCount,
    readyCount,
    loadingCount,
    errorCount,
    unlinkedCount,
    totalCount,
    delayedCount,
  }
}

export function buildFleetBingIndexingSiteRows(
  sites: readonly FleetBingSiteInput[],
  bingStates: ReadonlyMap<string, BingSiteStateV1>,
  payloads: ReadonlyMap<string, FleetBingCrawlPayload>,
  options: {
    fleetInIndex: number | null
    nowDate?: string
  },
): FleetBingIndexingSiteRow[] {
  const summaries = new Map<string, ReturnType<typeof summarizeSiteCrawl>>()
  let readyInIndexTotal = 0
  for (const site of sites) {
    if (bingStates.get(site.id)?._tag !== 'collecting')
      continue
    const payload = payloads.get(site.id)
    if (!payload || payload.status !== 'ready' || !payload.data)
      continue
    const summary = summarizeSiteCrawl(payload.data.rows)
    summaries.set(site.id, summary)
    if (summary)
      readyInIndexTotal += summary.inIndex
  }
  const shareDenominator = readyInIndexTotal > 0 ? readyInIndexTotal : options.fleetInIndex

  return sites.map((site) => {
    const state = bingStates.get(site.id)
    const setup = resolveFleetBingSetupAction(site, state)
    const sitemap = state?._tag === 'collecting' ? state.sitemap : null

    if (setup) {
      return {
        site,
        status: 'unlinked',
        setup,
        latestDate: null,
        inIndex: null,
        inIndexChange7d: null,
        inIndexSharePct: null,
        crawledPages7d: null,
        crawlErrors7d: null,
        crawlWindowDays: null,
        blockedByRobotsTxt: null,
        inLinks: null,
        sitemap: null,
        sparkline: buildIndexingSparklines([]),
        freshness: { _tag: 'setup', label: setup.label, tone: setup.tone },
        delayed: false,
      }
    }

    const payload = payloads.get(site.id)
    if (!payload || payload.status === 'loading') {
      return {
        site,
        status: 'loading',
        setup: null,
        latestDate: null,
        inIndex: null,
        inIndexChange7d: null,
        inIndexSharePct: null,
        crawledPages7d: null,
        crawlErrors7d: null,
        crawlWindowDays: null,
        blockedByRobotsTxt: null,
        inLinks: null,
        sitemap,
        sparkline: buildIndexingSparklines([]),
        freshness: { _tag: 'awaiting-data', label: 'Loading', tone: 'neutral' },
        delayed: false,
      }
    }

    if (payload.status === 'error' || !payload.data) {
      return {
        site,
        status: 'error',
        setup: null,
        latestDate: null,
        inIndex: null,
        inIndexChange7d: null,
        inIndexSharePct: null,
        crawledPages7d: null,
        crawlErrors7d: null,
        crawlWindowDays: null,
        blockedByRobotsTxt: null,
        inLinks: null,
        sitemap,
        sparkline: buildIndexingSparklines([]),
        freshness: { _tag: 'delayed', label: 'Could not load Bing crawl stats', tone: 'warning' },
        delayed: false,
      }
    }

    const summary = summaries.get(site.id) ?? summarizeSiteCrawl(payload.data.rows)
    const delayed = payload.data.sync._tag === 'unavailable'
    if (!summary) {
      return {
        site,
        status: 'empty',
        setup: null,
        latestDate: null,
        inIndex: null,
        inIndexChange7d: null,
        inIndexSharePct: null,
        crawledPages7d: null,
        crawlErrors7d: null,
        crawlWindowDays: null,
        blockedByRobotsTxt: null,
        inLinks: null,
        sitemap,
        sparkline: buildIndexingSparklines([]),
        freshness: delayed
          ? { _tag: 'delayed', label: 'Collection delayed', tone: 'warning' }
          : { _tag: 'awaiting-data', label: 'No Bing crawl data yet', tone: 'neutral' },
        delayed,
      }
    }

    const nowDate = options.nowDate ?? new Date().toISOString().slice(0, 10)
    const daysOld = diffIsoDays(summary.latest.date, nowDate)
    const freshness: FleetBingFreshness = delayed
      ? { _tag: 'delayed', label: 'Collection delayed', tone: 'warning' }
      : {
          _tag: 'synced',
          date: summary.latest.date,
          label: formatUtcShortDay(summary.latest.date),
          tone: daysOld != null && daysOld > STALE_SYNC_DAYS ? 'warning' : 'neutral',
        }

    return {
      site,
      status: 'ready',
      setup: null,
      latestDate: summary.latest.date,
      inIndex: summary.inIndex,
      inIndexChange7d: summary.inIndexChange7d,
      inIndexSharePct: sharePercent(summary.inIndex, shareDenominator),
      crawledPages7d: summary.crawledPages7d,
      crawlErrors7d: summary.crawlErrors7d,
      crawlWindowDays: summary.crawlWindowDays,
      blockedByRobotsTxt: summary.blockedByRobotsTxt,
      inLinks: summary.inLinks,
      sitemap,
      sparkline: buildIndexingSparklines(summary.ordered),
      freshness,
      delayed,
    }
  })
}

export function defaultFleetBingIndexingSortDirection(key: FleetBingIndexingSortKey): FleetSortDirection {
  return key === 'site' ? 'asc' : 'desc'
}

export function nextFleetBingIndexingSortState(
  current: { key: FleetBingIndexingSortKey, direction: FleetSortDirection },
  clicked: FleetBingIndexingSortKey,
): { key: FleetBingIndexingSortKey, direction: FleetSortDirection } {
  if (current.key === clicked)
    return { key: clicked, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key: clicked, direction: defaultFleetBingIndexingSortDirection(clicked) }
}

const INDEXING_STATUS_RANK: Record<FleetBingIndexingSiteRow['status'], number> = {
  ready: 0,
  empty: 1,
  loading: 2,
  error: 3,
  unlinked: 4,
}

const SITEMAP_RANK: Record<BingSitemapViewV1['_tag'], number> = {
  'submitted': 3,
  'awaiting-bing': 2,
  'unknown': 1,
  'missing': 0,
}

function indexingSortNumericValue(
  row: FleetBingIndexingSiteRow,
  key: Exclude<FleetBingIndexingSortKey, 'site' | 'sitemap'>,
): number | null {
  switch (key) {
    case 'inIndex':
      return row.inIndex
    case 'crawledPages':
      return row.crawledPages7d
    case 'crawlErrors':
      return row.crawlErrors7d
    case 'blockedByRobotsTxt':
      return row.blockedByRobotsTxt
  }
}

export function sortFleetBingIndexingSiteRows(
  rows: readonly FleetBingIndexingSiteRow[],
  sortKey: FleetBingIndexingSortKey,
  direction: FleetSortDirection,
): FleetBingIndexingSiteRow[] {
  const dir = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sortKey === 'site')
      return a.site.hostname.localeCompare(b.site.hostname) * dir

    if (sortKey === 'sitemap') {
      const aRank = a.sitemap ? SITEMAP_RANK[a.sitemap._tag] : -1
      const bRank = b.sitemap ? SITEMAP_RANK[b.sitemap._tag] : -1
      if (aRank !== bRank)
        return (aRank - bRank) * dir
      return a.site.hostname.localeCompare(b.site.hostname)
    }

    if (a.status !== 'ready' || b.status !== 'ready') {
      const rankDiff = INDEXING_STATUS_RANK[a.status] - INDEXING_STATUS_RANK[b.status]
      return rankDiff !== 0 ? rankDiff : a.site.hostname.localeCompare(b.site.hostname)
    }

    const aVal = indexingSortNumericValue(a, sortKey)
    const bVal = indexingSortNumericValue(b, sortKey)
    if (aVal == null && bVal == null)
      return a.site.hostname.localeCompare(b.site.hostname)
    if (aVal == null)
      return 1
    if (bVal == null)
      return -1
    const diff = (aVal - bVal) * dir
    return diff !== 0 ? diff : a.site.hostname.localeCompare(b.site.hostname)
  })
}
