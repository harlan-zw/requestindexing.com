<script setup lang="ts">
import type { CompareMode } from '@gscdump/sdk/period'
import type { MetricsRowItem } from '@nuxtseo/design-system/app/components/data/UiMetricsRow.vue'
import type { MetricDelta } from '@nuxtseo/design-system/app/utils/metric-delta'
import type {
  FleetGscDailyRow,
  FleetGscMetricKey,
  FleetGscTotals,
} from '../../../shared/fleet-search-console'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber, useHumanFriendlyNumber } from '@nuxtseo/design-system/app/composables/formatting'
import SearchConsoleTrend from '@nuxtseo/pro-search/components/SearchConsoleTrend.vue'
import { resolveFleetTrendCompareAlignment, sortFleetDailyRowsAscending } from '../../../shared/fleet-search-console'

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
  totals: FleetGscTotals | null
  previousTotals?: FleetGscTotals | null
  deltas: Record<FleetGscMetricKey, MetricDelta>
  dates: readonly FleetGscDailyRow[]
  prevDates?: readonly FleetGscDailyRow[] | null
  range: { start: string, end: string }
  compareWindow?: { start: string, end: string } | null
  compareMode?: CompareMode
  columns?: FleetGscMetricKey[]
  loading?: boolean
  refreshing?: boolean
  allFailed?: boolean
}>()

const emit = defineEmits<{
  retryAll: []
}>()

interface MetricMeta {
  key: FleetGscMetricKey
  label: string
  hint: string
}

const METRICS: readonly MetricMeta[] = [
  { key: 'clicks', label: 'Clicks', hint: 'Total clicks from Google Search across your Sites.' },
  { key: 'impressions', label: 'Impressions', hint: 'Total Google Search impressions across your Sites.' },
  { key: 'ctr', label: 'CTR', hint: 'Total clicks divided by total impressions across your Sites.' },
  { key: 'position', label: 'Avg position', hint: 'Impression-weighted average ranking position across your Sites. Lower is better.' },
]

const NONE_DELTA: MetricDelta = { _tag: 'none' }

function formatCompact(metric: FleetGscMetricKey, value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value))
    return null
  if (metric === 'ctr')
    return `${(value * 100).toFixed(1)}%`
  if (metric === 'position')
    return value.toFixed(1)
  return useHumanFriendlyNumber(value)
}

function formatExact(metric: FleetGscMetricKey, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value))
    return '-'
  if (metric === 'ctr')
    return `${(value * 100).toFixed(2)}%`
  if (metric === 'position')
    return value.toFixed(1)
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
  const metricKey = key as FleetGscMetricKey
  return {
    current: formatExact(metricKey, totals?.[metricKey]),
    previous: compareMode !== 'none' && previousTotals ? formatExact(metricKey, previousTotals[metricKey]) : null,
    hint: METRICS.find(m => m.key === metricKey)?.hint ?? '',
  }
}

const ascendingDates = computed(() => sortFleetDailyRowsAscending(dates))
const ascendingPrevDates = computed(() =>
  prevDates ? sortFleetDailyRowsAscending(prevDates) : null,
)
const trendCompareAlignment = computed(() =>
  resolveFleetTrendCompareAlignment(compareMode, range, compareWindow),
)

const isChartLoading = computed(() => loading && ascendingDates.value.length === 0)
const isChartRefreshing = computed(() => refreshing || (loading && ascendingDates.value.length > 0))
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
          title="Could not load Search Console trend"
          description="Request Indexing could not load Search Console data for your Sites. Retry loading to try again."
        >
          <template #action>
            <UiButton size="xs" purpose="secondary" @click="emit('retryAll')">
              Retry loading
            </UiButton>
          </template>
        </UiAlert>

        <ClientOnly v-else>
          <SearchConsoleTrend
            :value="ascendingDates"
            :prev-value="ascendingPrevDates"
            :date-range="range"
            :compare-mode="trendCompareAlignment.compareMode"
            :compare-offset-days="trendCompareAlignment.compareOffsetDays"
            :columns="columns"
            :loading="isChartLoading"
            :refreshing="isChartRefreshing"
            :height="220"
            reporting-days="gsc-provisional"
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
