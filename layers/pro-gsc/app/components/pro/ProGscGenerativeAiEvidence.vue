<script setup lang="ts">
import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1 } from '@gscdump/contracts/v1'
import type { Period } from '@gscdump/sdk/period'
import { GENERATIVE_AI_FIRST_DATE, GENERATIVE_AI_SEARCH_TYPES } from '@gscdump/contracts/search-types'
import { generativeAiReportQueryV1Schema } from '@gscdump/contracts/v1'
import { periodToDateRange } from '@gscdump/sdk/period'
import { fmtGscMetric, formatReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { withQuery } from 'ufo'
import { computed } from 'vue'
import { useGscdumpQuery } from '#layers/pro-gsc/app/composables/useProGscdump/_internal'
import ProGscReadError from './ProGscReadError.vue'

const { siteId, gscdumpSiteId, pageUrl, period, stableData, searchType } = defineProps<{
  siteId: string
  gscdumpSiteId: string
  pageUrl: string
  period: Period
  stableData: boolean
  searchType: GscSearchType
}>()

const aiSearchType = computed(() => GENERATIVE_AI_SEARCH_TYPES.find(type => type === searchType))
const range = computed(() => periodToDateRange(period, stableData))
const beforeReporting = computed(() => range.value.end < GENERATIVE_AI_FIRST_DATE)
const firstReportingDate = formatReportingDay(GENERATIVE_AI_FIRST_DATE, { month: 'short', day: 'numeric', year: 'numeric' })
const selection = computed(() => {
  if (!aiSearchType.value)
    return null

  const overlapsFirstDay = !beforeReporting.value && range.value.start < GENERATIVE_AI_FIRST_DATE
  const parsed = generativeAiReportQueryV1Schema.safeParse({
    startDate: overlapsFirstDay ? GENERATIVE_AI_FIRST_DATE : range.value.start,
    endDate: range.value.end,
    searchType: aiSearchType.value,
    page: pageUrl,
  })
  return parsed.success ? parsed.data : null
})
const key = computed(() => JSON.stringify(['gsc-ai-page', gscdumpSiteId, selection.value]))
const { data, status, error, refresh } = useGscdumpQuery<GenerativeAiReportDataV1>(
  key,
  () => selection.value && !beforeReporting.value ? gscdumpSiteId : undefined,
  async (id, client, signal) => {
    const query = selection.value
    if (!query)
      throw new Error('A page report requires a valid Search Console URL, search type, and date range.')
    return client.getSiteGenerativeAiReport({ params: { siteId: id }, query }, { signal })
  },
  [],
  { watch: false },
)
const metrics = computed(() => data.value?.rows[0])
const reportingPeriod = computed(() => {
  if (!data.value)
    return null
  const format = { month: 'short', day: 'numeric', year: 'numeric' } as const
  const { startDate, endDate } = data.value
  return `${formatReportingDay(startDate, startDate.slice(0, 4) !== endDate.slice(0, 4) ? format : undefined)} to ${formatReportingDay(endDate, format)}`
})
const indexingHref = computed(() => withQuery(`/pro/dashboard/sites/${siteId}/indexing/urls`, { search: pageUrl }))
</script>

<template>
  <UiCard v-if="selection" title="Generative AI performance" title-tag="h2" data-testid="generative-ai-evidence">
    <template #actions>
      <UiButton :to="indexingHref" purpose="link" trailing-icon="next" size="sm">
        Check indexing status
      </UiButton>
    </template>
    <p v-if="beforeReporting" class="text-sm text-muted">
      Google provides generative AI data from {{ firstReportingDate }}.
    </p>
    <div v-else-if="status === 'pending' || status === 'idle'" aria-busy="true">
      <UiSkeleton type="block" class="h-16 rounded-lg" aria-label="Loading generative AI performance" />
    </div>
    <template v-else-if="error">
      <ProGscReadError :error="error" />
      <UiButton purpose="secondary" size="sm" class="mt-3" @click="refresh()">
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
    </template>
    <p v-else class="text-sm text-muted">
      Google returned no generative AI data for this page from {{ reportingPeriod }}.
    </p>
  </UiCard>
</template>
