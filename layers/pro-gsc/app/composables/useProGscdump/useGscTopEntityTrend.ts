import type { TopEntityStackResult } from '@nuxtseo/design-system/app/utils/topEntityStack'
import type { Metric } from 'gscdump/query'
import type { MaybeRefOrGetter, Ref } from 'vue'
import type { GscFacet } from '../../../shared/utils/gsc-facets'
import { bucketTopEntities } from '@nuxtseo/design-system/app/utils/topEntityStack'
import { onScopeDispose, ref, shallowRef, toValue, watch } from 'vue'
import { logWarn } from '~~/shared/logging'
import { breakdownRequest, entityDailySeriesRequest, parseLiveSearchPerformanceRequest, siteDailySeriesRequest } from '../../../shared/analytics-requests'
import { isSearchOperatorQuery } from '../../../shared/search-operator-queries'
import { rankTrendEntities, trendDayRows } from '../../../shared/top-entity-trend'
import { googleDimension, googleRowFilters, readGoogleDashboardRows, readGoogleEntitySeries } from '../../utils/google-dashboard-rows'
import { useProGscFilters } from '../useProGscFilters'
import { useProGscdump } from './useProGscdump'

export type GscTrendDimension = 'query' | 'page' | 'country'

export interface UseGscTopEntityTrendOptions {
  /** gscdump site id. */
  gscdumpSiteId: MaybeRefOrGetter<string | null | undefined>
  dimension: GscTrendDimension
  metric: MaybeRefOrGetter<Metric>
  range: MaybeRefOrGetter<{ start: string, end: string }>
  /** How many entities stay named before the rest roll into "Other". */
  topN?: MaybeRefOrGetter<number>
  maxBuckets?: number
  facets?: MaybeRefOrGetter<readonly GscFacet[] | undefined>
}

// Queries rank and plot by `queryCanonical`, not the raw query. The raw
// dimension splits one search intent across every casing and spacing variant,
// so the top five raw strings hold a tiny share of the total and the residual
// "Other" band swallows the chart.
const TREND_DIMENSION = {
  query: 'queryCanonical',
  page: 'page',
  country: 'country',
} as const

type Row = Record<string, unknown>

/**
 * Top N entities over time, feeding `UiTopEntityStackChart` through the shared
 * `bucketTopEntities` bucketing. Three reads: the ranked candidates, the site's
 * own daily total (the "Other" residual is total minus the named bands), and
 * the named entities' daily series. A list report rejects the `date`
 * dimension, so the two daily reads are rows reads.
 */
export function useGscTopEntityTrend(opts: UseGscTopEntityTrendOptions): {
  result: Ref<TopEntityStackResult>
  pending: Ref<boolean>
  error: Ref<Error | null>
  refresh: () => Promise<void>
} {
  const gscdump = useProGscdump()
  const result = shallowRef<TopEntityStackResult>({ buckets: [], series: [] })
  // The server never reads, so it must render the state the client starts in:
  // loading whenever a read is due. Starting idle rendered the empty state on
  // the server, and hydrating the chart over it mounted the plot at the wrong
  // width.
  const initialRange = toValue(opts.range)
  const pending = ref(!!toValue(opts.gscdumpSiteId) && !!initialRange?.start && !!initialRange?.end)
  const error = ref<Error | null>(null)
  const filters = useProGscFilters()
  const dimension = TREND_DIMENSION[opts.dimension]

  let token = 0
  // A refetch that outlives its panel must stop at its next checkpoint rather
  // than keep reading against a torn-down scope.
  let stopped = false
  onScopeDispose(() => {
    stopped = true
    token++
  })

  async function refetch(): Promise<void> {
    const current = ++token
    // Each pipeline owns its errors. A replaced read must not hide a newer chart.
    async function readRows(read: () => Promise<{ rows?: readonly unknown[] } | null | undefined>): Promise<Row[] | null> {
      return read()
        .then(response => (response?.rows ?? []) as Row[])
        .catch((cause: unknown) => {
          if (current === token)
            error.value = cause instanceof Error ? cause : new Error('Search trend could not load.')
          return null
        })
    }
    error.value = null
    const siteId = toValue(opts.gscdumpSiteId)
    const metric = toValue(opts.metric)
    const range = toValue(opts.range)
    const topN = toValue(opts.topN) ?? 5
    const maxBuckets = opts.maxBuckets ?? 10
    const facets = toValue(opts.facets)
    const searchType = filters.searchType.value
    // Operator rows are dropped after the ranking, so over-fetch to keep the
    // named band count intact.
    const candidateLimit = Math.max(topN + 2, 7) + (opts.dimension === 'query' ? 10 : 0)

    if (!import.meta.client || stopped || !siteId || !range?.start || !range?.end) {
      result.value = { buckets: [], series: [] }
      pending.value = false
      return
    }
    pending.value = true
    result.value = { buckets: [], series: [] }

    const google = toValue(filters.googleSlice)
    const orderBy = { column: metric, dir: metric === 'position' ? 'asc' as const : 'desc' as const }
    const filtersForRows = google ? googleRowFilters(google, facets ?? []) : []
    const readGoogle = google && (async (dimensions: Parameters<typeof readGoogleDashboardRows>[2]['dimensions'], limit: number, sort = false) => ({
      rows: await readGoogleDashboardRows(async (body) => {
        const response = await gscdump.queryAnalyticsRows({ params: { siteId }, body: parseLiveSearchPerformanceRequest(body) }, true)
        return response.rows
      }, google, { range, dimensions, filters: filtersForRows, limit, orderBy: sort ? orderBy : undefined }),
    }))
    const ranking = readRows(async () => readGoogle
      ? readGoogle([googleDimension(dimension)], candidateLimit, true)
      : gscdump.queryAnalyticsReport({
          params: { siteId },
          body: breakdownRequest({
            searchType,
            dimension,
            range,
            comparisonRange: null,
            facets,
            orderBy,
            rowLimit: candidateLimit,
          }),
        }, true))
    // Totals need no ranked keys. Keep failures as values until the ranking
    // names entities whose chart needs the total.
    const totals = (readGoogle
      ? readGoogle(['date'], 25_000)
      : gscdump.queryAnalyticsRows({
          params: { siteId },
          body: siteDailySeriesRequest({ searchType, range, metric, facets }),
        }, true)).then(
      response => ({ _tag: 'Ok', rows: response?.rows ?? [] } as const),
      cause => ({ _tag: 'Err', cause } as const),
    )
    const candidates = await ranking
    if (current !== token)
      return
    if (!candidates) {
      pending.value = false
      return
    }

    const entities = rankTrendEntities(candidates, {
      dimension,
      metric,
      topN,
      exclude: opts.dimension === 'query' ? isSearchOperatorQuery : undefined,
    })

    if (!entities.length) {
      result.value = { buckets: [], series: [] }
      pending.value = false
      return
    }

    const [total, entityRows] = await Promise.all([
      totals,
      readRows(async () => google
        ? { rows: await readGoogleEntitySeries(async (body) => {
            const response = await gscdump.queryAnalyticsRows({ params: { siteId }, body: parseLiveSearchPerformanceRequest(body) }, true)
            return response.rows
          }, google, { range, dimension, keys: entities.map(entity => entity.key), filters: filtersForRows }) }
        : gscdump.queryAnalyticsRows({
            params: { siteId },
            body: entityDailySeriesRequest({ searchType, dimension, keys: entities.map(entity => entity.key), range, metric, facets }),
          }, true)),
    ])
    if (current !== token)
      return
    if (total._tag === 'Err') {
      error.value = total.cause instanceof Error ? total.cause : new Error('Search trend could not load.')
      pending.value = false
      return
    }
    if (!entityRows) {
      pending.value = false
      return
    }

    const totalsByDate = new Map<string, number>()
    for (const row of total.rows) {
      const day = String(row.date ?? '')
      if (day)
        totalsByDate.set(day, Number(row[metric] ?? 0) || 0)
    }
    const dates = [...totalsByDate.keys()].sort()
    if (dates.length < 2) {
      result.value = { buckets: [], series: [] }
      pending.value = false
      return
    }

    // Operator strings were dropped by label before ranking, so every row here
    // belongs to a named band. Its key is the clustering key, which is not the
    // string an operator check should read.
    const dayRows = trendDayRows(entityRows, { dimension, metric, entities })
    // The ranking proved these entities hold the metric, so their daily read
    // must return rows. An empty answer is a failed read: charted, the totals
    // alone would draw every click as "All Others", a false answer that reads
    // as data.
    const rankedVolume = metric === 'clicks' || metric === 'impressions'
    if (!dayRows.length || (rankedVolume && !dayRows.some(row => row.value > 0))) {
      logWarn('gscdump.top_entity.rows_missing', new Error('Ranked entities returned no daily rows'), { dimension, metric, entities: entities.length })
      error.value = new Error('Search trend could not load.')
      pending.value = false
      return
    }
    result.value = bucketTopEntities({
      dates,
      rows: dayRows,
      totals: dates.map(d => totalsByDate.get(d) ?? 0),
      topN,
      maxBuckets,
    })
    pending.value = false
  }

  if (import.meta.client) {
    // Parent renders can replace range and facet objects without changing
    // the request. Keep the answered trend for equal request values.
    watch(
      [
        () => toValue(opts.gscdumpSiteId),
        () => toValue(opts.metric),
        () => {
          const range = toValue(opts.range)
          return `${range?.start}|${range?.end}`
        },
        () => opts.dimension,
        () => toValue(opts.topN),
        filters.searchType,
        () => toValue(filters.googleSlice),
        () => JSON.stringify(toValue(opts.facets) ?? []),
      ],
      refetch,
      { immediate: true },
    )
  }

  return { result, pending, error, refresh: refetch }
}
