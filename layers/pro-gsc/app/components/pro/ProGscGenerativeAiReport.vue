<script setup lang="ts">
import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1, GenerativeAiReportQueryV1 } from '@gscdump/contracts/v1'
import type { Period } from '@gscdump/sdk/period'
import type { UiTableColumn } from '@nuxtseo/design-system/app/shared/table'
import { GENERATIVE_AI_FIRST_DATE, GENERATIVE_AI_SEARCH_TYPES } from '@gscdump/contracts/search-types'
import { generativeAiReportQueryV1Schema } from '@gscdump/contracts/v1'
import { getGscUnstableCutoffDate, periodToDateRange } from '@gscdump/sdk/period'
import { GSC_COLUMN_OPTIONS } from '@gscdump/sdk/period-presets'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { fmtGscMetric, formatGroupedNumber, formatReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { countryData } from '@nuxtseo/design-system/app/utils/countries'
import { useMounted } from '@vueuse/core'
import { withQuery } from 'ufo'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { GSC_COLUMN_TOOLTIPS } from '../../../shared/gsc-filter-model'
import { useGscdumpQuery } from '../../composables/useProGscdump/_internal'
import { queryStringValue } from '../../composables/useProUrlSyncedFilter'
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

const { siteId, siteUrl, gscdumpSiteId } = defineProps<{
  siteId: string
  siteUrl?: string | null
  gscdumpSiteId?: string
}>()
const period = defineModel<Period>('period', { required: true })
const selectedSearchType = defineModel<GscSearchType>('searchType', { required: true })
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
const siteHost = computed(() => {
  if (!siteUrl)
    return undefined
  return URL.parse(/^https?:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`)?.hostname
})

function isSitePage(value: string) {
  const url = URL.parse(value)
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:')
    && !url.username && !url.password && !value.includes('#') && url.hostname === siteHost.value
}

const requestedPage = computed(() => queryStringValue(route.query.aiPage))
const page = computed(() => requestedPage.value && isSitePage(requestedPage.value) ? requestedPage.value : undefined)
const hasPageSelection = computed(() => route.query.aiPage !== undefined)
const invalidPage = computed(() => !!siteHost.value && hasPageSelection.value && !page.value)
const pageRoute = (url?: string) => ({ query: { ...route.query, aiPage: url }, hash: route.hash })
const pageDetail = computed(() => page.value
  ? withQuery(`/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console/pages/${encodeURIComponent(page.value)}`, {
      period: period.value,
      searchType: searchType.value,
    })
  : undefined)
watch(page, () => reportRegion.value?.focus(), { flush: 'post' })

const selection = computed(() => ({ period: period.value, searchType: searchType.value, page: page.value }))
const range = computed(() => {
  const requested = periodToDateRange(selection.value.period, true)
  const stableEnd = getGscUnstableCutoffDate()
  const start = requested.start < GENERATIVE_AI_FIRST_DATE ? GENERATIVE_AI_FIRST_DATE : requested.start
  const end = requested.end > stableEnd ? stableEnd : requested.end
  if (start > end)
    return null
  return start === requested.start && end === requested.end
    ? requested
    : periodToDateRange(`custom:${start}:${end}`, true)
})
const datePickerPeriod = computed<Period>({
  get: (): Period => {
    if (!range.value)
      return period.value
    const requested = periodToDateRange(period.value, true)
    return requested.start === range.value.start && requested.end === range.value.end
      ? period.value
      : `custom:${range.value.start}:${range.value.end}`
  },
  set: (value) => { period.value = value },
})
const firstDate = formatReportingDay(GENERATIVE_AI_FIRST_DATE, { dateStyle: 'long' })

function readReport(dimension?: Dimension, enabled: () => boolean = () => true) {
  const query = computed(() => {
    if (!range.value || (hasPageSelection.value && !selection.value.page) || !enabled())
      return null
    const request = generativeAiReportQueryV1Schema.safeParse({
      startDate: range.value.start,
      endDate: range.value.end,
      searchType: selection.value.searchType,
      page: selection.value.page,
      dimension,
      limit: dimension ? ROW_LIMIT : 1,
    })
    return request.success ? request.data : null
  })
  const key = computed(() => JSON.stringify(['gsc-ai-site', gscdumpSiteId, dimension, query.value]))
  return useGscdumpQuery<GenerativeAiReportDataV1>(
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
}

const totalsQuery = readReport()
const dateQuery = readReport('date')
const pageQuery = readReport('page', () => !page.value)
const countryQuery = readReport('country')
const deviceQuery = readReport('device', () => supportsDevice.value)
const totals = computed(() => totalsQuery.data.value?.rows[0])
const metrics = computed(() => chartMetrics.value.map(option => ({
  key: option.key,
  label: option.label,
  keyColor: gscMetricColors[option.key].color,
  value: totals.value ? fmtGscMetric(totals.value[option.key], option.key) : null,
  loading: totalsQuery.status.value === 'idle' || totalsQuery.status.value === 'pending',
})))

function reportRows(data?: GenerativeAiReportDataV1 | null): ReportRow[] {
  return data?.rows.flatMap(({ keys: [key], clicks, impressions, ctr }) =>
    key ? [{ key, clicks, impressions, ctr }] : []) ?? []
}

const dailyRows = computed(() => reportRows(dateQuery.data.value))
const chartRows = computed(() => dailyRows.value.map(row => ({ ...row, date: row.key, position: null })))
const chartFailure = computed(() => dateQuery.error.value ? { _tag: 'read-failed' as const, error: dateQuery.error.value } : null)
const breakdownMetric = computed(() => {
  const first = chartMetrics.value[0]
  return first && (first.key !== 'clicks' || totals.value?.clicks || !totals.value?.impressions)
    ? first
    : metricOptions.find(option => option.key === 'impressions')!
})

function breakdown(dimension: Exclude<Dimension, 'date'>, title: string, query: ReturnType<typeof readReport>) {
  const rows = reportRows(query.data.value)
  const metric = breakdownMetric.value.key
  const topRows = rows.toSorted((a, b) => b[metric] - a[metric]).slice(0, SUMMARY_ROWS)
  return { dimension, title, query, rows, topRows }
}

const sections = computed(() => [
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
    { accessorKey: 'ctr', header: 'CTR', numeric: true, cell: ({ row }) => fmtGscMetric(row.original.ctr, 'ctr') },
  ]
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
    <UiDataToolbar label="Generative AI report filters">
      <template #scope>
        <ProDateRangePicker
          v-model:period="datePickerPeriod"
          compare-mode="none"
          :stable-data="true"
          :date-range="range ?? undefined"
          :show-compare="false"
          :show-stable="false"
        />
        <SearchTypePicker
          v-model:search-type="searchType"
          :allowed-types="GENERATIVE_AI_SEARCH_TYPES"
          :switching="mounted && dateQuery.status.value === 'pending'"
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
    <UiEmptyState
      v-else-if="!range"
      compact
      icon="calendar"
      title="Select a date range with published data"
      :description="`The available range starts on ${firstDate}.`"
    />
    <UiChartSkeleton v-else-if="!gscdumpSiteId" variant="line" :height="220" />
    <template v-else>
      <div v-if="page" class="flex flex-wrap items-center gap-2">
        <UiActiveFilters
          :items="[{ key: 'page', label: 'Page', value: groupLabel('page', page), editable: false }]"
          @remove="navigateTo(pageRoute())"
          @clear="navigateTo(pageRoute())"
        />
        <UiButton v-if="pageDetail" :to="pageDetail" purpose="link" size="sm" class="min-h-11 sm:min-h-0">
          View Page report
        </UiButton>
      </div>

      <ProPageZone tier="primary" first>
        <UiWidgetState
          :status="totalsQuery.status.value"
          :error="totalsQuery.error.value"
          @retry="totalsQuery.refresh()"
        >
          <template #loading>
            <UiMetricsRow :items="metrics" />
          </template>
          <UiMetricsRow :items="metrics" />
        </UiWidgetState>
        <ProGraphGsc
          :value="chartRows"
          :date-range="range"
          :columns="columns"
          :prev-value="null"
          :loading="dateQuery.status.value === 'idle' || dateQuery.status.value === 'pending'"
          :failure="chartFailure"
          reporting-days="gsc-finalized"
          @retry="dateQuery.refresh()"
        />
        <UiDisclosure v-if="dailyRows.length" v-model:open="expanded.date" label="Daily data">
          <UiTable
            v-if="expanded.date"
            :data="dailyRows"
            :columns="tableColumns('date')"
            label="Generative AI performance by date"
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
              :items="panel.topRows"
              :loading="panel.query.status.value === 'idle' || panel.query.status.value === 'pending'"
              :error="panel.query.error.value"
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
            <UiDisclosure v-if="panel.rows.length" v-model:open="expanded[panel.dimension]" :label="`All ${panel.title.toLowerCase()}`">
              <UiTable
                v-if="expanded[panel.dimension]"
                :data="panel.rows"
                :columns="tableColumns(panel.dimension)"
                :label="`Generative AI performance by ${panel.dimension}`"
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
