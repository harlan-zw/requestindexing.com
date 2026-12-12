<script setup lang="ts">
import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1 } from '@gscdump/contracts/v1'
import type { Period } from '@gscdump/sdk/period'
import type { SearchConsoleTrendDay } from '@nuxtseo/pro-search/shared/search-console-trend'
import { GENERATIVE_AI_FIRST_DATE, GENERATIVE_AI_SEARCH_TYPES } from '@gscdump/contracts/search-types'
import { generativeAiReportQueryV1Schema } from '@gscdump/contracts/v1'
import { getGscUnstableCutoffDate, periodToDateRange } from '@gscdump/sdk/period'
import { fmtGscMetric, formatReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { withQuery } from 'ufo'
import { computed } from 'vue'
import { useGscdumpQuery } from '#layers/pro-gsc/app/composables/useProGscdump/_internal'
import ProCardGsc from './ProCardGsc.vue'
import ProGscReadError from './ProGscReadError.vue'

const { siteId, gscdumpSiteId, pageUrl, period, stableData, searchType } = defineProps<{
  siteId: string
  gscdumpSiteId: string
  pageUrl: string
  period: Period
  stableData: boolean
  searchType: GscSearchType
}>()

const columns = ['impressions', 'clicks', 'ctr']
const aiSearchType = computed(() => GENERATIVE_AI_SEARCH_TYPES.find(type => type === searchType))
const firstReportingDate = formatReportingDay(GENERATIVE_AI_FIRST_DATE, { month: 'short', day: 'numeric', year: 'numeric' })
const selection = computed(() => {
  if (!aiSearchType.value)
    return null

  const { start, end } = periodToDateRange(period, stableData)
  const stableEnd = getGscUnstableCutoffDate()
  const beforeReporting = end < GENERATIVE_AI_FIRST_DATE
  const afterReporting = start > stableEnd
  const overlapsFirstDay = !beforeReporting && start < GENERATIVE_AI_FIRST_DATE
  const parsed = generativeAiReportQueryV1Schema.safeParse({
    startDate: overlapsFirstDay ? GENERATIVE_AI_FIRST_DATE : start,
    endDate: !afterReporting && end > stableEnd ? stableEnd : end,
    searchType: aiSearchType.value,
    page: pageUrl,
    dimension: 'date',
    // One row per day fits the provider's 16-month reporting window.
    limit: 500,
  })
  return parsed.success ? { query: parsed.data, beforeReporting, afterReporting } : null
})
const key = computed(() => JSON.stringify(['gsc-ai-page', gscdumpSiteId, selection.value?.query]))
const { data, status, error, refresh } = useGscdumpQuery<GenerativeAiReportDataV1>(
  key,
  () => selection.value && !selection.value.beforeReporting && !selection.value.afterReporting ? gscdumpSiteId : undefined,
  async (id, client, signal) => {
    const query = selection.value?.query
    if (!query)
      throw new Error('A page report requires a valid Search Console URL, search type, and date range.')
    return client.getSiteGenerativeAiReport({ params: { siteId: id }, query }, { signal })
  },
  [],
  { watch: false },
)
const dates = computed<SearchConsoleTrendDay[]>(() => data.value?.rows.flatMap(({ keys: [date], clicks, impressions, ctr }) =>
  date ? [{ date, clicks, impressions, ctr, position: null }] : []) ?? [])
const metrics = computed(() => {
  if (!dates.value.length)
    return null
  let clicks = 0
  let impressions = 0
  for (const day of dates.value) {
    clicks += day.clicks
    impressions += day.impressions
  }
  return { clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: null }
})
const reportedDateRange = computed(() => data.value
  ? { start: data.value.startDate, end: data.value.endDate }
  : undefined)
const reportingPeriod = computed(() => {
  if (!data.value)
    return null
  const format = { month: 'short', day: 'numeric', year: 'numeric' } as const
  const [firstDate] = dates.value
  if (dates.value.length === 1 && firstDate)
    return formatReportingDay(firstDate.date, format)
  const { startDate, endDate } = data.value
  return `${formatReportingDay(startDate, startDate.slice(0, 4) !== endDate.slice(0, 4) ? format : undefined)} to ${formatReportingDay(endDate, format)}`
})
const indexingHref = computed(() => withQuery(`/pro/dashboard/sites/${siteId}/indexing/urls`, { search: pageUrl }))
</script>

<template>
  <UiCard v-if="selection" title="Generative AI performance" title-tag="h2" data-testid="generative-ai-evidence">
    <template #actions>
      <UiButton :to="indexingHref" purpose="link" trailing-icon="next" size="sm" class="min-h-11 sm:min-h-0">
        Check indexing status
      </UiButton>
    </template>
    <p v-if="selection.beforeReporting" class="text-sm text-muted">
      Google provides generative AI data from {{ firstReportingDate }}.
    </p>
    <p v-else-if="selection.afterReporting" class="text-sm text-muted">
      Choose an earlier date range to see finalized data.
    </p>
    <div v-else-if="status === 'pending' || status === 'idle'" role="status" aria-busy="true" aria-label="Loading generative AI performance">
      <UiChartSkeleton variant="line" :height="220" />
    </div>
    <template v-else-if="error">
      <ProGscReadError :error="error" />
      <UiButton purpose="secondary" size="sm" class="mt-3 min-h-11 sm:min-h-0" @click="refresh()">
        Try again
      </UiButton>
    </template>
    <template v-else-if="metrics">
      <div class="grid grid-cols-3 gap-2">
        <UiStat title="Impressions" :value="metrics.impressions" size="sm" />
        <UiStat title="Clicks" :value="metrics.clicks" size="sm" />
        <UiStat title="CTR" tooltip="Click-through rate" :value="fmtGscMetric(metrics.ctr, 'ctr')" size="sm" />
      </div>
      <p class="mt-2 text-xs text-muted">
        {{ reportingPeriod }}
      </p>
      <ProCardGsc
        v-if="dates.length > 1"
        :key="key"
        class="mt-4"
        :dates="dates"
        :reported-date-range="reportedDateRange"
        :period="metrics"
        :prev-dates="null"
        :prev-period="null"
        :columns="columns"
        :show-buttons="false"
        disable-zoom
      />
    </template>
    <UiEmptyState
      v-else
      compact
      icon="chart-line"
      title="No generative AI data for this page"
      :description="reportingPeriod || undefined"
    />
  </UiCard>
</template>
