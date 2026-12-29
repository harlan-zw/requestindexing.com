// Which part of the Site is Google refusing, joined with Search Console traffic.
//
// Groups refused URLs (`crawled_not_indexed`, `discovered_not_indexed`,
// `soft_404`) by their first path segment and joins Search Console page clicks
// and impressions over the selected window.
//
// `VISION.md`: This app runs no crawler. Traffic comes strictly from Search
// Console, and a `prune` indicator appears ONLY when the full page traffic set
// for the window is loaded (`traffic._tag === 'complete'`) and the cluster has
// zero clicks and zero impressions. A partial or unavailable traffic read never
// guesses `prune`.

/** One inspected URL, as far as clustering is concerned. */
export interface RejectionClusterRow {
  url: string
  issueType?: string | null
}

/** One Search Console page traffic row. */
export interface PageTrafficRow {
  page: string
  clicks: number
  impressions: number
}

/**
 * Search Console page traffic evidence for joining against URL clusters.
 *
 * - `complete`: every ranked page in the window was loaded (`rows.length >= totalPages`).
 *   A cluster with zero matched clicks and impressions is reliably zero-traffic.
 * - `partial`: the ranked page query hit its row cap before every page was read.
 *   Observed clicks/impressions are shown, and `prunable` stays false so a page
 *   beyond the cap is never mistaken for dead.
 * - `unavailable`: traffic was not loaded or failed to load.
 */
export type TrafficPartialReason = 'row_limit' | 'coverage_incomplete'

export type TrafficJoinEvidence
  = | { readonly _tag: 'unavailable' }
    | { readonly _tag: 'partial', readonly reason?: TrafficPartialReason, readonly rows: readonly PageTrafficRow[], readonly totalPages: number | null, readonly windowDays: number }
    | { readonly _tag: 'complete', readonly rows: readonly PageTrafficRow[], readonly totalPages: number, readonly windowDays: number }

export interface RejectionIssueBreakdown {
  readonly crawledNotIndexed: number
  readonly discoveredNotIndexed: number
  readonly soft404: number
}

export interface RejectionCluster {
  /** The grouping key, for example `/tag/*`. Stable enough to deep link on. */
  pathPattern: string
  /** Rejected URLs in this cluster. */
  count: number
  /** This cluster's share of the rejected set, from 0 to 1. */
  share: number
  /** Up to three URLs, so the reader can check the cluster is what they think. */
  sampleUrls: string[]
  /** Breakdown by refusal bucket inside this cluster. */
  issueBreakdown: RejectionIssueBreakdown
  /** Sum of Search Console clicks across URLs in this cluster, or null when traffic is unavailable. */
  clicks: number | null
  /** Sum of Search Console impressions across URLs in this cluster, or null when traffic is unavailable. */
  impressions: number | null
  /** True only when complete Search Console traffic shows zero clicks and zero impressions. */
  prunable: boolean
}

export interface UnclusteredRejectedUrl {
  readonly url: string
  readonly pathname: string
  readonly issueType: string
  readonly clicks?: number
  readonly impressions?: number
  readonly prunable?: boolean
}

export interface RejectionClusterReport {
  clusters: RejectionCluster[]
  /** Refused URLs from routes below `minClusterSize`, sorted by path and capped at `limit`. */
  unclusteredUrls: UnclusteredRejectedUrl[]
  /** Every refused URL in the sample. */
  rejectedTotal: number
  /** Refused URLs that landed in a returned cluster. */
  clusteredTotal: number
  /** Completeness of the joined Search Console traffic evidence. */
  trafficState: 'complete' | 'partial' | 'unavailable'
  /** Why traffic is partial (`row_limit` cap vs `coverage_incomplete` history). */
  trafficPartialReason: TrafficPartialReason | null
  /** Window length in days when traffic evidence is loaded. */
  trafficWindowDays: number | null
}

/**
 * The refusal buckets, in the order they explain each other. Google fetched these
 * and refused, Google found these and never fetched, Google got an empty page.
 */
export const REJECTION_ISSUE_TYPES = ['crawled_not_indexed', 'discovered_not_indexed', 'soft_404'] as const

export interface ClusterRejectedUrlsOptions {
  /** Drop clusters smaller than this. A cluster of one is a page, not a set. */
  minClusterSize?: number
  /** Keep at most this many clusters, largest or highest-traffic first. */
  limit?: number
  /** Restrict to these issue types. Defaults to the three refusal buckets. */
  issueTypes?: readonly string[]
  /** Optional Search Console page traffic for traffic-joined clusters. */
  traffic?: TrafficJoinEvidence
}

export function pathPatternFor(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean)
  const first = segments[0]
  if (!first)
    return '/'
  return segments.length > 1 ? `/${first}/*` : `/${first}`
}

/**
 * Canonical lookup key for joining URL Inspection URLs with Search Console page
 * rows. Normalizes protocol/hostname casing and trims trailing slashes on
 * non-root paths while preserving query strings.
 */
export function normalizeUrlForTrafficJoin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || !URL.canParse(trimmed))
    return null
  const parsed = new URL(trimmed)
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : (parsed.pathname || '/')
  return `${host}${path}${parsed.search}`
}

export function indexPageTraffic(rows: readonly PageTrafficRow[]): Map<string, { clicks: number, impressions: number }> {
  const map = new Map<string, { clicks: number, impressions: number }>()
  for (const row of rows) {
    const key = normalizeUrlForTrafficJoin(row.page)
    if (!key)
      continue
    const existing = map.get(key)
    const clicks = Number.isFinite(row.clicks) ? Math.max(0, row.clicks) : 0
    const impressions = Number.isFinite(row.impressions) ? Math.max(0, row.impressions) : 0
    if (existing) {
      existing.clicks += clicks
      existing.impressions += impressions
    }
    else {
      map.set(key, { clicks, impressions })
    }
  }
  return map
}

export function clusterRejectedUrls(
  rows: readonly RejectionClusterRow[],
  options: ClusterRejectedUrlsOptions = {},
): RejectionClusterReport {
  const minClusterSize = options.minClusterSize ?? 2
  const limit = options.limit ?? 8
  const wanted = new Set(options.issueTypes ?? REJECTION_ISSUE_TYPES)
  const traffic = options.traffic ?? { _tag: 'unavailable' }
  const hasTraffic = traffic._tag !== 'unavailable'
  const trafficComplete = traffic._tag === 'complete'
  const trafficByUrl = hasTraffic ? indexPageTraffic(traffic.rows) : null

  interface Bucket {
    count: number
    sampleUrls: string[]
    items: UnclusteredRejectedUrl[]
    crawledNotIndexed: number
    discoveredNotIndexed: number
    soft404: number
    clicks: number
    impressions: number
  }

  const byPattern = new Map<string, Bucket>()
  let rejectedTotal = 0

  for (const row of rows) {
    if (!row.issueType || !wanted.has(row.issueType))
      continue
    if (!URL.canParse(row.url))
      continue
    const joinKey = normalizeUrlForTrafficJoin(row.url)

    rejectedTotal++
    const parsed = new URL(row.url)
    const pattern = pathPatternFor(parsed.pathname)
    const bucket = byPattern.get(pattern) ?? {
      count: 0,
      sampleUrls: [],
      items: [],
      crawledNotIndexed: 0,
      discoveredNotIndexed: 0,
      soft404: 0,
      clicks: 0,
      impressions: 0,
    }
    bucket.count++
    if (row.issueType === 'crawled_not_indexed')
      bucket.crawledNotIndexed++
    else if (row.issueType === 'discovered_not_indexed')
      bucket.discoveredNotIndexed++
    else if (row.issueType === 'soft_404')
      bucket.soft404++

    const metrics = trafficByUrl && joinKey ? trafficByUrl.get(joinKey) : undefined
    const rowClicks = hasTraffic ? (metrics?.clicks ?? 0) : null
    const rowImpressions = hasTraffic ? (metrics?.impressions ?? 0) : null
    if (rowClicks !== null)
      bucket.clicks += rowClicks
    if (rowImpressions !== null)
      bucket.impressions += rowImpressions

    if (bucket.sampleUrls.length < 3)
      bucket.sampleUrls.push(row.url)

    bucket.items.push({
      url: row.url,
      pathname: `${parsed.pathname || '/'}${parsed.search}`,
      issueType: row.issueType,
      ...(hasTraffic
        ? {
            clicks: rowClicks ?? 0,
            impressions: rowImpressions ?? 0,
            prunable: trafficComplete && rowClicks === 0 && rowImpressions === 0,
          }
        : {}),
    })
    byPattern.set(pattern, bucket)
  }

  const clusters: RejectionCluster[] = [...byPattern.entries()]
    .filter(([, bucket]) => bucket.count >= minClusterSize)
    .sort((left, right) => {
      if (hasTraffic) {
        // High-traffic clusters sort above zero-traffic ones so pruning risk is
        // obvious first, matching nuxtseo.com ProSiteQualityRejectionClusters.
        const clickDiff = right[1].clicks - left[1].clicks
        if (clickDiff !== 0)
          return clickDiff
        const imprDiff = right[1].impressions - left[1].impressions
        if (imprDiff !== 0)
          return imprDiff
      }
      return right[1].count - left[1].count || left[0].localeCompare(right[0])
    })
    .slice(0, limit)
    .map(([pathPattern, bucket]) => ({
      pathPattern,
      count: bucket.count,
      // Share of the whole refused set, not of the clustered part, so the numbers
      // on screen never add up to more than the total the page reports.
      share: rejectedTotal > 0 ? bucket.count / rejectedTotal : 0,
      sampleUrls: bucket.sampleUrls,
      issueBreakdown: {
        crawledNotIndexed: bucket.crawledNotIndexed,
        discoveredNotIndexed: bucket.discoveredNotIndexed,
        soft404: bucket.soft404,
      },
      clicks: hasTraffic ? bucket.clicks : null,
      impressions: hasTraffic ? bucket.impressions : null,
      prunable: trafficComplete && bucket.clicks === 0 && bucket.impressions === 0,
    }))

  const unclusteredUrls = [...byPattern.values()]
    .filter(bucket => bucket.count < minClusterSize)
    .flatMap(bucket => bucket.items)
    .sort((left, right) => left.pathname.localeCompare(right.pathname) || left.url.localeCompare(right.url))
    .slice(0, limit)

  return {
    clusters,
    unclusteredUrls,
    rejectedTotal,
    clusteredTotal: clusters.reduce((total, cluster) => total + cluster.count, 0),
    trafficState: traffic._tag,
    trafficPartialReason: traffic._tag === 'partial' ? (traffic.reason ?? 'row_limit') : null,
    trafficWindowDays: traffic._tag === 'unavailable' ? null : traffic.windowDays,
  }
}
