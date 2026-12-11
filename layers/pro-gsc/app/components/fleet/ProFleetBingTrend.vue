<script setup lang="ts">
import type { CompareMode } from '@gscdump/sdk/period'
import type { MetricsRowItem } from '@nuxtseo/design-system/app/components/data/UiMetricsRow.vue'
import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import type {
  FleetBingDailyRow,
  FleetBingMetricKey,
  FleetBingTotals,
} from '../../../shared/fleet-bing'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber, useHumanFriendlyNumber } from '@nuxtseo/design-system/app/composables/formatting'
import SearchConsoleTrend from '@nuxtseo/pro-search/components/SearchConsoleTrend.vue'

const {
  totals,
  previousTotals = null,
  deltas,
  dates,
  prevDates = null,
  range,
  compareWindow = null,
  compareMode = 'none',
  columns = ['clicks', 'impressions'],
  loading = false,
  refreshing = false,
  allFailed = false,
} = defineProps<{
  totals: FleetBingTotals | null
  previousTotals?: FleetBingTotals | null
  deltas: Record<FleetBingMetricKey, MetricDelta>
  dates: readonly FleetBingDailyRow[]
  prevDates?: readonly FleetBingDailyRow[] | null
  range: { start: string, end: string }
  compareWindow?: { start: string, end: string } | null
  compareMode?: CompareMode
  columns?: FleetBingMetricKey[]
  loading?: boolean
  refreshing?: boolean
  allFailed?: boolean
}>()

const emit = defineEmits<{
  retryAll: []
}>()

interface MetricMeta {
  key: FleetBingMetricKey
  label: string
  hint: string
}

const METRICS: readonly MetricMeta[] = [
  { key: 'clicks', label: 'Clicks', hint: 'Total clicks from Bing Search across linked Sites.' },
  { key: 'impressions', label: 'Impressions', hint: 'Total Bing Search impressions across linked Sites.' },
  { key: 'ctr', label: 'CTR', hint: 'Total Bing clicks divided by total Bing impressions.' },
]

const NONE_DELTA: MetricDelta = { _tag: 'none' }

function formatCompact(metric: FleetBingMetricKey, value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value))
    return null
  if (metric === 'ctr')
    return `${(value * 100).toFixed(1)}%`
  return useHumanFriendlyNumber(value)
}

function formatExact(metric: FleetBingMetricKey, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value))
    return '-'
  if (metric === 'ctr')
    return `${(value * 100).toFixed(2)}%`
  return formatNumber(value)
}

const metricsRowItems = computed<MetricsRowItem[]>(() =>
  METRICS.map((metric) => {
    const raw = totals?.[metric.key]
    const isPlotted = columns.includes(metric.key)
    return {
      key: metric.key,
      label: metric.label,
      value: formatCompact(metric.key, raw),
      keyColor: isPlotted ? gscMetricColors[metric.key].color : undefined,
      loading,
      delta: compareMode !== 'none' && previousTotals ? deltas[metric.key] : NONE_DELTA,
    }
  }),
)

function metricDetail(key: string) {
  const metricKey = key as FleetBingMetricKey
  return {
    current: formatExact(metricKey, totals?.[metricKey]),
    previous: compareMode !== 'none' && previousTotals ? formatExact(metricKey, previousTotals[metricKey]) : null,
    hint: METRICS.find(m => m.key === metricKey)?.hint ?? '',
  }
}

const trendDays = computed(() =>
  dates.map(row => ({
    date: row.date,
    clicks: row.clicks,
    impressions: row.impressions,
    ctr: row.ctr,
    position: 0,
  })),
)

const prevTrendDays = computed(() =>
  prevDates
    ? prevDates.map(row => ({
        date: row.date,
        clicks: row.clicks,
        impressions: row.impressions,
        ctr: row.ctr,
        position: 0,
      }))
    : null,
)

const compareOffsetDays = computed<number | undefined>(() => {
  if (!compareWindow)
    return undefined
  const curMs = Date.parse(`${range.start}T00:00:00Z`)
  const prevMs = Date.parse(`${compareWindow.start}T00:00:00Z`)
  if (!Number.isFinite(curMs) || !Number.isFinite(prevMs))
    return undefined
  return Math.round((curMs - prevMs) / 86_400_000)
})

const isChartLoading = computed(() => loading && trendDays.value.length === 0)
const isChartRefreshing = computed(() => refreshing || (loading && trendDays.value.length > 0))
</script>

<template>
  <UiCard variant="surface" size="md" class="calm-frame">
    <div class="space-y-5">
      <UiMetricsRow :items="metricsRowItems" size="lg">
        <template #detail="{ item }">
          <div class="w-56 space-y-1.5 p-3 text-sm tabular-nums">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-muted">Current</span>
              <span class="font-mono font-medium text-highlighted">{{ metricDetail(item.key ?? item.label).current }}</span>
            </div>
            <div v-if="metricDetail(item.key ?? item.label).previous" class="flex items-baseline justify-between gap-2">
              <span class="text-muted">Previous</span>
              <span class="font-mono text-default">{{ metricDetail(item.key ?? item.label).previous }}</span>
            </div>
            <p class="border-t border-default pt-1.5 text-sm text-muted">
              {{ metricDetail(item.key ?? item.label).hint }}
            </p>
          </div>
        </template>
      </UiMetricsRow>

      <div class="border-t border-default pt-4">
        <UiAlert
          v-if="allFailed"
          :animated="false"
          status="error"
          title="Could not load Bing trend"
          description="Request Indexing could not load Bing data for your linked Sites. Retry loading to try again."
        >
          <template #action>
            <UiButton size="xs" purpose="secondary" @click="emit('retryAll')">
              Retry loading
            </UiButton>
          </template>
        </UiAlert>

        <ClientOnly v-else>
          <SearchConsoleTrend
            :value="trendDays"
            :prev-value="prevTrendDays"
            :compare-mode="compareMode"
            :compare-offset-days="compareOffsetDays"
            :columns="columns"
            :loading="isChartLoading"
            :refreshing="isChartRefreshing"
            :height="220"
            reporting-days="observed"
            :on-retry="() => emit('retryAll')"
          />
          <template #fallback>
            <UiChartSkeleton :height="220" />
          </template>
        </ClientOnly>
      </div>
    </div>
  </UiCard>
</template>

<style scoped>
.calm-frame {
  box-shadow: var(--elevation-raised);
}
</style>
