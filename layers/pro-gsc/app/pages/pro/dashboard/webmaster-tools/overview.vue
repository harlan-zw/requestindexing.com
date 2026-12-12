<script setup lang="ts">
import type { SegmentedBarItem } from '@nuxtseo/design-system/app/components/data/UiSegmentedBar.vue'
import type { FleetBingMetricKey } from '#layers/pro-gsc/shared/fleet-bing'
import { COMPARE_OPTIONS } from '@gscdump/sdk/period-presets'
import { gscMetricColors, gscTopEntityColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber } from '@nuxtseo/design-system/app/composables/formatting'
import { providePortfolioChartSync } from '@nuxtseo/design-system/app/composables/usePortfolioChartSync'
import { deltaComparisonCaption } from '@nuxtseo/design-system/app/utils/metric-delta'
import { BING_TRAFFIC_METRICS } from '@nuxtseo/pro-search/shared/bing-performance'
import { WEBMASTER_TOOLS } from '@nuxtseo/pro-search/shared/navigation'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import ProFleetBingTable from '#layers/pro-gsc/app/components/fleet/ProFleetBingTable.vue'
import ProFleetBingTabs from '#layers/pro-gsc/app/components/fleet/ProFleetBingTabs.vue'
import ProFleetBingTrend from '#layers/pro-gsc/app/components/fleet/ProFleetBingTrend.vue'
import ProDateRangePicker from '#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue'
import { useFleetBingPerformance } from '#layers/pro-gsc/app/composables/useFleetBingPerformance'
import ProBingIntegrationCard from '#layers/pro-gsc/app/internal/components/bing/ProBingIntegrationCard.vue'
import {
  aggregateFleetBingDailySeries,
  aggregateFleetBingRollup,
  buildFleetBingScopeTooltip,
  buildFleetBingSiteRows,
  sliceBingTrafficWindow,
} from '#layers/pro-gsc/shared/fleet-bing'
import { formatFleetRangeLabel } from '#layers/pro-gsc/shared/fleet-search-console'

definePageMeta({
  layout: 'pro-dashboard',
  title: WEBMASTER_TOOLS.label,
  icon: WEBMASTER_TOOLS.icon,
})
useSeoMeta({ title: WEBMASTER_TOOLS.label })

providePortfolioChartSync()

const { data, status: sitesStatus, error: sitesError, refresh: refreshSites } = await fetchSites()
const rawSites = computed(() => data.value?.sites ?? null)

const {
  bing,
  fleetSites,
  period,
  compareMode,
  stableData,
  range,
  comparison,
  trafficFetchWindows,
  bingStates,
  collectingSites,
  collectingIds,
  payloads,
  retrySite,
  retryFailed,
  refresh,
} = useFleetBingPerformance({ scopedSites: rawSites })

const METRIC_ORDER: readonly FleetBingMetricKey[] = ['clicks', 'impressions', 'ctr']
const BING_COLUMN_TOOLTIPS: Record<FleetBingMetricKey, string> = {
  clicks: 'Total clicks from Bing Search across linked Sites.',
  impressions: 'Total Bing Search impressions across linked Sites.',
  ctr: 'Total Bing clicks divided by total Bing impressions.',
}

const metricToggleOptions = BING_TRAFFIC_METRICS.map(opt => ({
  ...opt,
  tooltip: BING_COLUMN_TOOLTIPS[opt.key],
}))

const chartColumns = useState<FleetBingMetricKey[]>('pro:fleet-bing-columns', () => ['clicks', 'impressions'])
function toggleChartColumn(key: string) {
  const metric = key as FleetBingMetricKey
  if (!METRIC_ORDER.includes(metric))
    return
  const next = [...chartColumns.value]
  const idx = next.indexOf(metric)
  if (idx >= 0) {
    if (next.length > 1)
      next.splice(idx, 1)
  }
  else {
    next.push(metric)
  }
  next.sort((a, b) => METRIC_ORDER.indexOf(a) - METRIC_ORDER.indexOf(b))
  chartColumns.value = next
}

const primaryMetric = computed<FleetBingMetricKey>(() => chartColumns.value[0] ?? 'clicks')
const selectedSiteId = ref<string | null>(null)

watch(fleetSites, (sites) => {
  if (selectedSiteId.value && !sites.some(site => site.id === selectedSiteId.value))
    selectedSiteId.value = null
})

function toggleSiteSelect(siteId: string) {
  selectedSiteId.value = selectedSiteId.value === siteId ? null : siteId
}

const currentWindow = computed(() => ({ start: range.value.start, end: range.value.end }))
const compareWindow = computed(() => compareMode.value === 'none' ? null : comparison.value)

const rollup = computed(() => aggregateFleetBingRollup(
  fleetSites.value,
  collectingIds.value,
  payloads.value,
  {
    window: currentWindow.value,
    compareWindow: compareWindow.value,
    fetchedWindow: trafficFetchWindows.value,
  },
))

const siteRows = computed(() => buildFleetBingSiteRows(
  fleetSites.value,
  bingStates.value,
  payloads.value,
  {
    window: currentWindow.value,
    compareWindow: compareWindow.value,
    fetchedWindow: trafficFetchWindows.value,
    fleetTotals: rollup.value.current,
  },
))

const selectedSiteRow = computed(() => {
  if (!selectedSiteId.value)
    return null
  return siteRows.value.find(row => row.site.id === selectedSiteId.value && row.status === 'ready') ?? null
})

const effectiveCompareMode = computed(() => {
  if (selectedSiteRow.value)
    return compareMode.value !== 'none' && selectedSiteRow.value.previous ? compareMode.value : 'none'
  return rollup.value.canCompare ? compareMode.value : 'none'
})

const compareLabel = computed(() => {
  if (effectiveCompareMode.value === 'none')
    return null
  return COMPARE_OPTIONS.find(o => o.value === effectiveCompareMode.value)?.label ?? 'Previous period'
})

const comparisonCaption = computed(() =>
  deltaComparisonCaption(effectiveCompareMode.value, range.value.days)?.label ?? null,
)

const rangeLabel = computed(() => formatFleetRangeLabel(range.value.start, range.value.end))

const comparisonUnavailableNote = computed(() => {
  if (compareMode.value === 'none' || rollup.value.loadingCount > 0 || rollup.value.readyCount === 0)
    return false
  if (selectedSiteRow.value)
    return selectedSiteRow.value.previous === null
  return !rollup.value.canCompare
})

const comparisonReadFailed = computed(() => {
  if (compareMode.value === 'none' || rollup.value.loadingCount > 0 || rollup.value.readyCount === 0)
    return false
  if (selectedSiteRow.value)
    return Boolean(payloads.value.get(selectedSiteRow.value.site.id)?.comparisonFailed)
  return rollup.value.comparisonFailedCount > 0
})

const activeRangeUncovered = computed(() => {
  if (rollup.value.readyCount === 0)
    return false
  if (selectedSiteRow.value)
    return selectedSiteRow.value.current === null
  return rollup.value.loadingCount === 0 && rollup.value.current === null
})

const scopeNote = computed(() => {
  const notes: string[] = []
  if (rollup.value.awaitingCount > 0 && rollup.value.readyCount > 0 && !selectedSiteRow.value) {
    notes.push(rollup.value.awaitingCount === 1
      ? '1 linked Site is awaiting its first Bing sync.'
      : `${rollup.value.awaitingCount} linked Sites are awaiting their first Bing sync.`)
  }
  if (rollup.value.partialCoverage && !selectedSiteRow.value)
    notes.push('The trend plots only dates covered by every ready linked Site.')
  if (comparisonReadFailed.value)
    notes.push('Comparison data could not load for every linked Site.')
  else if (comparisonUnavailableNote.value)
    notes.push('Comparison unavailable. Bing does not have full prior-period data for every linked Site.')
  return notes.length ? notes.join(' ') : null
})

const scopeTooltip = computed(() => buildFleetBingScopeTooltip({
  selectedHostname: selectedSiteRow.value?.site.hostname ?? null,
  singleHostname: collectingSites.value.length === 1 && fleetSites.value.length === 1
    ? collectingSites.value[0]?.hostname ?? null
    : null,
  readyCount: rollup.value.readyCount,
  collectingCount: rollup.value.collectingCount,
  totalCount: rollup.value.totalCount,
  compareCaption: comparisonCaption.value,
  note: scopeNote.value,
}))

const activeTotals = computed(() => selectedSiteRow.value ? selectedSiteRow.value.current : rollup.value.current)
const activePrevTotals = computed(() => selectedSiteRow.value ? selectedSiteRow.value.previous : rollup.value.previous)
const activeDeltas = computed(() => selectedSiteRow.value ? selectedSiteRow.value.deltas : rollup.value.deltas)

const activeDates = computed(() => {
  if (selectedSiteRow.value) {
    const payload = payloads.value.get(selectedSiteRow.value.site.id)
    return payload?.status === 'ready'
      ? sliceBingTrafficWindow(payload.rows, currentWindow.value.start, currentWindow.value.end).daily
      : []
  }
  return aggregateFleetBingDailySeries(fleetSites.value, collectingIds.value, payloads.value, currentWindow.value)
})

const activePrevDates = computed(() => {
  if (effectiveCompareMode.value === 'none' || !compareWindow.value)
    return null
  if (selectedSiteRow.value) {
    const payload = payloads.value.get(selectedSiteRow.value.site.id)
    return payload?.status === 'ready'
      ? sliceBingTrafficWindow(payload.rows, compareWindow.value.start, compareWindow.value.end).daily
      : null
  }
  return aggregateFleetBingDailySeries(fleetSites.value, collectingIds.value, payloads.value, compareWindow.value)
})

const isPrimaryLoading = computed(() => selectedSiteRow.value ? false : rollup.value.loadingCount > 0)
const isPrimaryRefreshing = computed(() => rollup.value.loadingCount > 0 && rollup.value.readyCount > 0)
const allSitesFailed = computed(() =>
  rollup.value.collectingCount > 0
  && rollup.value.loadingCount === 0
  && rollup.value.readyCount === 0
  && rollup.value.errorCount > 0,
)

const failedHostnames = computed(() =>
  siteRows.value.filter(row => row.status === 'error').map(row => row.site.hostname),
)

const partialErrorTitle = computed(() => {
  const count = failedHostnames.value.length
  if (count === 0)
    return ''
  if (count === 1)
    return `Could not load ${failedHostnames.value[0]}. Showing ${rollup.value.readyCount} of ${rollup.value.collectingCount} linked Sites.`
  if (count === 2)
    return `Could not load ${failedHostnames.value[0]} and ${failedHostnames.value[1]}. Showing ${rollup.value.readyCount} of ${rollup.value.collectingCount} linked Sites.`
  return `Could not load ${count} linked Sites. Showing ${rollup.value.readyCount} of ${rollup.value.collectingCount} linked Sites.`
})

const retryingFailed = ref(false)
async function handleRetryFailed() {
  retryingFailed.value = true
  try {
    await retryFailed()
  }
  finally {
    retryingFailed.value = false
  }
}

const clickShareSegments = computed<SegmentedBarItem[]>(() => {
  const ready = siteRows.value
    .filter(row => row.status === 'ready' && (row.current?.clicks ?? 0) > 0)
    .sort((a, b) => (b.current?.clicks ?? 0) - (a.current?.clicks ?? 0))

  if (ready.length < 2)
    return []

  return ready.map((row, index) => {
    const token = gscTopEntityColors[index % gscTopEntityColors.length]!
    const clicks = row.current?.clicks ?? 0
    return {
      key: row.site.id,
      label: row.site.hostname,
      value: clicks,
      formattedValue: `${formatNumber(clicks)} clicks`,
      color: token.color,
      dotClass: token.dot,
    }
  })
})
</script>

<template>
  <div class="flex flex-col gap-3 tabular-nums">
    <ProFleetBingTabs />

    <UiAlert
      v-if="sitesError"
      :animated="false"
      status="error"
      title="Could not load Sites"
      description="Request Indexing could not load your Sites. Retry loading to try again."
    >
      <template #action>
        <UiButton size="xs" purpose="secondary" @click="refreshSites()">
          Retry loading
        </UiButton>
      </template>
    </UiAlert>
    <UiEmptyState v-else-if="bing.state.value._tag === 'unavailable' || bing.state.value._tag === 'not-offered'" :animated="false" icon="bing" title="Bing Webmaster Tools is unavailable" />
    <UiAlert
      v-else-if="bing.state.value._tag === 'read-failed'"
      :animated="false"
      status="error"
      title="Bing status could not load"
      description="Request Indexing could not check your Bing Webmaster Tools connection. Retry loading to try again."
    >
      <template #action>
        <UiButton size="xs" purpose="secondary" @click="bing.refresh()">
          Retry loading
        </UiButton>
      </template>
    </UiAlert>
    <div v-else-if="(sitesStatus === 'pending' && !data) || bing.state.value._tag === 'checking'" class="space-y-4">
      <UiFilterBarSkeleton :show-search="false" :show-filter="false" show-metrics label="Loading Bing filters" />
      <UiLoadingState :rows="3" />
    </div>
    <UiEmptyState
      v-else-if="!fleetSites.length"
      :animated="false"
      icon="bing"
      title="No Sites yet"
      description="Connect a Site first, then link Bing Webmaster Tools to review Bing performance across your Sites."
    >
      <UiButton to="/pro/dashboard/sites/connect" purpose="cta" icon="add">
        Connect a Site
      </UiButton>
    </UiEmptyState>

    <template v-else-if="collectingSites.length === 0">
      <ProBingIntegrationCard :bing="bing" />
    </template>

    <template v-else>
      <UiDataToolbar
        label="Bing Webmaster Tools controls"
        :compare-label="compareLabel"
        :overflow="!!compareLabel"
        :refreshing="isPrimaryRefreshing"
      >
        <template #scope>
          <ClientOnly>
            <ProDateRangePicker
              v-model:period="period"
              v-model:compare-mode="compareMode"
              v-model:stable-data="stableData"
              :date-range="range"
              :show-compare="true"
              :show-stable="false"
            />
            <template #fallback>
              <div class="h-11 sm:h-8 w-36 shrink-0 rounded-lg bg-muted animate-pulse" aria-hidden="true" />
            </template>
          </ClientOnly>
        </template>
        <template #mode>
          <div class="flex items-center gap-2">
            <UiButton
              v-if="selectedSiteRow"
              size="xs"
              purpose="secondary"
              icon="close"
              @click="selectedSiteId = null"
            >
              {{ selectedSiteRow.site.hostname }}
            </UiButton>
            <UiHelpLabel
              :text="rangeLabel"
              :tooltip="scopeTooltip"
              class="min-h-11 text-sm text-muted sm:min-h-0"
            />
          </div>
        </template>
        <template #metrics>
          <UiMetricToggle
            chip
            :colors="gscMetricColors"
            :compare="!!compareLabel"
            :options="metricToggleOptions"
            :model-value="chartColumns"
            @toggle="toggleChartColumn"
          />
        </template>
      </UiDataToolbar>

      <UiSummaryStrip
        v-if="rollup.loadingCount === 0 && rollup.errorCount > 0 && rollup.readyCount > 0"
        status="warning"
        :title="partialErrorTitle"
      >
        <template #meta>
          <UiButton size="xs" purpose="secondary" :loading="retryingFailed" @click="handleRetryFailed">
            Retry loading
          </UiButton>
        </template>
      </UiSummaryStrip>

      <UiSummaryStrip
        v-else-if="comparisonReadFailed"
        status="warning"
        title="Comparison data could not load. Growth values are hidden."
      >
        <template #meta>
          <UiButton size="xs" purpose="secondary" :loading="retryingFailed" @click="handleRetryFailed">
            Retry loading
          </UiButton>
        </template>
      </UiSummaryStrip>

      <UiSummaryStrip
        v-else-if="activeRangeUncovered"
        status="info"
        title="No Bing data recorded for these dates."
      />

      <UiSummaryStrip
        v-else-if="rollup.delayedCount > 0"
        status="warning"
        :title="rollup.delayedCount === 1
          ? '1 linked Site has a delayed Bing sync. Last collection remains visible.'
          : `${rollup.delayedCount} linked Sites have delayed Bing syncs. Last collections remain visible.`"
      />

      <UiSummaryStrip
        v-else-if="rollup.partialCoverage && !selectedSiteRow && !isPrimaryLoading"
        status="info"
        title="Partial Bing coverage. The trend plots only dates shared by every ready linked Site."
      />

      <UiSummaryStrip
        v-else-if="comparisonUnavailableNote"
        status="info"
        title="Comparison unavailable. Bing does not have full prior-period data for every linked Site."
      />

      <div class="mt-1 min-w-0 space-y-5">
        <ProFleetBingTrend
          :totals="activeTotals"
          :previous-totals="activePrevTotals"
          :deltas="activeDeltas"
          :dates="activeDates"
          :prev-dates="activePrevDates"
          :range="currentWindow"
          :compare-window="compareWindow"
          :compare-mode="effectiveCompareMode"
          :columns="chartColumns"
          :loading="isPrimaryLoading"
          :refreshing="isPrimaryRefreshing"
          :all-failed="allSitesFailed"
          @retry-all="refresh"
        />

        <section
          v-if="siteRows.length > 1"
          aria-label="Bing performance by Site"
          class="space-y-4 pt-1"
        >
          <UiSegmentedBar
            v-if="clickShareSegments.length >= 2"
            v-model:selected="selectedSiteId"
            :segments="clickShareSegments"
            height="sm"
            selectable
            label="Bing click share across Sites"
          />

          <ProFleetBingTable
            :rows="siteRows"
            :loading="rollup.loadingCount > 0"
            :primary-metric="primaryMetric"
            :selected-site-id="selectedSiteId"
            @select="toggleSiteSelect"
            @retry="retrySite"
          />
        </section>
      </div>
    </template>
  </div>
</template>
