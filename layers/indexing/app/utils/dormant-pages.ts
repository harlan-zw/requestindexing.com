// Dormant pages: indexed URLs with zero Search Console clicks and zero
// impressions over the selected window.
//
// `VISION.md`: This app runs no crawler. Classification joins saved Google URL
// Inspection verdicts (`verdict === 'PASS'`) with Search Console page traffic
// only. Never invent word counts, backlink counts, or crawl signals.

import type { TrafficJoinEvidence } from './indexing-rejection-clusters'
import { indexPageTraffic, normalizeUrlForTrafficJoin, pathPatternFor } from './indexing-rejection-clusters'

export interface IndexedUrlCandidate {
  readonly url: string
  readonly verdict?: string | null
  readonly coverageState?: string | null
  readonly lastCrawlTime?: string | null
  readonly lastCheckedAt?: string | null
}

export interface DormantPageRow {
  readonly url: string
  readonly pathname: string
  readonly pathPattern: string
  readonly coverageState: string | null
  readonly lastCrawlTime: string | null
  readonly lastCheckedAt: string | null
  readonly clicks: 0
  readonly impressions: 0
}

export interface DormantRouteFamily {
  readonly pathPattern: string
  readonly dormantCount: number
  readonly indexedCount: number
}

export interface ClassifyDormantPagesInput {
  readonly indexedUrls: readonly IndexedUrlCandidate[]
  /** Total indexed URLs reported by pagination or diagnostics, to flag samples honestly. */
  readonly indexedTotal?: number | null
  readonly traffic: TrafficJoinEvidence
  readonly window: {
    readonly startDate: string
    readonly endDate: string
    readonly days: number
  }
}

export type DormantPagesReport
  = | { readonly _tag: 'unavailable', readonly reason: 'traffic_unavailable' | 'no_indexed_urls' }
    | { readonly _tag: 'refused', readonly reason: 'partial_traffic', readonly loadedPages: number, readonly totalPages: number | null }
    | {
      readonly _tag: 'ready'
      readonly rows: readonly DormantPageRow[]
      readonly families: readonly DormantRouteFamily[]
      readonly totalDormant: number
      readonly totalJudged: number
      readonly activeCount: number
      readonly homepageExcludedCount: number
      readonly sampleTruncated: boolean
      readonly indexedTotal: number
      readonly window: {
        readonly startDate: string
        readonly endDate: string
        readonly days: number
      }
    }

function isHomepageUrl(parsed: URL): boolean {
  return (parsed.pathname === '/' || parsed.pathname === '') && !parsed.search
}

function crawlTimeSortKey(value: string | null): number {
  if (!value)
    return Number.POSITIVE_INFINITY
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY
}

/**
 * Classify inspected indexed URLs (`verdict === 'PASS'`) that received zero
 * clicks and zero impressions in Search Console over the window.
 *
 * Refuses to classify when Search Console page traffic is partial so pages
 * beyond the row cap are never mislabelled as dormant.
 */
export function classifyDormantPages(input: ClassifyDormantPagesInput): DormantPagesReport {
  if (input.traffic._tag === 'unavailable')
    return { _tag: 'unavailable', reason: 'traffic_unavailable' }

  if (input.traffic._tag === 'partial') {
    if (input.traffic.reason === 'coverage_incomplete')
      return { _tag: 'unavailable', reason: 'traffic_unavailable' }
    return {
      _tag: 'refused',
      reason: 'partial_traffic',
      loadedPages: input.traffic.rows.length,
      totalPages: input.traffic.totalPages,
    }
  }

  const trafficByUrl = indexPageTraffic(input.traffic.rows)
  const seen = new Set<string>()
  const dormantRows: DormantPageRow[] = []
  const familyCounts = new Map<string, { dormantCount: number, indexedCount: number }>()
  let activeCount = 0
  let homepageExcludedCount = 0
  let totalIndexedInspected = 0

  for (const row of input.indexedUrls) {
    if (row.verdict !== 'PASS')
      continue
    if (!URL.canParse(row.url))
      continue
    const joinKey = normalizeUrlForTrafficJoin(row.url)
    if (!joinKey || seen.has(joinKey))
      continue
    seen.add(joinKey)

    const parsed = new URL(row.url)
    totalIndexedInspected++

    if (isHomepageUrl(parsed)) {
      homepageExcludedCount++
      continue
    }

    const pattern = pathPatternFor(parsed.pathname)
    const family = familyCounts.get(pattern) ?? { dormantCount: 0, indexedCount: 0 }
    family.indexedCount++

    const metrics = trafficByUrl.get(joinKey)
    const clicks = metrics?.clicks ?? 0
    const impressions = metrics?.impressions ?? 0

    if (clicks === 0 && impressions === 0) {
      family.dormantCount++
      dormantRows.push({
        url: row.url,
        pathname: `${parsed.pathname || '/'}${parsed.search}`,
        pathPattern: pattern,
        coverageState: row.coverageState ?? null,
        lastCrawlTime: row.lastCrawlTime ?? null,
        lastCheckedAt: row.lastCheckedAt ?? null,
        clicks: 0,
        impressions: 0,
      })
    }
    else {
      activeCount++
    }
    familyCounts.set(pattern, family)
  }

  if (totalIndexedInspected === 0)
    return { _tag: 'unavailable', reason: 'no_indexed_urls' }

  dormantRows.sort((left, right) => {
    const crawlDiff = crawlTimeSortKey(left.lastCrawlTime) - crawlTimeSortKey(right.lastCrawlTime)
    if (crawlDiff !== 0)
      return crawlDiff
    return left.pathname.localeCompare(right.pathname) || left.url.localeCompare(right.url)
  })

  const families: DormantRouteFamily[] = [...familyCounts.entries()]
    .filter(([, counts]) => counts.dormantCount >= 2)
    .sort((left, right) => right[1].dormantCount - left[1].dormantCount || left[0].localeCompare(right[0]))
    .slice(0, 8)
    .map(([pathPattern, counts]) => ({
      pathPattern,
      dormantCount: counts.dormantCount,
      indexedCount: counts.indexedCount,
    }))

  const indexedTotal = Math.max(totalIndexedInspected, input.indexedTotal ?? 0)
  return {
    _tag: 'ready',
    rows: dormantRows,
    families,
    totalDormant: dormantRows.length,
    totalJudged: dormantRows.length + activeCount,
    activeCount,
    homepageExcludedCount,
    sampleTruncated: indexedTotal > totalIndexedInspected,
    indexedTotal,
    window: input.window,
  }
}
