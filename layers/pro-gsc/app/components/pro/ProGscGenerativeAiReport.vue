<script setup lang="ts">
import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1, GenerativeAiReportQueryV1 } from '@gscdump/contracts/v1'
import type { CompareMode, Period } from '@gscdump/sdk/period'
import type { ActiveFilterItem } from '@nuxtseo/design-system/app/components/element/UiActiveFilters.vue'
import type { UiTableColumn } from '@nuxtseo/design-system/app/shared/table'
import { GENERATIVE_AI_FIRST_DATE, GENERATIVE_AI_SEARCH_TYPES } from '@gscdump/contracts/search-types'
import { generativeAiReportQueryV1Schema } from '@gscdump/contracts/v1'
import { compareRange, getGscUnstableCutoffDate, periodToDateRange } from '@gscdump/sdk/period'
import { COMPARE_OPTIONS, GSC_COLUMN_OPTIONS } from '@gscdump/sdk/period-presets'
import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import UiCtrMetric from '@nuxtseo/design-system/app/components/data/UiCtrMetric.vue'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { fmtGscMetric, formatGroupedNumber, formatReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { useChartBrush } from '@nuxtseo/design-system/app/composables/useChartBrush'
import { listViewState } from '@nuxtseo/design-system/app/shared/view-state'
import { countryData } from '@nuxtseo/design-system/app/utils/countries'
import { deltaComparisonCaption } from '@nuxtseo/design-system/app/utils/metric-delta'
import { calendarChartRows } from '@nuxtseo/pro-search/shared/compare-align'
import { useMounted } from '@vueuse/core'
import { withQuery } from 'ufo'
import { computed, h, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { resolveFleetTrendCompareAlignment } from '../../../shared/fleet-search-console'
import { GSC_COLUMN_TOOLTIPS } from '../../../shared/gsc-filter-model'
import { parseGscdumpError } from '../../composables/_gscdump-error'
import { useGscdumpQuery } from '../../composables/useProGscdump/_internal'
import { queryStringValue, writeProFilterQuery } from '../../composables/useProUrlSyncedFilter'
import { selectedFilterValues } from '../../utils/google-search-slice'
import { gscMetricDelta } from '../../utils/gsc-delta'
import ProDateRangePicker from './ProDateRangePicker.vue'
import ProGraphGsc from './ProGraphGsc.vue'
import SearchTypePicker from './SearchTypePicker.vue'

type Dimension = NonNullable<GenerativeAiReportQueryV1['dimension']>
type Metric = 'clicks' | 'impressions' | 'ctr'
interface ReportRow {
  key: string
  clicks: number
  impressions: number
  ctr: number
}

const { siteId, siteHost, gscdumpSiteId } = defineProps<{
  siteId: string
  siteHost?: string | null
  gscdumpSiteId?: string
}>()
const period = defineModel<Period>('period', { required: true })
const compareMode = defineModel<CompareMode>('compareMode', { required: true })
const selectedSearchType = defineModel<GscSearchType>('searchType', { required: true })
const country = defineModel<string>('country', { required: true })
const device = defineModel<string>('device', { required: true })
const route = useRoute()
const mounted = useMounted()
const reportRegion = useTemplateRef<HTMLElement>('reportRegion')

const ROW_LIMIT = 500
const SUMMARY_ROWS = 5
const labels: Record<Dimension, string> = { date: 'Date', page: 'Page', country: 'Country', device: 'Device' }
const metricOptions = GSC_COLUMN_OPTIONS.flatMap(option => option.key === 'position'
  ? []
  : [{ ...option, key: option.key as Metric, tooltip: option.key === 'ctr' ? GSC_COLUMN_TOOLTIPS.ctr : undefined }])
const columns = ref<string[]>(['clicks', 'impressions'])
const chartMetrics = computed(() => metricOptions.filter(option => columns.value.includes(option.key)))
const expanded = ref<Record<Dimension, boolean>>({ date: false, page: false, country: false, device: false })
const searchType = computed({
  get: () => GENERATIVE_AI_SEARCH_TYPES.find(type => type === selectedSearchType.value) ?? 'web',
  set: (type: GscSearchType) => { selectedSearchType.value = type },
})
const supportsDevice = computed(() => searchType.value !== 'discover')
const filterOptions = {
  country: Object.entries(countryData)
    .map(([value, item]) => ({ value, label: item.name, icon: `i-circle-flags:${item.alpha2}`, keywords: [value, item.alpha2] }))
    .sort((a, b) => a.label.localeCompare(b.label)),
  device: [
    { value: 'DESKTOP', label: 'Desktop', icon: 'monitor' },
    { value: 'MOBILE', label: 'Mobile', icon: 'smartphone' },
    { value: 'TABLET', label: 'Tablet', icon: 'i-lucide-tablet' },
  ],
}
const filterDimensions = computed(() => [
  { label: 'Country', value: 'country' as const, icon: 'globe' },
  ...(supportsDevice.value ? [{ label: 'Device', value: 'device' as const, icon: 'monitor' }] : []),
])
const filters = computed(() => ({
  country: selectedFilterValues(country.value).filter(value => /^[a-z]{3}$/.test(value)),
  device: supportsDevice.value
    ? selectedFilterValues(device.value).filter(value => filterOptions.device.some(option => option.value === value))
    : [],
}))
const countryFilter = computed(() => filters.value.country.join(',') || undefined)
const invalidCountryFilter = computed(() => !generativeAiReportQueryV1Schema.shape.country.safeParse(countryFilter.value).success)
const filterLabels = computed(() => ({
  country: filters.value.country.map(value => groupLabel('country', value)).join(', '),
  device: filters.value.device.map(value => groupLabel('device', value)).join(', '),
}))
const dimensionFilters = computed<ActiveFilterItem[]>(() => filterDimensions.value
  .filter(({ value }) => filterLabels.value[value])
  .map(({ label, value, icon }) => ({ key: value, label, value: filterLabels.value[value], icon })))
const filterMenu = useTemplateRef<{ openDimension: (value: string) => void }>('filterMenu')

function setFilter(key: 'country' | 'device', values: string[]) {
  const selection = selectedFilterValues(values.join(',')).join(',')
  if (key === 'country')
    country.value = selection
  else
    device.value = selection
}

function isSitePage(value: string) {
  const url = URL.parse(value)
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:')
    && !url.username && !url.password && !value.includes('#') && url.hostname === siteHost
}

const requestedPage = computed(() => queryStringValue(route.query.aiPage))
const page = computed(() => requestedPage.value && isSitePage(requestedPage.value) ? requestedPage.value : undefined)
const hasPageSelection = computed(() => route.query.aiPage !== undefined)
const invalidPage = computed(() => !!siteHost && hasPageSelection.value && !page.value)
const pageRoute = (url?: string) => ({ query: { ...route.query, aiPage: url }, hash: route.hash })
const pageDetail = computed(() => page.value
  ? withQuery(`/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console/pages/${encodeURIComponent(page.value)}`, {
      period: period.value,
      searchType: searchType.value,
    })
  : undefined)
watch(page, () => reportRegion.value?.focus(), { flush: 'post' })
const activeFilters = computed<ActiveFilterItem[]>(() => [
  ...(page.value ? [{ key: 'page', label: 'Page', value: groupLabel('page', page.value), editable: false }] : []),
  ...dimensionFilters.value,
])

function removeFilter({ key }: ActiveFilterItem) {
  if (key === 'page')
    return navigateTo(pageRoute())
  if (key === 'country' || key === 'device')
    setFilter(key, [])
}

function clearFilters(includePage = false) {
  country.value = ''
  if (supportsDevice.value)
    device.value = ''
  return writeProFilterQuery(route, {
    country: undefined,
    ...(supportsDevice.value && { device: undefined }),
    ...(includePage && { aiPage: undefined }),
  })
}

const selection = computed(() => ({ period: period.value, searchType: searchType.value, page: page.value }))
const latestDate = getGscUnstableCutoffDate()
const range = computed(() => {
  const requested = periodToDateRange(selection.value.period, true)
  const start = requested.start < GENERATIVE_AI_FIRST_DATE ? GENERATIVE_AI_FIRST_DATE : requested.start
  const end = requested.end > latestDate ? latestDate : requested.end
  if (start > end)
    return null
  return start === requested.start && end === requested.end
    ? requested
    : periodToDateRange(`custom:${start}:${end}`, true)
})
const zoom = shallowRef<{ from: Period, to: Period }>()
const datePickerPeriod = computed<Period>({
  get: (): Period => {
    if (!range.value)
      return period.value
    const requested = periodToDateRange(period.value, true)
    return requested.start === range.value.start && requested.end === range.value.end
      ? period.value
      : `custom:${range.value.start}:${range.value.end}`
  },
  set: (value) => {
    zoom.value = undefined
    period.value = value
  },
})
const firstDate = formatReportingDay(GENERATIVE_AI_FIRST_DATE, { dateStyle: 'long' })
const previousRange = computed(() => {
  if (!range.value)
    return null
  const previous = compareRange(range.value, compareMode.value)
  return previous && previous.start >= GENERATIVE_AI_FIRST_DATE && previous.end <= latestDate ? previous : null
})

function readReport(dimension?: Dimension, enabled: () => boolean = () => true, window: () => { start: string, end: string } | null = () => range.value) {
  const query = computed(() => {
    const dates = window()
    if (!dates || (hasPageSelection.value && !selection.value.page) || !enabled())
      return null
    const request = generativeAiReportQueryV1Schema.safeParse({
      startDate: dates.start,
      endDate: dates.end,
      searchType: selection.value.searchType,
      page: selection.value.page,
      country: countryFilter.value,
      ...(filters.value.device.length && { device: filters.value.device.join(',') }),
      dimension,
      limit: dimension ? ROW_LIMIT : 1,
    })
    return request.success ? request.data : null
  })
  const key = computed(() => JSON.stringify(['gsc-ai-site', gscdumpSiteId, dimension, query.value]))
  const read = useGscdumpQuery<GenerativeAiReportDataV1>(
    key,
    () => query.value ? gscdumpSiteId : undefined,
    (id, client, signal) => {
      if (!query.value)
        throw new Error('A valid Generative AI report is required.')
      return client.getSiteGenerativeAiReport({ params: { siteId: id }, query: query.value }, { signal })
    },
    [],
    { watch: false },
  )
  return { ...read, key }
}

const totalsQuery = readReport()
const dateQuery = readReport('date')
const previousDateQuery = readReport('date', undefined, () => previousRange.value)
const previousTotalsQuery = readReport(undefined, undefined, () => previousRange.value)
function isReportRefusal(error: unknown) {
  const cause = error instanceof Error && isGscdumpV1Error(error.cause) ? error.cause : error
  return !parseGscdumpError(cause).retry
}

const refusedKey = ref<string>()
watch([dateQuery.key, dateQuery.status, dateQuery.error], ([key, status, error]) => {
  if (status === 'success' || refusedKey.value !== key)
    refusedKey.value = undefined
  if (status === 'error' && isReportRefusal(error))
    refusedKey.value = key
}, { immediate: true })
const reportRefused = computed(() => refusedKey.value === dateQuery.key.value)
const pageQuery = readReport('page', () => !reportRefused.value && !page.value)
const countryQuery = readReport('country', () => !reportRefused.value)
const deviceQuery = readReport('device', () => !reportRefused.value && supportsDevice.value)
const totals = computed(() => totalsQuery.data.value?.rows[0])
const previousTotals = computed(() => previousRange.value && totalsQuery.data.value?.responseAggregationType === previousTotalsQuery.data.value?.responseAggregationType
  ? previousTotalsQuery.data.value?.rows[0]
  : undefined,
)
const compareLabel = computed(() => COMPARE_OPTIONS.find(option => option.value === compareMode.value && option.value !== 'none')?.label)
const comparison = computed(() => previousTotals.value && range.value ? deltaComparisonCaption(compareMode.value, range.value.days) : undefined)
const metrics = computed(() => chartMetrics.value.map(option => ({
  key: option.key,
  label: option.label,
  keyColor: gscMetricColors[option.key].color,
  value: totals.value ? fmtGscMetric(totals.value[option.key], option.key) : null,
  loading: totalsQuery.status.value === 'idle' || totalsQuery.status.value === 'pending',
  delta: gscMetricDelta(option.key, totals.value, previousTotals.value),
})))

function reportRows(data?: GenerativeAiReportDataV1 | null): ReportRow[] {
  return data?.rows.flatMap(({ keys: [key], clicks, impressions, ctr }) =>
    key ? [{ key, clicks, impressions, ctr }] : []) ?? []
}

const dailyRows = useReportRows(dateQuery)
const previousDailyRows = useReportRows(previousDateQuery)
const chartRows = computed(() => trendRows(dailyRows.value))
function trendRows(rows?: ReportRow[]) {
  return rows?.map(row => ({ ...row, date: row.key, position: null })) ?? []
}
const previousChartRows = computed(() => previousRange.value && dateQuery.status.value === 'success'
  && dateQuery.data.value?.responseAggregationType === previousDateQuery.data.value?.responseAggregationType
  ? trendRows(previousDailyRows.value)
  : [],
)
const plotComparison = computed(() => chartRows.value.length >= 2 && previousChartRows.value.length ? previousChartRows.value : null)
const comparisonAlignment = computed(() => range.value
  ? resolveFleetTrendCompareAlignment(compareMode.value, range.value, previousRange.value)
  : undefined,
)
const comparisonError = computed(() => previousRange.value && (previousDateQuery.error.value ?? previousTotalsQuery.error.value))
const comparisonUnavailable = computed(() => compareMode.value !== 'none' && (!previousRange.value
  || (dateQuery.status.value === 'success' && previousDateQuery.status.value === 'success' && !previousChartRows.value.length)))

function refreshComparison() {
  return Promise.all([previousDateQuery.refresh(), previousTotalsQuery.refresh()])
}
const chartFailure = computed(() => dateQuery.error.value ? { _tag: 'read-failed' as const, error: dateQuery.error.value } : null)
const breakdownMetric = computed(() => {
  const first = chartMetrics.value[0]
  return first && (first.key !== 'clicks' || totals.value?.clicks || !totals.value?.impressions)
    ? first
    : metricOptions.find(option => option.key === 'impressions')!
})

function useReportRows(query: ReturnType<typeof readReport>) {
  const lastReport = shallowRef<{ key: string, rows: ReportRow[] }>()
  watch([query.key, query.data, query.status, query.error], ([key, data, status, error]) => {
    if (status === 'success' && data)
      lastReport.value = { key, rows: reportRows(data) }
    else if (key !== lastReport.value?.key || (status === 'error' && isReportRefusal(error)))
      lastReport.value = undefined
  }, { immediate: true, flush: 'post' })
  return computed(() => lastReport.value?.key === query.key.value ? lastReport.value.rows : undefined)
}
const breakdownRows = {
  page: useReportRows(pageQuery),
  country: useReportRows(countryQuery),
  device: useReportRows(deviceQuery),
}

function breakdown(dimension: Exclude<Dimension, 'date'>, title: string, query: ReturnType<typeof readReport>) {
  const rows = breakdownRows[dimension].value
  const metric = breakdownMetric.value.key
  const state = listViewState({
    data: rows?.toSorted((a, b) => b[metric] - a[metric]).slice(0, SUMMARY_ROWS),
    pending: query.status.value === 'idle' || query.status.value === 'pending',
    error: query.status.value === 'error' ? query.error.value : null,
  })
  return { dimension, title, query, rows, state }
}

const sections = computed(() => reportRefused.value
  ? []
  : [
      ...(!page.value ? [{ tier: 'secondary' as const, panels: [breakdown('page', 'Pages', pageQuery)] }] : []),
      {
        tier: 'tertiary' as const,
        panels: [breakdown('country', 'Countries', countryQuery), ...(supportsDevice.value ? [breakdown('device', 'Devices', deviceQuery)] : [])],
      },
    ])

function groupLabel(dimension: Dimension, key: string) {
  if (dimension === 'date')
    return formatReportingDay(key)
  if (dimension === 'country')
    return countryData[key.toLowerCase()]?.name ?? key
  if (dimension === 'device')
    return key.charAt(0).toUpperCase() + key.slice(1).toLowerCase()
  if (!isSitePage(key))
    return key
  const parsed = new URL(key)
  return parsed.pathname + parsed.search
}

function tableColumns(dimension: Dimension): UiTableColumn<ReportRow>[] {
  return [
    { accessorKey: 'key', header: labels[dimension], rowHeader: true, cell: ({ row }) => groupLabel(dimension, row.original.key) },
    { accessorKey: 'clicks', header: 'Clicks', numeric: true, cell: ({ row }) => formatGroupedNumber(row.original.clicks) },
    { accessorKey: 'impressions', header: 'Impressions', numeric: true, cell: ({ row }) => formatGroupedNumber(row.original.impressions) },
    {
      accessorKey: 'ctr',
      header: 'CTR',
      numeric: true,
      cell: ({ row }) => row.original.impressions > 0
        ? h(UiCtrMetric, {
            value: row.original.ctr,
            impressions: row.original.impressions,
            source: 'gsc',
            size: 'sm',
          })
        : h('span', { class: 'text-muted' }, '—'),
    },
  ]
}
const canResetZoom = computed(() => zoom.value?.to === period.value)
const chartDates = computed(() => calendarChartRows(chartRows.value, range.value ?? undefined).map(row => row.date))
const { wrapRef: chartWrap, onPointerDown, dragRange, selectionLeft, selectionWidth, cancel: cancelBrush } = useChartBrush({
  dates: chartDates,
  onCommit: ({ startDate, endDate }) => {
    if (startDate === range.value?.start && endDate === range.value?.end)
      return
    const to = `custom:${startDate}:${endDate}` as const
    zoom.value = { from: canResetZoom.value ? zoom.value!.from : period.value, to }
    period.value = to
  },
})

watch(chartDates, cancelBrush)

function resetZoom() {
  if (zoom.value)
    period.value = zoom.value.from
  zoom.value = undefined
}

function startBrush(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest('svg'))
    onPointerDown(event)
}
</script>

<template>
  <section
    ref="reportRegion"
    data-testid="generative-ai-site-report"
    class="min-w-0 space-y-4"
    :aria-label="page ? `Generative AI report for ${groupLabel('page', page)}` : 'Generative AI report'"
    tabindex="-1"
  >
    <UiDataToolbar label="Generative AI report filters" :compare-label="plotComparison ? compareLabel : undefined" :overflow="!!plotComparison">
      <template #scope>
        <ProDateRangePicker
          v-model:period="datePickerPeriod"
          v-model:compare-mode="compareMode"
          :stable-data="true"
          :date-range="range ?? undefined"
          :date-bounds="{ start: GENERATIVE_AI_FIRST_DATE, end: latestDate }"
          :show-stable="false"
        />
        <SearchTypePicker
          v-model:search-type="searchType"
          :allowed-types="GENERATIVE_AI_SEARCH_TYPES"
          :switching="mounted && dateQuery.status.value === 'pending'"
        />
        <UiFilterMenu
          ref="filterMenu"
          :searchable="false"
          :dimensions="filterDimensions"
          :dimension-values="filterLabels"
          :active-count="dimensionFilters.length"
          :hide-badge="dimensionFilters.length > 0"
          :show-saved="false"
          @clear="clearFilters()"
        >
          <template #picker="{ dimension: key }">
            <UiFacetPicker
              v-if="key === 'country' || key === 'device'"
              :model-value="filters[key]"
              :options="filterOptions[key]"
              :noun="key === 'country' ? 'countries' : 'devices'"
              :label="key === 'country' ? 'Countries' : 'Devices'"
              multiple
              @update:model-value="setFilter(key, $event)"
            />
          </template>
        </UiFilterMenu>
      </template>
      <template v-if="activeFilters.length" #chips>
        <UiActiveFilters
          :items="activeFilters"
          :wrap="false"
          @edit="filterMenu?.openDimension($event.key)"
          @remove="removeFilter"
          @clear="clearFilters(true)"
        />
      </template>
      <template #metrics>
        <UiMetricToggle v-model="columns" :options="metricOptions" :colors="gscMetricColors" chip />
      </template>
    </UiDataToolbar>

    <UiEmptyState v-if="invalidPage" compact icon="file" title="Choose a Page on this Site">
      <UiButton :to="pageRoute()" purpose="secondary">
        Clear Page filter
      </UiButton>
    </UiEmptyState>
    <UiEmptyState v-else-if="invalidCountryFilter" compact icon="globe" title="Choose fewer countries">
      <UiButton purpose="secondary" @click="setFilter('country', [])">
        Clear country filter
      </UiButton>
    </UiEmptyState>
    <UiEmptyState
      v-else-if="!range"
      compact
      icon="calendar"
      title="Select a date range with published data"
      :description="`The available range starts on ${firstDate}.`"
    />
    <UiChartSkeleton v-else-if="!gscdumpSiteId" variant="line" :height="220" />
    <template v-else>
      <UiButton v-if="pageDetail" :to="pageDetail" purpose="link" size="sm" class="min-h-11 sm:min-h-0">
        View Page report
      </UiButton>

      <ProPageZone tier="primary" first>
        <UiWidgetState
          :status="totalsQuery.status.value"
          :error="totalsQuery.error.value"
          @retry="totalsQuery.refresh()"
        >
          <template #loading>
            <UiMetricsRow :items="metrics" />
          </template>
          <UiMetricsRow :items="metrics" :comparison="comparison ?? undefined" />
        </UiWidgetState>
        <div ref="chartWrap" class="relative select-none touch-pan-y touch-pinch-zoom" @pointerdown="startBrush">
          <ProGraphGsc
            :value="chartRows"
            :date-range="range"
            :columns="columns"
            :prev-value="plotComparison"
            :compare-mode="comparisonAlignment?.compareMode"
            :compare-offset-days="comparisonAlignment?.compareOffsetDays"
            :loading="dateQuery.status.value === 'idle' || dateQuery.status.value === 'pending'"
            :failure="chartFailure"
            reporting-days="gsc-finalized"
            @retry="dateQuery.refresh()"
          />
          <UiChartBrushOverlay :drag-range="dragRange" :selection-left="selectionLeft" :selection-width="selectionWidth" />
        </div>
        <UiButton v-if="canResetZoom" label="Reset zoom" icon="rotate-ccw" purpose="quiet" size="sm" @click="resetZoom" />
        <UiWidgetState
          v-if="comparisonError"
          status="error"
          :error="comparisonError"
          @retry="refreshComparison"
        />
        <UiAlert
          v-else-if="comparisonUnavailable"
          status="info"
          title="Comparison unavailable"
          :description="previousRange ? 'Google returned no comparable data for the comparison period.' : `Choose both periods from ${firstDate} onward.`"
        />
        <UiDisclosure v-if="dailyRows?.length" v-model:open="expanded.date" label="Daily data">
          <UiTable
            v-if="expanded.date"
            :data="dailyRows"
            :columns="tableColumns('date')"
            label="Generative AI performance by date"
            :export-filename="`generative-ai-${searchType}-date`"
            row-id="key"
            enable-sorting
          />
        </UiDisclosure>
      </ProPageZone>

      <ProPageZone v-for="section in sections" :key="section.tier" :tier="section.tier" class="@container">
        <div class="grid grid-cols-1 items-start gap-4" :class="section.panels.length > 1 && '@2xl:grid-cols-2'">
          <div v-for="panel in section.panels" :key="panel.dimension" class="min-w-0" :data-testid="`generative-ai-${panel.dimension}`">
            <UiSectionHeader :title="panel.title">
              <template #actions>
                <span class="text-sm text-muted">{{ breakdownMetric.label }}</span>
              </template>
            </UiSectionHeader>
            <UiDataList
              :state="panel.state"
              :loading-count="panel.dimension === 'device' ? 3 : SUMMARY_ROWS"
              :bar-value="row => row[breakdownMetric.key]"
              :item-to="row => panel.dimension === 'page' && isSitePage(row.key) ? pageRoute(row.key) : undefined"
              @retry="panel.query.refresh()"
            >
              <template #default="{ item }">
                <span class="min-w-0 flex-1 truncate text-sm" :title="panel.dimension === 'page' ? item.key : undefined">{{ groupLabel(panel.dimension, item.key) }}</span>
                <span class="shrink-0 text-sm font-medium tabular-nums">{{ fmtGscMetric(item[breakdownMetric.key], breakdownMetric.key) }}</span>
              </template>
            </UiDataList>
            <UiDisclosure v-if="panel.rows?.length" v-model:open="expanded[panel.dimension]" :label="`All ${panel.title.toLowerCase()}`">
              <UiTable
                v-if="expanded[panel.dimension]"
                :data="panel.rows"
                :columns="tableColumns(panel.dimension)"
                :label="`Generative AI performance by ${panel.dimension}`"
                :export-filename="`generative-ai-${searchType}-${panel.dimension}`"
                row-id="key"
                enable-sorting
              >
                <template v-if="panel.dimension === 'page'" #key-cell="{ row }">
                  <NuxtLink v-if="isSitePage(row.original.key)" :to="pageRoute(row.original.key)" class="break-all text-link hover:underline">
                    {{ groupLabel('page', row.original.key) }}
                  </NuxtLink>
                  <template v-else>
                    {{ row.original.key }}
                  </template>
                </template>
              </UiTable>
              <p v-if="panel.rows.length === ROW_LIMIT" class="mt-2 text-sm text-muted">
                Showing the first {{ ROW_LIMIT }} rows Google returned.
              </p>
            </UiDisclosure>
          </div>
        </div>
      </ProPageZone>
    </template>
  </section>
</template>
