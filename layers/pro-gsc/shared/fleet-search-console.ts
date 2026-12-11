import type { CompareMode, Period } from '@gscdump/sdk/period'
import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import { parseCustomPeriod } from '@gscdump/sdk/period'
import { COMPARE_OPTIONS, PERIOD_PRESETS } from '@gscdump/sdk/period-presets'
import { percentChange } from '@nuxtseo/design-system/app/utils/number'

export type FleetSearchConsoleView = 'trend' | 'table'
export type FleetGscMetricKey = 'clicks' | 'impressions' | 'ctr' | 'position'
export type FleetGscSortKey = 'site' | 'clicks' | 'impressions' | 'ctr' | 'position' | 'freshness'
export type FleetSortDirection = 'asc' | 'desc'

export interface FleetGscDailyRow {
  date: string
  clicks: number
  impressions: number
  position: number
  ctr: number
}

export interface FleetGscPeriodLike {
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export interface FleetGscTotals {
  clicks: number
  impressions: number
  /** Null when impressions are 0. */
  ctr: number | null
  /** Impression-weighted average position. Null when no valid impressions have position >= 1. */
  position: number | null
}

export interface FleetGscSiteInput {
  /** App public Site id, used in `/pro/dashboard/sites/:id/...` routes. */
  id: string
  /** Engine Site id (`s_...`), used for gscdump v1 proxy requests. */
  gscdumpSiteId: string | null
  label: string
  hostname: string
  syncStatus: string | null
  newestDateSynced: string | null
  oldestDateSynced: string | null
  lastSyncAt: number | null
  permissionLost?: boolean
  needsReauth?: boolean
}

export interface FleetGscSiteDataInput {
  gsc: {
    dates: readonly FleetGscDailyRow[]
    prevDates: readonly FleetGscDailyRow[] | null
    period: FleetGscPeriodLike
    prevPeriod: FleetGscPeriodLike | null
  } | null
  gscLoading: boolean
  gscError: unknown
}

export interface FleetGscRollup {
  current: FleetGscTotals | null
  previous: FleetGscTotals | null
  deltas: Record<FleetGscMetricKey, MetricDelta>
  readyCount: number
  loadingCount: number
  errorCount: number
  totalCount: number
  complete: boolean
  partial: boolean
}

export type FleetSiteFreshness
  = | { _tag: 'permission-lost', label: string, tone: 'error', sortKey: string }
    | { _tag: 'reauth-required', label: string, tone: 'warning', sortKey: string }
    | { _tag: 'syncing', label: 'Syncing' | 'Backfilling', tone: 'info', sortKey: string }
    | { _tag: 'synced', date: string, label: string, daysOld: number | null, tone: 'neutral' | 'warning', sortKey: string }
    | { _tag: 'never-synced', label: string, tone: 'neutral', sortKey: string }

export interface FleetSiteScoreboardRow {
  site: FleetGscSiteInput
  status: 'loading' | 'error' | 'ready' | 'empty'
  current: FleetGscTotals | null
  previous: FleetGscTotals | null
  deltas: Record<FleetGscMetricKey, MetricDelta>
  clicksSharePct: number | null
  impressionsSharePct: number | null
  sparkline: Record<FleetGscMetricKey, number[]>
  prevSparkline: Record<FleetGscMetricKey, number[]>
  freshness: FleetSiteFreshness
}

const CLICK_DELTA_FLOOR = 10
const IMPRESSION_DELTA_FLOOR = 100
const STALE_SYNC_DAYS = 5
const DAY_MS = 86_400_000

const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

const shortDateYearFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

const NONE_DELTA: MetricDelta = { _tag: 'none' }

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor || 0
}

function emptyDeltas(): Record<FleetGscMetricKey, MetricDelta> {
  return {
    clicks: NONE_DELTA,
    impressions: NONE_DELTA,
    ctr: NONE_DELTA,
    position: NONE_DELTA,
  }
}

const VALID_PERIOD_PRESETS = new Set<string>(PERIOD_PRESETS.map(p => p.value))
const VALID_COMPARE_MODES = new Set<string>(COMPARE_OPTIONS.map(o => o.value))

/**
 * Clamp URL or cookie-sourced period strings to a valid preset or custom range
 * (`YYYY-MM-DD:YYYY-MM-DD`) so malformed query strings never break Fleet pages.
 */
export function sanitizeFleetPeriod(value: unknown, fallback: Period = '28d'): Period {
  if (typeof value !== 'string' || !value)
    return fallback
  if (VALID_PERIOD_PRESETS.has(value))
    return value as Period
  const custom = parseCustomPeriod(value as Period)
  if (custom) {
    const startMs = Date.parse(`${custom.start}T00:00:00Z`)
    const endMs = Date.parse(`${custom.end}T00:00:00Z`)
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs)
      return value as Period
  }
  return fallback
}

/** Clamp URL or cookie-sourced compare modes to `'none' | 'previous' | 'year'`. */
export function sanitizeFleetCompareMode(value: unknown, fallback: CompareMode = 'previous'): CompareMode {
  if (typeof value === 'string' && VALID_COMPARE_MODES.has(value))
    return value as CompareMode
  return fallback
}

/**
 * Clamp a URL or stored view value to a valid Fleet Search Console view.
 * Accepts `graph` as an alias for `trend` so shared links stay readable.
 */
export function sanitizeFleetSearchConsoleView(value: unknown): FleetSearchConsoleView {
  if (value === 'table')
    return 'table'
  if (value === 'trend' || value === 'graph')
    return 'trend'
  return 'trend'
}

export function defaultFleetSortDirection(key: FleetGscSortKey): FleetSortDirection {
  return key === 'site' || key === 'position' ? 'asc' : 'desc'
}

export function nextFleetSortState(
  current: { key: FleetGscSortKey, direction: FleetSortDirection },
  clicked: FleetGscSortKey,
): { key: FleetGscSortKey, direction: FleetSortDirection } {
  if (current.key === clicked) {
    return {
      key: clicked,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
    }
  }
  return {
    key: clicked,
    direction: defaultFleetSortDirection(clicked),
  }
}

/**
 * Normalize one Site's period totals into an honest reading where CTR and
 * average position are null whenever impressions are zero or position is below 1.
 */
export function normalizeFleetPeriodTotals(period: FleetGscPeriodLike | null | undefined): FleetGscTotals | null {
  if (!period)
    return null
  const clicks = Number.isFinite(period.clicks) ? Math.max(0, period.clicks) : 0
  const impressions = Number.isFinite(period.impressions) ? Math.max(0, period.impressions) : 0
  const ctr = impressions > 0 ? clicks / impressions : null
  const position = impressions > 0 && Number.isFinite(period.position) && period.position >= 1
    ? period.position
    : null
  return { clicks, impressions, ctr, position }
}

/**
 * Compute one Search Console metric's period-over-period delta in its own unit:
 * clicks and impressions in percent (with small-volume floors), CTR in
 * percentage points, and position in positions (positive means improved rank).
 */
export function computeFleetMetricDelta(
  metric: FleetGscMetricKey,
  current: FleetGscTotals | null | undefined,
  previous: FleetGscTotals | null | undefined,
): MetricDelta {
  if (!current || !previous)
    return NONE_DELTA

  if (metric === 'clicks' || metric === 'impressions') {
    const cur = current[metric]
    const prev = previous[metric]
    if (!Number.isFinite(cur) || !Number.isFinite(prev))
      return NONE_DELTA
    if (prev === 0 && cur > 0)
      return { _tag: 'new' }
    const floor = metric === 'clicks' ? CLICK_DELTA_FLOOR : IMPRESSION_DELTA_FLOOR
    if (prev === 0 && cur === 0)
      return { _tag: 'percent', value: 0, significant: false }
    if (Math.abs(prev) < floor) {
      return {
        _tag: 'amount',
        value: roundTo(cur - prev, 0),
        unit: null,
        lowerIsBetter: false,
        significant: false,
      }
    }
    const value = percentChange(cur, prev)
    const volume = Math.max(Math.abs(cur), Math.abs(prev))
    return { _tag: 'percent', value, significant: value !== 0 && volume >= floor }
  }

  const minImpressions = Math.min(current.impressions, previous.impressions)
  if (!(minImpressions > 0))
    return NONE_DELTA

  if (metric === 'ctr') {
    if (current.ctr == null || previous.ctr == null)
      return NONE_DELTA
    const value = roundTo((current.ctr - previous.ctr) * 100, 2)
    return {
      _tag: 'points',
      value,
      significant: value !== 0 && minImpressions >= IMPRESSION_DELTA_FLOOR,
    }
  }

  if (current.position == null || previous.position == null || current.position < 1 || previous.position < 1)
    return NONE_DELTA
  const value = roundTo(previous.position - current.position, 1)
  return {
    _tag: 'positions',
    value,
    significant: value !== 0 && minImpressions >= IMPRESSION_DELTA_FLOOR,
  }
}

export function computeFleetDeltas(
  current: FleetGscTotals | null | undefined,
  previous: FleetGscTotals | null | undefined,
): Record<FleetGscMetricKey, MetricDelta> {
  if (!current || !previous)
    return emptyDeltas()
  return {
    clicks: computeFleetMetricDelta('clicks', current, previous),
    impressions: computeFleetMetricDelta('impressions', current, previous),
    ctr: computeFleetMetricDelta('ctr', current, previous),
    position: computeFleetMetricDelta('position', current, previous),
  }
}

function sumPeriods(periods: readonly FleetGscPeriodLike[]): FleetGscTotals {
  let clicks = 0
  let impressions = 0
  let weightedPosition = 0
  let weightedImpressions = 0

  for (const period of periods) {
    const c = Number.isFinite(period.clicks) ? Math.max(0, period.clicks) : 0
    const i = Number.isFinite(period.impressions) ? Math.max(0, period.impressions) : 0
    clicks += c
    impressions += i
    if (i > 0 && Number.isFinite(period.position) && period.position >= 1) {
      weightedPosition += period.position * i
      weightedImpressions += i
    }
  }

  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
    position: weightedImpressions > 0 ? weightedPosition / weightedImpressions : null,
  }
}

/**
 * Aggregate period totals across all scoped Sites.
 *
 * Uses impression-weighted average position (never an unweighted mean across
 * Sites) and impression-weighted CTR (`totalClicks / totalImpressions`).
 *
 * Cohort honesty:
 * - While any Site is still loading without data, `current` stays null so a
 *   partial subset never flashes as the Fleet total.
 * - `previous` is computed only when `compareEnabled` is true AND every ready
 *   Site carries `prevPeriod`, keeping both windows over the exact same cohort.
 */
export function aggregateFleetRollup(
  sites: readonly Pick<FleetGscSiteInput, 'id'>[],
  siteData: ReadonlyMap<string, FleetGscSiteDataInput>,
  options: { compareEnabled: boolean },
): FleetGscRollup {
  const totalCount = sites.length
  const readyCurrent: FleetGscPeriodLike[] = []
  const readyPrevious: FleetGscPeriodLike[] = []
  let loadingCount = 0
  let errorCount = 0
  let allReadyHavePrevious = true

  for (const site of sites) {
    const entry = siteData.get(site.id)
    if (entry?.gsc) {
      readyCurrent.push(entry.gsc.period)
      if (entry.gsc.prevPeriod)
        readyPrevious.push(entry.gsc.prevPeriod)
      else
        allReadyHavePrevious = false
    }
    else if (!entry || entry.gscLoading) {
      loadingCount++
    }
    else if (entry.gscError) {
      errorCount++
    }
  }

  const readyCount = readyCurrent.length
  const complete = totalCount > 0 && readyCount === totalCount
  const partial = readyCount > 0 && readyCount < totalCount

  if (totalCount === 0 || loadingCount > 0 || readyCount === 0) {
    return {
      current: null,
      previous: null,
      deltas: emptyDeltas(),
      readyCount,
      loadingCount,
      errorCount,
      totalCount,
      complete,
      partial,
    }
  }

  const current = sumPeriods(readyCurrent)
  const previous = options.compareEnabled && allReadyHavePrevious && readyPrevious.length === readyCount
    ? sumPeriods(readyPrevious)
    : null

  return {
    current,
    previous,
    deltas: computeFleetDeltas(current, previous),
    readyCount,
    loadingCount,
    errorCount,
    totalCount,
    complete,
    partial,
  }
}

/**
 * Aggregate daily Search Console rows across scoped Sites, ordered ascending by
 * ISO date (`YYYY-MM-DD`). Daily average position is impression-weighted.
 *
 * Returns null for `prevDates` when any ready Site is missing its previous
 * daily series, keeping the comparison line over the same Site cohort.
 */
export function aggregateFleetDailySeries(
  sites: readonly Pick<FleetGscSiteInput, 'id'>[],
  siteData: ReadonlyMap<string, FleetGscSiteDataInput>,
  key: 'dates' | 'prevDates',
): FleetGscDailyRow[] | null {
  if (!sites.length)
    return key === 'dates' ? [] : null

  const byDate = new Map<string, { clicks: number, impressions: number, weightedPosition: number, weightedImpressions: number }>()
  let readySites = 0

  for (const site of sites) {
    const entry = siteData.get(site.id)
    if (!entry?.gsc)
      continue
    readySites++
    const rows = entry.gsc[key]
    if (!rows) {
      if (key === 'prevDates')
        return null
      continue
    }
    for (const row of rows) {
      if (!row.date)
        continue
      const existing = byDate.get(row.date) ?? {
        clicks: 0,
        impressions: 0,
        weightedPosition: 0,
        weightedImpressions: 0,
      }
      const clicks = Number.isFinite(row.clicks) ? Math.max(0, row.clicks) : 0
      const impressions = Number.isFinite(row.impressions) ? Math.max(0, row.impressions) : 0
      existing.clicks += clicks
      existing.impressions += impressions
      if (impressions > 0 && Number.isFinite(row.position) && row.position >= 1) {
        existing.weightedPosition += row.position * impressions
        existing.weightedImpressions += impressions
      }
      byDate.set(row.date, existing)
    }
  }

  if (readySites === 0)
    return key === 'dates' ? [] : null

  const result: FleetGscDailyRow[] = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, agg]) => ({
      date,
      clicks: agg.clicks,
      impressions: agg.impressions,
      ctr: agg.impressions > 0 ? agg.clicks / agg.impressions : 0,
      position: agg.weightedImpressions > 0 ? agg.weightedPosition / agg.weightedImpressions : 0,
    }))

  if (key === 'prevDates' && result.length === 0)
    return null

  return result
}

/**
 * Project one daily series into a numeric sparkline array ordered ascending by
 * date. Days with zero impressions emit NaN for CTR and position so sparklines
 * draw gaps instead of false zeros.
 */
export function buildMetricSparkline(
  dates: readonly FleetGscDailyRow[] | null | undefined,
  metric: FleetGscMetricKey,
): number[] {
  if (!dates?.length)
    return []
  const ordered = [...dates].sort((a, b) => a.date.localeCompare(b.date))
  return ordered.map((row) => {
    if (metric === 'clicks')
      return Number.isFinite(row.clicks) ? row.clicks : Number.NaN
    if (metric === 'impressions')
      return Number.isFinite(row.impressions) ? row.impressions : Number.NaN
    if (!(row.impressions > 0))
      return Number.NaN
    if (metric === 'ctr')
      return Number.isFinite(row.ctr) ? row.ctr * 100 : (row.clicks / row.impressions) * 100
    return Number.isFinite(row.position) && row.position >= 1 ? row.position : Number.NaN
  })
}

function buildAllSparklines(dates: readonly FleetGscDailyRow[] | null | undefined): Record<FleetGscMetricKey, number[]> {
  return {
    clicks: buildMetricSparkline(dates, 'clicks'),
    impressions: buildMetricSparkline(dates, 'impressions'),
    ctr: buildMetricSparkline(dates, 'ctr'),
    position: buildMetricSparkline(dates, 'position'),
  }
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

/**
 * Derive honest sync freshness for a Site row from its `UserSiteListItem`
 * metadata. `nowDate` (`YYYY-MM-DD`) can be supplied by callers or tests.
 */
export function resolveFleetSiteFreshness(
  site: Pick<FleetGscSiteInput, 'syncStatus' | 'newestDateSynced' | 'permissionLost' | 'needsReauth'>,
  nowDate: string = new Date().toISOString().slice(0, 10),
): FleetSiteFreshness {
  if (site.permissionLost) {
    return {
      _tag: 'permission-lost',
      label: 'Access lost',
      tone: 'error',
      sortKey: '',
    }
  }
  if (site.needsReauth) {
    return {
      _tag: 'reauth-required',
      label: 'Reconnect Google',
      tone: 'warning',
      sortKey: site.newestDateSynced ?? '',
    }
  }
  if (site.syncStatus === 'syncing') {
    return {
      _tag: 'syncing',
      label: 'Syncing',
      tone: 'info',
      sortKey: site.newestDateSynced ?? '',
    }
  }
  if (site.syncStatus === 'pending' && !site.newestDateSynced) {
    return {
      _tag: 'syncing',
      label: 'Backfilling',
      tone: 'info',
      sortKey: '',
    }
  }
  if (site.newestDateSynced) {
    const daysOld = diffIsoDays(site.newestDateSynced, nowDate)
    return {
      _tag: 'synced',
      date: site.newestDateSynced,
      label: formatUtcShortDay(site.newestDateSynced),
      daysOld,
      tone: daysOld != null && daysOld > STALE_SYNC_DAYS ? 'warning' : 'neutral',
      sortKey: site.newestDateSynced,
    }
  }
  return {
    _tag: 'never-synced',
    label: 'Not synced yet',
    tone: 'neutral',
    sortKey: '',
  }
}

function sharePercent(part: number, total: number | null | undefined): number | null {
  if (total == null || !(total > 0) || !(part >= 0))
    return null
  return Math.round((part / total) * 100)
}

/**
 * Build per-Site scoreboard rows combining metrics, period-over-period deltas,
 * Fleet traffic share, sparklines, and sync freshness.
 */
export function buildFleetSiteRows(
  sites: readonly FleetGscSiteInput[],
  siteData: ReadonlyMap<string, FleetGscSiteDataInput>,
  options: {
    compareEnabled: boolean
    fleetTotals: FleetGscTotals | null
    nowDate?: string
  },
): FleetSiteScoreboardRow[] {
  return sites.map((site) => {
    const entry = siteData.get(site.id)
    const freshness = resolveFleetSiteFreshness(site, options.nowDate)

    if (!entry || (!entry.gsc && entry.gscLoading)) {
      return {
        site,
        status: 'loading',
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllSparklines(null),
        prevSparkline: buildAllSparklines(null),
        freshness,
      }
    }

    if (!entry.gsc && entry.gscError) {
      return {
        site,
        status: 'error',
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllSparklines(null),
        prevSparkline: buildAllSparklines(null),
        freshness,
      }
    }

    if (!entry.gsc) {
      return {
        site,
        status: 'empty',
        current: null,
        previous: null,
        deltas: emptyDeltas(),
        clicksSharePct: null,
        impressionsSharePct: null,
        sparkline: buildAllSparklines(null),
        prevSparkline: buildAllSparklines(null),
        freshness,
      }
    }

    const current = normalizeFleetPeriodTotals(entry.gsc.period)
    const previous = options.compareEnabled ? normalizeFleetPeriodTotals(entry.gsc.prevPeriod) : null

    return {
      site,
      status: 'ready',
      current,
      previous,
      deltas: computeFleetDeltas(current, previous),
      clicksSharePct: current ? sharePercent(current.clicks, options.fleetTotals?.clicks) : null,
      impressionsSharePct: current ? sharePercent(current.impressions, options.fleetTotals?.impressions) : null,
      sparkline: buildAllSparklines(entry.gsc.dates),
      prevSparkline: options.compareEnabled ? buildAllSparklines(entry.gsc.prevDates) : buildAllSparklines(null),
      freshness,
    }
  })
}

function numericSortValue(row: FleetSiteScoreboardRow, key: Exclude<FleetGscSortKey, 'site' | 'freshness'>): number | null {
  if (row.status !== 'ready' || !row.current)
    return null
  return row.current[key]
}

/**
 * Sort Fleet scoreboard rows by any column. Missing, loading, or failed values
 * always sink to the bottom regardless of sort direction. Ties break by
 * hostname ascending.
 */
export function sortFleetSiteRows(
  rows: readonly FleetSiteScoreboardRow[],
  sortKey: FleetGscSortKey,
  direction: FleetSortDirection,
): FleetSiteScoreboardRow[] {
  const dir = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sortKey === 'site')
      return a.site.hostname.localeCompare(b.site.hostname) * dir

    if (sortKey === 'freshness') {
      const aKey = a.freshness.sortKey
      const bKey = b.freshness.sortKey
      if (!aKey && !bKey)
        return a.site.hostname.localeCompare(b.site.hostname)
      if (!aKey)
        return 1
      if (!bKey)
        return -1
      const cmp = aKey.localeCompare(bKey) * dir
      return cmp !== 0 ? cmp : a.site.hostname.localeCompare(b.site.hostname)
    }

    const aVal = numericSortValue(a, sortKey)
    const bVal = numericSortValue(b, sortKey)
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

/**
 * Return a copy of daily rows ordered ascending by ISO date (`YYYY-MM-DD`).
 * Unovis charts require ascending dates to render cleanly.
 */
export function sortFleetDailyRowsAscending(
  rows: readonly FleetGscDailyRow[] | null | undefined,
): FleetGscDailyRow[] {
  if (!rows?.length)
    return []
  return [...rows].sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Format an inclusive UTC ISO date window (`YYYY-MM-DD`) into a quiet range
 * label such as "Nov 1 to Nov 28, 2026" without dashes.
 */
export function formatFleetRangeLabel(start: string, end: string): string {
  const startMs = Date.parse(`${start}T00:00:00Z`)
  const endMs = Date.parse(`${end}T00:00:00Z`)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs))
    return `${start} to ${end}`
  const startDate = new Date(startMs)
  const endDate = new Date(endMs)
  if (startDate.getUTCFullYear() !== endDate.getUTCFullYear())
    return `${shortDateYearFormatter.format(startDate)} to ${shortDateYearFormatter.format(endDate)}`
  return `${shortDateFormatter.format(startDate)} to ${shortDateYearFormatter.format(endDate)}`
}

/**
 * Build the concise scope tooltip for the Across Sites Search Console toolbar
 * help label so date window, comparison period, and exact-host scope live in
 * one quiet place.
 */
export function buildFleetScopeTooltip(options: {
  selectedHostname?: string | null
  singleHostname?: string | null
  readyCount: number
  totalCount: number
  compareCaption?: string | null
  note?: string | null
}): string {
  const scopePart = options.selectedHostname
    ? options.selectedHostname
    : options.singleHostname
      ? options.singleHostname
      : `${options.readyCount} of ${options.totalCount} Sites`
  const parts = [`${scopePart}.`]
  if (options.compareCaption)
    parts.push(`Compared ${options.compareCaption}.`)
  parts.push('Totals use each connected Site\'s exact host scope.')
  if (options.note)
    parts.push(options.note)
  return parts.join(' ')
}

export interface FleetTrendCompareAlignment {
  compareMode: CompareMode
  compareOffsetDays: number | undefined
}

/**
 * Align SearchConsoleTrend's comparison overlay to the exact API comparison window.
 * Fixed-span windows (including 364-day year-over-year windows from `@gscdump/sdk`)
 * use fixed-offset alignment so every plotted day matches the requested prior day.
 * Year comparisons with different window lengths match calendar dates.
 */
export function resolveFleetTrendCompareAlignment(
  compareMode: CompareMode,
  range: { start: string, end: string },
  compareWindow: { start: string, end: string } | null | undefined,
): FleetTrendCompareAlignment {
  if (compareMode === 'none' || !compareWindow)
    return { compareMode: 'none', compareOffsetDays: undefined }

  const curStart = Date.parse(`${range.start}T00:00:00Z`)
  const curEnd = Date.parse(`${range.end}T00:00:00Z`)
  const prevStart = Date.parse(`${compareWindow.start}T00:00:00Z`)
  const prevEnd = Date.parse(`${compareWindow.end}T00:00:00Z`)
  if (!Number.isFinite(curStart) || !Number.isFinite(curEnd) || !Number.isFinite(prevStart) || !Number.isFinite(prevEnd))
    return { compareMode: 'none', compareOffsetDays: undefined }

  const startOffsetDays = Math.round((curStart - prevStart) / 86_400_000)
  const endOffsetDays = Math.round((curEnd - prevEnd) / 86_400_000)
  if (startOffsetDays === endOffsetDays)
    return { compareMode: 'previous', compareOffsetDays: startOffsetDays }

  return { compareMode, compareOffsetDays: compareMode === 'year' ? undefined : startOffsetDays }
}
