<script setup lang="ts">
import type { GscdumpDataRow } from '@gscdump/contracts'
import type { UiTableColumn, UiTableFeatures } from '@nuxtseo/design-system/app/shared/table'
import type { CellContext } from '@tanstack/vue-table'
import type { Period } from '../../../composables/useGscPeriod'
import { useSheetQueue } from '@nuxtseo/design-system/app/composables/useEntitySheet'
import { entitySheetHref } from '@nuxtseo/design-system/app/shared/entity-ref'
import { useRoute } from 'nuxt/app'
import { computed, h, watchEffect } from 'vue'
import { UiProgressPercent } from '#components'
import { readSiteRouteId } from '#layers/pro-saas/shared/site-lookup'
import { deriveUrlBrandKeywords } from '../../../../shared/brand-queries'
import { canonicalQueryKey } from '../../../../shared/canonical-query'
import { isBrandTerm } from '../../../../shared/query-display'
import { tableAvailability } from '../../../../shared/table-availability'
import ProGscdumpEjectMenu from '../../../components/pro/ProGscdumpEjectMenu.vue'
import ProGscTableShell from '../../../components/pro/ProGscTableShell.vue'
import ProQueryLabel from '../../../components/pro/ProQueryLabel.vue'
import { periodToDateRange } from '../../../composables/useGscPeriod'
import {
  useProEntitySparklines,
  useProGscdumpTableData,
  useProGscQueryVariants,
  useProTopAssociations,
} from '../../../composables/useProGscdump'
import { buildBrandFacet, buildQuestionFacet, useProGscFilters } from '../../../composables/useProGscFilters'
import { searchConsoleLink } from '../../../utils/search-console-link'
import { createProGscColumns, getProGscColumnKey } from '../../composables/createProGscColumns'
import { useGscBackfill } from '../../composables/useGscBackfill'
import ProSparklineCell from './ProSparklineCell.vue'
import ProTopPageCell from './ProTopPageCell.vue'

interface KeywordTableRow extends GscdumpDataRow {
  id: string
}

const {
  siteId,
  siteUrl,
  gscdumpSiteId,
  brandTerms,
  pageSize = 12,
  period = '28d',
  searchable = true,
  sortable = true,
  sort: sortProp,
  excludeColumns,
  pageFilter,
  loadMore = true,
} = defineProps<{
  /** The site's public id, used for the row links. */
  siteId: string
  /** The site URL, used to derive brand terms when none are supplied. */
  siteUrl?: string | null
  gscdumpSiteId: string | null | undefined
  /** Brand terms for the brand badge and the Brand facet. */
  brandTerms?: readonly string[]
  pageSize?: number
  period?: Period
  searchable?: boolean
  sortable?: boolean
  pagination?: boolean
  /** Accumulating load-more footer instead of a fixed top-N. */
  loadMore?: boolean
  sort?: { column: string, direction: 'asc' | 'desc' }
  excludeColumns?: string[]
  /** Narrow the queries to one page URL. */
  pageFilter?: string
}>()

const emit = defineEmits<{ available: [value: boolean] }>()

const gscFilters = useProGscFilters()
const classified = computed(() => !!gscFilters.googleSlice.value?.googleBrand)
const rawQueries = computed(() => !!pageFilter || !!gscFilters.googleSlice.value)
const route = useRoute()
const linkSiteId = computed(() => readSiteRouteId(route.params) || siteId)
const dateRange = computed(() => periodToDateRange(period, gscFilters.stableData.value))

// No keyword profile exists yet, so brand terms fall back to what the site URL
// deterministically implies. A caller that knows better passes `brandTerms`.
const brandKeywords = computed(() => (brandTerms?.length ? [...brandTerms] : deriveUrlBrandKeywords(siteUrl)))

// A page-filtered table already breaks down by raw query, so a row IS a
// variant and the canonical grouping would collapse the answer.
const dimension = computed(() => pageFilter ? 'query' as const : 'queryCanonical' as const)

const queryFacets = computed(() => {
  const list = [
    buildBrandFacet(gscFilters.brand.value, brandKeywords.value),
    buildQuestionFacet(gscFilters.questions.value),
    ...(pageFilter ? [{ column: 'page' as const, op: 'eq' as const, value: pageFilter }] : []),
  ].filter((f): f is NonNullable<typeof f> => !!f)
  return list.length ? list : undefined
})

const {
  q,
  page,
  filter,
  sort,
  isLoading,
  isLoadingMore,
  error,
  rows,
  total,
  loadedCount,
  hasMore,
  loadMore: onLoadMore,
  data,
  refresh,
  toggleFilter,
  toggleSort,
} = useProGscdumpTableData<GscdumpDataRow>({
  siteId: computed(() => gscdumpSiteId ?? undefined),
  dimension: dimension.value,
  period: computed(() => period),
  stableData: gscFilters.stableData,
  compareMode: gscFilters.compareMode,
  pageSize,
  loadMore,
  initFilterFromUrl: true,
  defaultSort: sortProp ?? { column: 'clicks', direction: 'desc' },
  // Sort the Query column by the text the user reads. The server can only rank
  // by a metric, so this one happens client-side.
  dimensionSortAccessor: (r: GscdumpDataRow) => r.queryCanonical || r.query || '',
  facets: queryFacets,
})

// Only once the load settles. Reporting "no rows" mid-load pulled the trend
// chart out of the page above while Vue was still hydrating it, which threw
// the whole route into the error boundary.
watchEffect(() => {
  const availability = tableAvailability({ isLoading: isLoading.value, error: error.value, rowCount: rows.value.length })
  if (availability._tag === 'settled')
    emit('available', availability.hasRows)
})

// These two say clicks, not rankings, because that is what they select on. A
// query whose rank collapsed while its clicks held never appears here; the
// falling badge on the query label reports that move instead.
const filters = [
  { key: 'new', label: 'New', icon: 'ai', tooltip: 'Queries that appeared for the first time in this period' },
  { key: 'lost', label: 'Lost', icon: 'trending-down', tooltip: 'Queries that no longer appear in this period' },
  { key: 'improving', label: 'Improving', icon: 'trending-up', tooltip: 'Queries that gained clicks compared to the previous period' },
  { key: 'declining', label: 'Declining', icon: 'down', tooltip: 'Queries that lost clicks compared to the previous period' },
]

const backfill = useGscBackfill()
watchEffect(() => {
  const id = gscdumpSiteId
  const meta = data.value?.meta
  if (id && meta)
    backfill.maybeTrigger(meta, id, refresh)
})

const { clicksColumn, clicksChangeColumn, impressionsColumn, ctrColumn, positionColumn, newBadge, dash } = createProGscColumns<KeywordTableRow>(() => !!data.value?.hasPrevData)

function rowQuery(r: GscdumpDataRow): string {
  return r.queryCanonical || r.query || ''
}

// What the sparkline, variant and top page reads filter on. A canonical row's
// `queryCanonical` is the display label the report wrote over the clustering
// key, and filtering on it matches nothing when the two differ. A raw query
// row, on a page-filtered table, is its own key.
function rowKey(r: GscdumpDataRow): string {
  return canonicalQueryKey(r) || r.query || ''
}

const queryKeys = computed(() => classified.value ? [] : rows.value.map(rowKey).filter(Boolean))

// The variant badge resolves the raw queries folded into a canonical when its
// popover opens, so a table of 25 rows costs nothing until one is asked about.
const queryVariants = useProGscQueryVariants({
  siteId: computed(() => gscdumpSiteId ?? undefined),
  period: computed(() => period),
  stableData: gscFilters.stableData,
  compareMode: gscFilters.compareMode,
})

const topPages = useProTopAssociations({
  gscdumpSiteId: computed(() => gscdumpSiteId ?? undefined),
  range: dateRange,
  group: dimension.value,
  keys: queryKeys,
})

const sparkMetric = computed(() => gscFilters.columns.value[0] === 'clicks' ? 'clicks' : 'impressions')
const sparklines = useProEntitySparklines({
  gscdumpSiteId: computed(() => gscdumpSiteId ?? undefined),
  range: dateRange,
  dimension: dimension.value,
  keys: queryKeys,
  metric: sparkMetric,
  facets: queryFacets,
})

function isBrandKeyword(query: string) {
  return isBrandTerm(query, brandKeywords.value)
}

const tableData = computed<KeywordTableRow[]>(() => rows.value
  .filter(r => rowQuery(r))
  .map((r, i) => ({ ...r, id: rowQuery(r) || String(i) })))

useSheetQueue({
  id: 'gsc-queries',
  kind: 'query',
  total: () => tableData.value.length,
  positionOf: ref => ref.kind === 'query' ? tableData.value.findIndex(row => rowKey(row) === ref.key || rowQuery(row) === ref.key) : -1,
  at: (index) => {
    const row = tableData.value[index]
    const key = row ? rowKey(row) : ''
    return key ? { kind: 'query', key } : null
  },
})

const ejectTarget = computed(() => {
  if (!gscdumpSiteId)
    return null
  // Omit handoff when active filters cannot be faithfully expressed in the CLI/MCP target.
  if (
    (filter.value && filter.value !== 'default')
    || (gscFilters.searchType?.value && gscFilters.searchType.value !== 'web')
    || gscFilters.country?.value
    || gscFilters.device?.value
    || gscFilters.brand?.value
    || gscFilters.questions?.value
    || gscFilters.googleSlice?.value
  ) {
    return null
  }
  if (pageFilter) {
    if (q.value)
      return null
    return {
      kind: 'page-details' as const,
      siteId: gscdumpSiteId,
      url: pageFilter,
      startDate: dateRange.value.start,
      endDate: dateRange.value.end,
    }
  }
  return {
    kind: 'search-console-queries' as const,
    siteId: gscdumpSiteId,
    startDate: dateRange.value.start,
    endDate: dateRange.value.end,
    search: q.value || undefined,
  }
})

const columns = computed<UiTableColumn<KeywordTableRow>[]>(() => {
  const allCols: UiTableColumn<KeywordTableRow>[] = [
    {
      accessorKey: 'keyword',
      header: rawQueries.value ? 'Raw query' : 'Query',
      tooltip: 'The search term users type into Google',
      enableSorting: sortable,
      rowHeader: true,
      ui: { td: { base: 'max-w-0 w-full' } },
      cell: ({ row }: CellContext<UiTableFeatures, KeywordTableRow, unknown>) => {
        const r = row.original
        const query = rowQuery(r)
        const key = rowKey(r)
        const loadedVariants = queryVariants.variantsFor(key)
        return h('div', { class: 'flex items-center gap-3 min-w-0' }, [
          h('div', { class: 'relative min-w-0 flex-1' }, [
            h(UiProgressPercent, { value: r.clicks, total: data.value?.totalClicks }, () => [
              h(ProQueryLabel, {
                keyword: query,
                queryCanonical: key,
                variantCount: rawQueries.value ? undefined : r.variantCount,
                variants: loadedVariants?.length ? loadedVariants : r.variants,
                variantsLoading: queryVariants.loadingFor(key),
                brand: isBrandKeyword(query),
                to: classified.value
                  ? undefined
                  : searchConsoleLink(
                      entitySheetHref(
                        `/pro/dashboard/sites/${linkSiteId.value}/search-console/queries`,
                        { kind: 'query', key: key || query },
                        rawQueries.value ? 'rawQuery=1' : undefined,
                      ),
                      route.query,
                    ),
                onVariantOpen: () => queryVariants.open(key),
              }, () => newBadge(r)),
            ]),
          ]),
          !classified.value && h(ProSparklineCell, {
            data: sparklines.map.value.get(key) ?? null,
            pending: sparklines.pending.value,
            error: !!sparklines.error.value,
            dates: sparklines.dates.value,
            label: query,
            period,
            metricLabel: sparkMetric.value === 'clicks' ? 'Clicks' : 'Impressions',
            partial: !gscFilters.stableData.value,
            width: 96,
            height: 20,
          }),
        ])
      },
    },
    { ...clicksColumn({ noInlineTrend: true }) },
    { ...clicksChangeColumn() },
    { ...impressionsColumn() },
    { ...ctrColumn() },
    { ...positionColumn() },
    {
      accessorKey: 'page',
      header: 'Top page',
      tooltip: 'The page on your site that ranks highest for this query',
      visibleFrom: 'xl',
      enableSorting: false,
      cell: ({ row }: CellContext<UiTableFeatures, KeywordTableRow, unknown>) => {
        if (!gscdumpSiteId)
          return dash()
        return h(ProTopPageCell, {
          siteId,
          page: topPages.map.value.get(rowKey(row.original)) ?? null,
          pending: topPages.pending.value,
        })
      },
    },
  ]
  return allCols.filter((col) => {
    const key = getProGscColumnKey(col)
    return !(classified.value && key === 'page') && (!key || !(excludeColumns || []).includes(key))
  })
})
</script>

<template>
  <div v-if="classified" role="status" class="flex flex-wrap items-center justify-between gap-3 py-2 text-sm text-muted">
    <span>Query details and trends are unavailable with Google classification. Clear Google classification to view them.</span>
    <UiButton size="xs" purpose="secondary" @click="gscFilters.selectGoogleBrand('')">
      All queries
    </UiButton>
  </div>
  <ProGscTableShell
    :filters="filters"
    dimension="queryCanonical"
    search-placeholder="Search queries..."
    empty-icon="i-lucide-search-code"
    empty-title="No queries found"
    empty-default-description="No query data was returned for this period. Try a wider date range."
    item-label="queries"
    table-label="Search queries"
    :sort="sort"
    :sortable="sortable"
    :searchable="searchable"
    :page-size="pageSize"
    :q="q"
    :filter="filter"
    :is-loading="isLoading"
    :error="error"
    :rows="tableData"
    :total="total"
    :page="page"
    :columns="columns"
    :table-data="tableData"
    :load-more="loadMore"
    :has-more="hasMore"
    :is-loading-more="isLoadingMore"
    :loaded-count="loadedCount"
    :has-prev-data="data?.hasPrevData"
    :comparison-refused="data?.comparisonRefused"
    :warnings="data?.warnings"
    @update:q="q = $event"
    @update:page="page = $event"
    @toggle-filter="toggleFilter($event)"
    @load-more="onLoadMore"
    @retry="refresh"
    @sort-column="toggleSort"
  >
    <template #toolbar>
      <ProGscdumpEjectMenu v-if="ejectTarget" :target="ejectTarget" />
    </template>
  </ProGscTableShell>
</template>
