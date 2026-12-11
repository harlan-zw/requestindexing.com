import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import type { FleetGscTotals, FleetSortDirection } from './fleet-search-console'
import { toAlpha2 } from './country-codes'
import { computeFleetMetricDelta } from './fleet-search-console'

export const FLEET_SEARCH_CONSOLE_PATHS = [
  '/pro/dashboard/search-console/overview',
  '/pro/dashboard/search-console/queries',
  '/pro/dashboard/search-console/pages',
  '/pro/dashboard/search-console/countries',
] as const

function siteBasePath(siteId: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}`
}

function queryRowText(raw: FleetDimensionRawRow): string {
  const canonical = typeof raw.queryCanonical === 'string' ? raw.queryCanonical.trim() : ''
  if (canonical)
    return canonical
  return typeof raw.query === 'string' ? raw.query.trim() : ''
}

function queryRowKey(raw: FleetDimensionRawRow): string {
  const canonicalKey = typeof raw.queryCanonicalKey === 'string' ? raw.queryCanonicalKey.trim() : ''
  if (canonicalKey)
    return canonicalKey
  return queryRowText(raw).toLowerCase()
}

export type FleetSearchConsolePath = (typeof FLEET_SEARCH_CONSOLE_PATHS)[number]

/** True when `path` is one of the Across Sites Search Console sibling views. */
export function isFleetSearchConsolePath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '')
  return (FLEET_SEARCH_CONSOLE_PATHS as readonly string[]).includes(normalized)
}

export type FleetDimensionKind = 'queries' | 'pages' | 'countries'
export type FleetDimensionSortKey = 'label' | 'site' | 'clicks' | 'delta' | 'impressions' | 'ctr' | 'position'
export type FleetCountryViewMode = 'combined' | 'by-site'

export interface FleetDimensionSiteInput {
  /** App public Site id, used for `/pro/dashboard/sites/:id/...` routes. */
  id: string
  /** Engine Site id (`s_...`), used for gscdump v1 proxy requests. */
  gscdumpSiteId: string | null
  label: string
  hostname: string
}

export interface FleetDimensionRawRow {
  query?: unknown
  queryCanonical?: unknown
  queryCanonicalKey?: unknown
  variantCount?: unknown
  page?: unknown
  url?: unknown
  country?: unknown
  clicks?: unknown
  impressions?: unknown
  ctr?: unknown
  position?: unknown
  prevClicks?: unknown
  prevImpressions?: unknown
  prevCtr?: unknown
  prevPosition?: unknown
}

export interface FleetDimensionSitePayload {
  status: 'loading' | 'ready' | 'error'
  rows: readonly FleetDimensionRawRow[]
  /** True when this Site's comparison window was certified complete. */
  hasComparison: boolean
  error: unknown
}

export interface FleetDimensionRollupStatus {
  totalSites: number
  readySites: number
  loadingSites: number
  failedSites: readonly { site: FleetDimensionSiteInput, error: unknown }[]
  allReadyHaveComparison: boolean
  isInitialLoading: boolean
  isRefreshing: boolean
  allFailed: boolean
  partial: boolean
}

export interface FleetDimensionMetrics {
  current: FleetGscTotals
  previous: FleetGscTotals | null
  clicksDelta: number | null
  delta: MetricDelta
}

export interface FleetQueryRow extends FleetDimensionMetrics {
  id: string
  query: string
  queryKey: string
  variantCount: number | null
  site: FleetDimensionSiteInput
  detailPath: string
  sitePath: string
}

export interface FleetPageRow extends FleetDimensionMetrics {
  id: string
  page: string
  displayPath: string
  site: FleetDimensionSiteInput
  detailPath: string
  sitePath: string
}

export interface FleetCountrySiteContribution {
  site: FleetDimensionSiteInput
  sitePath: string
  clicks: number
  impressions: number
  ctr: number | null
  position: number | null
}

export interface FleetCountryRow extends FleetDimensionMetrics {
  id: string
  country: string
  countryCode: string
  countryName: string
  sites: readonly FleetCountrySiteContribution[]
  topSite: FleetCountrySiteContribution
  siteCount: number
}

export interface FleetCountryBySiteRow extends FleetDimensionMetrics {
  id: string
  country: string
  countryCode: string
  countryName: string
  site: FleetDimensionSiteInput
  sitePath: string
}

export interface FleetDimensionSortableRow extends FleetDimensionMetrics {
  sortLabel: string
  sortSite: string
}

const NONE_DELTA: MetricDelta = { _tag: 'none' }
const UNKNOWN_REGION_CODE = 'zzz'
const regionNames = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null

function nonNegativeNumber(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function validPosition(value: unknown, impressions: number): number | null {
  if (!(impressions > 0))
    return null
  const num = Number(value)
  return Number.isFinite(num) && num >= 1 ? num : null
}

function hasPreviousMetricField(row: FleetDimensionRawRow): boolean {
  return row.prevClicks != null || row.prevImpressions != null
}

function normalizeCurrentTotals(row: FleetDimensionRawRow): FleetGscTotals {
  const clicks = nonNegativeNumber(row.clicks)
  const impressions = nonNegativeNumber(row.impressions)
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
    position: validPosition(row.position, impressions),
  }
}

function normalizePreviousTotals(row: FleetDimensionRawRow, enabled: boolean): FleetGscTotals | null {
  if (!enabled)
    return null
  const clicks = nonNegativeNumber(row.prevClicks)
  const impressions = nonNegativeNumber(row.prevImpressions)
  if (!hasPreviousMetricField(row)) {
    return {
      clicks: 0,
      impressions: 0,
      ctr: null,
      position: null,
    }
  }
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
    position: validPosition(row.prevPosition, impressions),
  }
}

function buildRowMetrics(current: FleetGscTotals, previous: FleetGscTotals | null): FleetDimensionMetrics {
  if (!previous) {
    return {
      current,
      previous: null,
      clicksDelta: null,
      delta: NONE_DELTA,
    }
  }
  return {
    current,
    previous,
    clicksDelta: current.clicks - previous.clicks,
    delta: computeFleetMetricDelta('clicks', current, previous),
  }
}

function hasCurrentTraffic(totals: FleetGscTotals): boolean {
  return totals.clicks > 0 || totals.impressions > 0
}

/** Clamp a URL or stored Country view mode to a valid value. */
export function sanitizeFleetCountryViewMode(value: unknown): FleetCountryViewMode {
  return value === 'by-site' ? 'by-site' : 'combined'
}

/** Extract pathname + search + hash from a URL, leaving non-URL paths intact. */
export function extractPagePath(url: string): string {
  if (!url)
    return ''
  if (!url.startsWith('http://') && !url.startsWith('https://'))
    return url
  const parsed = URL.parse(url)
  if (!parsed)
    return url
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/'
}

/** Uppercase ISO country code for compact display chips. */
export function formatCountryCode(code: string): string {
  const clean = code.trim()
  return clean ? clean.toUpperCase() : '??'
}

/** Human-readable country name from Search Console alpha-3 or alpha-2 codes. */
export function resolveCountryName(code: string): string {
  const clean = code.trim().toLowerCase()
  if (!clean)
    return 'Unknown'
  if (clean === UNKNOWN_REGION_CODE)
    return 'Unknown region'
  const alpha2 = toAlpha2(clean)
  if (!alpha2)
    return clean.toUpperCase()
  const name = regionNames?.of(alpha2)
  return name && name !== alpha2 ? name : alpha2
}

/**
 * Summarize loading, ready, failure, and comparison coverage across all scoped
 * Sites so the UI states partial coverage and failed Sites honestly.
 */
export function summarizeFleetDimensionStatus(
  sites: readonly FleetDimensionSiteInput[],
  payloads: ReadonlyMap<string, FleetDimensionSitePayload>,
  options: { compareEnabled: boolean },
): FleetDimensionRollupStatus {
  const totalSites = sites.length
  let readySites = 0
  let loadingSites = 0
  const failedSites: { site: FleetDimensionSiteInput, error: unknown }[] = []
  let allReadyHaveComparison = options.compareEnabled

  for (const site of sites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status === 'loading') {
      loadingSites++
      continue
    }
    if (entry.status === 'error') {
      failedSites.push({ site, error: entry.error })
      continue
    }
    readySites++
    if (options.compareEnabled && !entry.hasComparison)
      allReadyHaveComparison = false
  }

  if (readySites === 0)
    allReadyHaveComparison = false

  return {
    totalSites,
    readySites,
    loadingSites,
    failedSites,
    allReadyHaveComparison,
    isInitialLoading: totalSites > 0 && readySites === 0 && loadingSites > 0,
    isRefreshing: readySites > 0 && loadingSites > 0,
    allFailed: totalSites > 0 && readySites === 0 && loadingSites === 0 && failedSites.length === totalSites,
    partial: readySites > 0 && (loadingSites > 0 || failedSites.length > 0),
  }
}

/**
 * Merge top queries across all ready Sites. Each row stays tied to its Site so
 * users can jump directly to that Site's query detail page.
 */
export function mergeFleetQueryRows(
  sites: readonly FleetDimensionSiteInput[],
  payloads: ReadonlyMap<string, FleetDimensionSitePayload>,
  options: { compareEnabled: boolean },
): FleetQueryRow[] {
  const rows: FleetQueryRow[] = []

  for (const site of sites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const basePath = siteBasePath(site.id)
    const sitePath = `${basePath}/search-console/queries`
    const compareForSite = options.compareEnabled && entry.hasComparison
    const seenKeys = new Set<string>()

    for (const raw of entry.rows) {
      const query = queryRowText(raw)
      const queryKey = queryRowKey(raw)
      if (!query || !queryKey || seenKeys.has(queryKey))
        continue
      const current = normalizeCurrentTotals(raw)
      if (!hasCurrentTraffic(current))
        continue
      seenKeys.add(queryKey)

      const previous = normalizePreviousTotals(raw, compareForSite)
      const variantNum = Number(raw.variantCount)
      const variantCount = Number.isFinite(variantNum) && variantNum > 1 ? Math.floor(variantNum) : null

      rows.push({
        id: `${site.id}:${queryKey}`,
        query,
        queryKey,
        variantCount,
        site,
        detailPath: `${basePath}/search-console/queries/${encodeURIComponent(queryKey)}`,
        sitePath,
        ...buildRowMetrics(current, previous),
      })
    }
  }

  return rows
}

/**
 * Merge top pages across all ready Sites. Normalizes `url` to `page` and links
 * each row directly to that Site's page detail route.
 */
export function mergeFleetPageRows(
  sites: readonly FleetDimensionSiteInput[],
  payloads: ReadonlyMap<string, FleetDimensionSitePayload>,
  options: { compareEnabled: boolean },
): FleetPageRow[] {
  const rows: FleetPageRow[] = []

  for (const site of sites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const basePath = siteBasePath(site.id)
    const sitePath = `${basePath}/search-console/pages`
    const compareForSite = options.compareEnabled && entry.hasComparison
    const seenPages = new Set<string>()

    for (const raw of entry.rows) {
      const page = typeof raw.page === 'string' && raw.page
        ? raw.page
        : (typeof raw.url === 'string' ? raw.url : '')
      if (!page || seenPages.has(page))
        continue
      const current = normalizeCurrentTotals(raw)
      if (!hasCurrentTraffic(current))
        continue
      seenPages.add(page)

      const previous = normalizePreviousTotals(raw, compareForSite)

      rows.push({
        id: `${site.id}:${page}`,
        page,
        displayPath: extractPagePath(page),
        site,
        detailPath: `${basePath}/search-console/pages/${encodeURIComponent(page)}`,
        sitePath,
        ...buildRowMetrics(current, previous),
      })
    }
  }

  return rows
}

/**
 * Roll up country rows across all ready Sites, summing clicks and impressions
 * and weighting average position by impressions (never an unweighted mean).
 *
 * Cohort honesty: previous-window metrics are aggregated only when comparison
 * is enabled and every ready Site carries certified comparison coverage.
 */
export function aggregateFleetCountryRows(
  sites: readonly FleetDimensionSiteInput[],
  payloads: ReadonlyMap<string, FleetDimensionSitePayload>,
  options: { compareEnabled: boolean },
): FleetCountryRow[] {
  const status = summarizeFleetDimensionStatus(sites, payloads, options)
  const canAggregatePrev = options.compareEnabled && status.allReadyHaveComparison

  interface CountryAccumulator {
    country: string
    clicks: number
    impressions: number
    weightedPosition: number
    weightedImpressions: number
    prevClicks: number
    prevImpressions: number
    prevWeightedPosition: number
    prevWeightedImpressions: number
    sites: FleetCountrySiteContribution[]
  }

  const byCountry = new Map<string, CountryAccumulator>()

  for (const site of sites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const sitePath = `${siteBasePath(site.id)}/search-console/countries`
    const seenCodes = new Set<string>()

    for (const raw of entry.rows) {
      const code = typeof raw.country === 'string' ? raw.country.trim().toLowerCase() : ''
      if (!code || seenCodes.has(code))
        continue
      const current = normalizeCurrentTotals(raw)
      const previous = canAggregatePrev ? normalizePreviousTotals(raw, true) : null
      const hasCurrent = hasCurrentTraffic(current)
      const hasPrevious = previous != null && hasCurrentTraffic(previous)
      if (!hasCurrent && !hasPrevious)
        continue
      seenCodes.add(code)

      const acc = byCountry.get(code) ?? {
        country: code,
        clicks: 0,
        impressions: 0,
        weightedPosition: 0,
        weightedImpressions: 0,
        prevClicks: 0,
        prevImpressions: 0,
        prevWeightedPosition: 0,
        prevWeightedImpressions: 0,
        sites: [],
      }

      if (hasCurrent) {
        acc.clicks += current.clicks
        acc.impressions += current.impressions
        if (current.position != null && current.impressions > 0) {
          acc.weightedPosition += current.position * current.impressions
          acc.weightedImpressions += current.impressions
        }
        acc.sites.push({
          site,
          sitePath,
          clicks: current.clicks,
          impressions: current.impressions,
          ctr: current.ctr,
          position: current.position,
        })
      }

      if (previous) {
        acc.prevClicks += previous.clicks
        acc.prevImpressions += previous.impressions
        if (previous.position != null && previous.impressions > 0) {
          acc.prevWeightedPosition += previous.position * previous.impressions
          acc.prevWeightedImpressions += previous.impressions
        }
      }

      byCountry.set(code, acc)
    }
  }

  const result: FleetCountryRow[] = []

  for (const acc of byCountry.values()) {
    if (acc.sites.length === 0 || (acc.clicks === 0 && acc.impressions === 0))
      continue
    const sortedSites = [...acc.sites].sort((a, b) =>
      (b.clicks - a.clicks)
      || (b.impressions - a.impressions)
      || a.site.hostname.localeCompare(b.site.hostname),
    )
    const topSite = sortedSites[0]!
    const current: FleetGscTotals = {
      clicks: acc.clicks,
      impressions: acc.impressions,
      ctr: acc.impressions > 0 ? acc.clicks / acc.impressions : null,
      position: acc.weightedImpressions > 0 ? acc.weightedPosition / acc.weightedImpressions : null,
    }
    const previous: FleetGscTotals | null = canAggregatePrev
      ? {
          clicks: acc.prevClicks,
          impressions: acc.prevImpressions,
          ctr: acc.prevImpressions > 0 ? acc.prevClicks / acc.prevImpressions : null,
          position: acc.prevWeightedImpressions > 0 ? acc.prevWeightedPosition / acc.prevWeightedImpressions : null,
        }
      : null

    result.push({
      id: acc.country,
      country: acc.country,
      countryCode: formatCountryCode(acc.country),
      countryName: resolveCountryName(acc.country),
      sites: sortedSites,
      topSite,
      siteCount: sortedSites.length,
      ...buildRowMetrics(current, previous),
    })
  }

  return result
}

/**
 * Flatten country rows per Site so users can inspect individual Site-country
 * pairs alongside the combined country rollup.
 */
export function mergeFleetCountryBySiteRows(
  sites: readonly FleetDimensionSiteInput[],
  payloads: ReadonlyMap<string, FleetDimensionSitePayload>,
  options: { compareEnabled: boolean },
): FleetCountryBySiteRow[] {
  const rows: FleetCountryBySiteRow[] = []

  for (const site of sites) {
    const entry = payloads.get(site.id)
    if (!entry || entry.status !== 'ready')
      continue
    const sitePath = `${siteBasePath(site.id)}/search-console/countries`
    const compareForSite = options.compareEnabled && entry.hasComparison
    const seenCodes = new Set<string>()

    for (const raw of entry.rows) {
      const code = typeof raw.country === 'string' ? raw.country.trim().toLowerCase() : ''
      if (!code || seenCodes.has(code))
        continue
      const current = normalizeCurrentTotals(raw)
      if (!hasCurrentTraffic(current))
        continue
      seenCodes.add(code)

      const previous = normalizePreviousTotals(raw, compareForSite)

      rows.push({
        id: `${site.id}:${code}`,
        country: code,
        countryCode: formatCountryCode(code),
        countryName: resolveCountryName(code),
        site,
        sitePath,
        ...buildRowMetrics(current, previous),
      })
    }
  }

  return rows
}

/** Filter rows case-insensitively across any caller-supplied search targets. */
export function filterFleetDimensionRows<T>(
  rows: readonly T[],
  query: string,
  getTargets: (row: T) => readonly string[],
): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle)
    return [...rows]
  return rows.filter(row => getTargets(row).some(target => target.toLowerCase().includes(needle)))
}

export function defaultFleetDimensionSortDirection(key: FleetDimensionSortKey): FleetSortDirection {
  return key === 'label' || key === 'site' || key === 'position' ? 'asc' : 'desc'
}

export function nextFleetDimensionSortState(
  current: { key: FleetDimensionSortKey, direction: FleetSortDirection },
  clicked: FleetDimensionSortKey,
): { key: FleetDimensionSortKey, direction: FleetSortDirection } {
  if (current.key === clicked) {
    return {
      key: clicked,
      direction: current.direction === 'asc' ? 'desc' : 'asc',
    }
  }
  return {
    key: clicked,
    direction: defaultFleetDimensionSortDirection(clicked),
  }
}

function numericDimensionSortValue(
  row: FleetDimensionMetrics,
  key: Exclude<FleetDimensionSortKey, 'label' | 'site'>,
): number | null {
  if (key === 'delta')
    return row.clicksDelta
  return row.current[key]
}

function compareTieBreak(a: FleetDimensionSortableRow, b: FleetDimensionSortableRow): number {
  return (b.current.clicks - a.current.clicks)
    || (b.current.impressions - a.current.impressions)
    || a.sortLabel.localeCompare(b.sortLabel)
    || a.sortSite.localeCompare(b.sortSite)
}

/**
 * Sort Fleet dimension rows by label, Site, Clicks, Delta, Impressions, CTR, or
 * Avg position. Missing metric values always sink to the bottom regardless of
 * sort direction.
 */
export function sortFleetDimensionRows<T extends FleetDimensionSortableRow>(
  rows: readonly T[],
  sortKey: FleetDimensionSortKey,
  direction: FleetSortDirection,
): T[] {
  const dir = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sortKey === 'label') {
      const cmp = a.sortLabel.localeCompare(b.sortLabel) * dir
      return cmp !== 0 ? cmp : compareTieBreak(a, b)
    }
    if (sortKey === 'site') {
      const cmp = a.sortSite.localeCompare(b.sortSite) * dir
      return cmp !== 0 ? cmp : compareTieBreak(a, b)
    }
    const aVal = numericDimensionSortValue(a, sortKey)
    const bVal = numericDimensionSortValue(b, sortKey)
    if (aVal == null && bVal == null)
      return compareTieBreak(a, b)
    if (aVal == null)
      return 1
    if (bVal == null)
      return -1
    const diff = (aVal - bVal) * dir
    return diff !== 0 ? diff : compareTieBreak(a, b)
  })
}

/**
 * Run async work across `items` with a bounded worker pool (at most
 * `maxConcurrency` concurrent tasks) and cooperative abort support.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!items.length || signal?.aborted)
    return
  const limit = Math.max(1, Math.min(Math.floor(maxConcurrency), items.length))
  let cursor = 0

  const runWorker = async () => {
    while (cursor < items.length && !signal?.aborted) {
      const index = cursor++
      const item = items[index]
      if (item === undefined)
        break
      await worker(item)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()))
}
