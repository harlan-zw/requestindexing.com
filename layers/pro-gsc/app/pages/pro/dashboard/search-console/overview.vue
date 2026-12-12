<script setup lang="ts">
import type { SegmentedBarItem } from '@nuxtseo/design-system/app/components/data/UiSegmentedBar.vue'
import type { FleetGscMetricKey } from '#layers/pro-gsc/shared/fleet-search-console'
import { COMPARE_OPTIONS, GSC_COLUMN_OPTIONS } from '@gscdump/sdk/period-presets'
import { gscMetricColors, gscTopEntityColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber } from '@nuxtseo/design-system/app/composables/formatting'
import { providePortfolioChartSync } from '@nuxtseo/design-system/app/composables/usePortfolioChartSync'
import { deltaComparisonCaption } from '@nuxtseo/design-system/app/utils/metric-delta'
import { SEARCH_CONSOLE } from '@nuxtseo/pro-search/shared/navigation'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import ProFleetSearchConsoleTable from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleTable.vue'
import ProFleetSearchConsoleTabs from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleTabs.vue'
import ProFleetSearchConsoleTrend from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleTrend.vue'
import ProDateRangePicker from '#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue'
import { useFleetGscOverview } from '#layers/pro-gsc/app/composables/useFleetGscOverview'
import { GSC_COLUMN_TOOLTIPS } from '#layers/pro-gsc/app/composables/useProGscFilters'
import { isFleetGscReadableSite, toFleetGscSites } from '#layers/pro-gsc/app/utils/fleet-sites'
import {
  canRetryFleetComparison,
  collectRetryableFleetSiteIds,
  resolveIncludedFleetComparison,
} from '#layers/pro-gsc/shared/fleet-overview-read'
import {
  aggregateFleetDailySeries,
  aggregateFleetRollup,
  buildFleetScopeTooltip,
  buildFleetSiteRows,
  formatFleetRangeLabel,
  sortFleetDailyRowsAscending,
} from '#layers/pro-gsc/shared/fleet-search-console'

definePageMeta({
  layout: 'pro-dashboard',
  title: SEARCH_CONSOLE.label,
  icon: SEARCH_CONSOLE.icon,
})
useSeoMeta({ title: SEARCH_CONSOLE.label })

providePortfolioChartSync()

const { data, status: sitesStatus, error: sitesError, refresh: refreshSites } = await fetchSites()
const rawSites = computed(() => data.value?.sites ?? null)
const scopedSites = computed(() => toFleetGscSites(rawSites.value ?? []))
const readableSites = computed(() => toFleetGscSites((rawSites.value ?? []).filter(isFleetGscReadableSite)))

const {
  period,
  compareMode,
  stableData,
  range,
  comparison,
  siteData,
  refreshSiteGsc,
  retrySiteGscBatch,
  retryGscFetch,
} = useFleetGscOverview({ scopedSites: rawSites })

const METRIC_ORDER: readonly FleetGscMetricKey[] = ['clicks', 'impressions', 'ctr', 'position']
const metricToggleOptions = GSC_COLUMN_OPTIONS.map(opt => ({
  ...opt,
  tooltip: GSC_COLUMN_TOOLTIPS[opt.key],
}))

const chartColumns = useState<FleetGscMetricKey[]>('pro:fleet-gsc-columns', () => ['clicks', 'impressions'])
function toggleChartColumn(key: string) {
  const metric = key as FleetGscMetricKey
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

const primaryMetric = computed<FleetGscMetricKey>(() => chartColumns.value[0] ?? 'clicks')
const selectedSiteId = ref<string | null>(null)

watch(scopedSites, (sites) => {
  if (selectedSiteId.value && !sites.some(site => site.id === selectedSiteId.value))
    selectedSiteId.value = null
})

function toggleSiteSelect(siteId: string) {
  selectedSiteId.value = selectedSiteId.value === siteId ? null : siteId
}

const rollup = computed(() => aggregateFleetRollup(readableSites.value, siteData.value, {
  compareEnabled: compareMode.value !== 'none',
}))

/** Unreadable Sites (held, unlinked, or refused) settle as empty rows instead of stalling in loading. */
const tableSiteData = computed(() => {
  const readableIds = new Set(readableSites.value.map(site => site.id))
  const next = new Map(siteData.value)
  for (const site of scopedSites.value) {
    if (!readableIds.has(site.id) && !next.has(site.id)) {
      next.set(site.id, {
        gsc: null,
        gscLoading: false,
        gscError: null,
        comparisonCoverage: { _tag: 'Disabled' },
        comparisonCoverageFailed: false,
      })
    }
  }
  return next
})

const siteRows = computed(() => buildFleetSiteRows(scopedSites.value, tableSiteData.value, {
  compareEnabled: compareMode.value !== 'none',
  fleetTotals: rollup.value.current,
}))

const selectedSiteRow = computed(() => {
  if (!selectedSiteId.value)
    return null
  return siteRows.value.find(row => row.site.id === selectedSiteId.value && row.status === 'ready') ?? null
})

const includedComparison = computed(() => resolveIncludedFleetComparison(
  readableSites.value.map(site => siteData.value.get(site.id)),
  compareMode.value !== 'none',
))

const effectiveCompareMode = computed(() => {
  if (selectedSiteRow.value)
    return compareMode.value !== 'none' && selectedSiteRow.value.previous ? compareMode.value : 'none'
  return compareMode.value !== 'none' && includedComparison.value.coverage._tag === 'Complete' && rollup.value.previous
    ? compareMode.value
    : 'none'
})

const compareWindow = computed(() =>
  effectiveCompareMode.value === 'none' ? null : comparison.value,
)

const compareLabel = computed(() => {
  if (effectiveCompareMode.value === 'none')
    return null
  return COMPARE_OPTIONS.find(o => o.value === effectiveCompareMode.value)?.label ?? 'Previous period'
})

const comparisonCaption = computed(() =>
  deltaComparisonCaption(effectiveCompareMode.value, range.value.days)?.label ?? null,
)

const rangeLabel = computed(() => formatFleetRangeLabel(range.value.start, range.value.end))

const scopeTooltip = computed(() => buildFleetScopeTooltip({
  selectedHostname: selectedSiteRow.value?.site.hostname ?? null,
  singleHostname: scopedSites.value.length === 1 ? scopedSites.value[0]?.hostname ?? null : null,
  readyCount: rollup.value.readyCount,
  totalCount: rollup.value.totalCount,
  compareCaption: comparisonCaption.value,
}))

const activeTotals = computed(() => selectedSiteRow.value ? selectedSiteRow.value.current : rollup.value.current)
const activePrevTotals = computed(() => selectedSiteRow.value ? selectedSiteRow.value.previous : rollup.value.previous)
const activeDeltas = computed(() => selectedSiteRow.value ? selectedSiteRow.value.deltas : rollup.value.deltas)

const activeDates = computed(() => {
  if (selectedSiteRow.value) {
    const entry = siteData.value.get(selectedSiteRow.value.site.id)
    return entry?.gsc?.dates ? sortFleetDailyRowsAscending(entry.gsc.dates) : []
  }
  return aggregateFleetDailySeries(readableSites.value, siteData.value, 'dates') ?? []
})

const activePrevDates = computed(() => {
  if (effectiveCompareMode.value === 'none')
    return null
  if (selectedSiteRow.value) {
    const entry = siteData.value.get(selectedSiteRow.value.site.id)
    return entry?.gsc?.prevDates ? sortFleetDailyRowsAscending(entry.gsc.prevDates) : null
  }
  return aggregateFleetDailySeries(readableSites.value, siteData.value, 'prevDates')
})

const isPrimaryLoading = computed(() => selectedSiteRow.value ? false : rollup.value.loadingCount > 0)
const isPrimaryRefreshing = computed(() => rollup.value.loadingCount > 0 && rollup.value.readyCount > 0)
const allSitesFailed = computed(() =>
  rollup.value.totalCount > 0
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
    return `Could not load ${failedHostnames.value[0]}. Showing ${rollup.value.readyCount} of ${rollup.value.totalCount} Sites.`
  if (count === 2)
    return `Could not load ${failedHostnames.value[0]} and ${failedHostnames.value[1]}. Showing ${rollup.value.readyCount} of ${rollup.value.totalCount} Sites.`
  return `Could not load ${count} Sites. Showing ${rollup.value.readyCount} of ${rollup.value.totalCount} Sites.`
})

const retryableSiteIds = computed(() =>
  collectRetryableFleetSiteIds(readableSites.value, siteData.value, compareMode.value !== 'none'),
)

const canRetryComparison = computed(() =>
  compareMode.value !== 'none'
  && !selectedSiteRow.value
  && canRetryFleetComparison(
    includedComparison.value.coverage,
    includedComparison.value.failed,
    rollup.value.loadingCount,
    retryableSiteIds.value.length,
  ),
)

const retryingBatch = ref(false)
async function handleRetryFailed() {
  const ids = retryableSiteIds.value
  if (!ids.length)
    return
  retryingBatch.value = true
  try {
    await retrySiteGscBatch(ids)
  }
  finally {
    retryingBatch.value = false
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
    <ProFleetSearchConsoleTabs />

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

    <div v-else-if="sitesStatus === 'pending' && !data" class="space-y-4">
      <UiFilterBarSkeleton :show-search="false" :show-filter="false" show-metrics label="Loading Search Console filters" />
      <UiLoadingState :rows="3" />
    </div>

    <UiEmptyState
      v-else-if="!scopedSites.length"
      :animated="false"
      icon="google"
      title="No Sites yet"
      description="Connect a Site to review Search Console performance across your Sites."
    >
      <UiButton to="/pro/dashboard/sites/connect" purpose="cta" icon="add">
        Connect a Site
      </UiButton>
    </UiEmptyState>

    <UiEmptyState
      v-else-if="!readableSites.length"
      :animated="false"
      icon="google"
      title="No synced Search Console Sites yet"
      description="Your connected Sites are held or waiting for Search Console linking."
    >
      <UiButton to="/pro/dashboard/sites" purpose="secondary">
        Manage Sites
      </UiButton>
    </UiEmptyState>

    <template v-else>
      <UiDataToolbar
        label="Search Console controls"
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
              :show-compare="true"
              :show-stable="true"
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
          <UiButton size="xs" purpose="secondary" :loading="retryingBatch" @click="handleRetryFailed">
            Retry loading
          </UiButton>
        </template>
      </UiSummaryStrip>

      <UiSummaryStrip
        v-else-if="canRetryComparison"
        status="warning"
        title="Comparison data could not load. Growth values are hidden."
      >
        <template #meta>
          <UiButton size="xs" purpose="secondary" :loading="retryingBatch" @click="handleRetryFailed">
            Retry loading
          </UiButton>
        </template>
      </UiSummaryStrip>

      <UiSummaryStrip
        v-else-if="compareMode !== 'none' && !selectedSiteRow && rollup.loadingCount === 0 && rollup.readyCount > 0 && includedComparison.coverage._tag === 'Incomplete'"
        status="info"
        title="Comparison unavailable. Both periods need complete recorded Search Console data."
      />

      <div class="mt-1 min-w-0 space-y-5">
        <ProFleetSearchConsoleTrend
          :totals="activeTotals"
          :previous-totals="activePrevTotals"
          :deltas="activeDeltas"
          :dates="activeDates"
          :prev-dates="activePrevDates"
          :range="{ start: range.start, end: range.end }"
          :compare-window="compareWindow"
          :compare-mode="effectiveCompareMode"
          :columns="chartColumns"
          :loading="isPrimaryLoading"
          :refreshing="isPrimaryRefreshing"
          :all-failed="allSitesFailed"
          @retry-all="retryGscFetch"
        />

        <section
          v-if="siteRows.length > 1"
          aria-label="Search Console performance by Site"
          class="space-y-4 pt-1"
        >
          <UiSegmentedBar
            v-if="clickShareSegments.length >= 2"
            v-model:selected="selectedSiteId"
            :segments="clickShareSegments"
            height="sm"
            selectable
            label="Click share across Sites"
          />

          <ProFleetSearchConsoleTable
            :rows="siteRows"
            :loading="rollup.loadingCount > 0"
            :primary-metric="primaryMetric"
            :selected-site-id="selectedSiteId"
            @select="toggleSiteSelect"
            @retry="refreshSiteGsc"
          />
        </section>
      </div>
    </template>
  </div>
</template>
