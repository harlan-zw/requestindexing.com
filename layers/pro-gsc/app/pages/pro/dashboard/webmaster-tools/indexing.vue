<script setup lang="ts">
import type { SegmentedBarItem } from '@nuxtseo/design-system/app/components/data/UiSegmentedBar.vue'
import type { UiStatProps } from '@nuxtseo/design-system/app/shared/stat'
import type { FleetBingIndexingMetricKey } from '#layers/pro-gsc/shared/fleet-bing'
import { gscTopEntityColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber, formatReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import ProFleetBingIndexingTable from '#layers/pro-gsc/app/components/fleet/ProFleetBingIndexingTable.vue'
import { useFleetBingIndexing } from '#layers/pro-gsc/app/composables/useFleetBingIndexing'
import ProBingIntegrationCard from '#layers/pro-gsc/app/internal/components/bing/ProBingIntegrationCard.vue'
import {
  aggregateFleetBingIndexingRollup,
  buildFleetBingIndexingSiteRows,
} from '#layers/pro-gsc/shared/fleet-bing'

definePageMeta({
  layout: 'pro-dashboard',
  title: 'Bing Indexing',
  icon: 'bing',
})
useSeoMeta({ title: 'Bing Indexing' })

const { data, status: sitesStatus, error: sitesError, refresh: refreshSites } = await fetchSites()
const rawSites = computed(() => data.value?.sites ?? null)

const {
  bing,
  fleetSites,
  bingStates,
  collectingSites,
  payloads,
  retrySite,
  retryFailed,
  refresh,
} = useFleetBingIndexing({ scopedSites: rawSites })

const selectedSiteId = ref<string | null>(null)

watch(fleetSites, (sites) => {
  if (selectedSiteId.value && !sites.some(site => site.id === selectedSiteId.value))
    selectedSiteId.value = null
})

function toggleSiteSelect(siteId: string) {
  selectedSiteId.value = selectedSiteId.value === siteId ? null : siteId
}

const rollup = computed(() => aggregateFleetBingIndexingRollup(
  fleetSites.value,
  bingStates.value,
  payloads.value,
))

const siteRows = computed(() => buildFleetBingIndexingSiteRows(
  fleetSites.value,
  bingStates.value,
  payloads.value,
  {
    fleetInIndex: rollup.value.totals?.inIndex ?? null,
  },
))

const selectedSiteRow = computed(() => {
  if (!selectedSiteId.value)
    return null
  return siteRows.value.find(row => row.site.id === selectedSiteId.value && row.status === 'ready') ?? null
})

const selectedSiteRollup = computed(() => {
  if (!selectedSiteRow.value)
    return null
  return aggregateFleetBingIndexingRollup(
    [selectedSiteRow.value.site],
    bingStates.value,
    payloads.value,
  )
})

const activeRollup = computed(() => selectedSiteRollup.value ?? rollup.value)

const metric = ref<FleetBingIndexingMetricKey>('inIndex')
const metricOptions: Array<{ label: string, value: FleetBingIndexingMetricKey }> = [
  { label: 'In index', value: 'inIndex' },
  { label: 'Crawled', value: 'crawledPages' },
  { label: 'Errors', value: 'crawlErrors' },
  { label: 'Blocked', value: 'blockedByRobotsTxt' },
]
const metricLabels: Record<FleetBingIndexingMetricKey, string> = {
  inIndex: 'In index',
  crawledPages: 'Crawled pages',
  crawlErrors: 'Crawl errors',
  blockedByRobotsTxt: 'Blocked by robots.txt',
}
const chartSeries = computed(() => [{ key: metric.value, label: metricLabels[metric.value] }])
const chartRows = computed(() => activeRollup.value.daily.map(row => ({ ...row })))

const isPrimaryLoading = computed(() =>
  selectedSiteRow.value ? false : rollup.value.loadingCount > 0,
)
const allSitesFailed = computed(() =>
  rollup.value.collectingCount > 0
  && rollup.value.loadingCount === 0
  && rollup.value.readyCount === 0
  && rollup.value.errorCount > 0,
)

function statSparkline(key: FleetBingIndexingMetricKey) {
  const daily = activeRollup.value.daily
  if (daily.length < 2)
    return undefined
  return daily.map(point => ({ x: point.date, value: point[key] }))
}

const stats = computed<UiStatProps[]>(() => {
  const totals = activeRollup.value.totals
  const loading = isPrimaryLoading.value
  const crawlDays = totals?.crawlWindowDays ?? 7
  const crawlDaysPhrase = crawlDays === 7
    ? 'over the last 7 reported days'
    : `across ${crawlDays} reported ${crawlDays === 1 ? 'day' : 'days'} in the last 7 days`
  return [
    {
      title: 'Pages in index',
      tooltip: 'Latest daily count of pages reported in Bing index across linked Sites.',
      value: totals ? formatNumber(totals.inIndex) : null,
      trend: totals?.inIndexChange7d ?? undefined,
      trendLabel: totals?.inIndexChange7d != null ? '7d' : undefined,
      sparkline: statSparkline('inIndex'),
      loading,
    },
    {
      title: `Crawled pages (${crawlDays}d)`,
      tooltip: `Total pages Bing crawled ${crawlDaysPhrase} across linked Sites.`,
      value: totals ? formatNumber(totals.crawledPages7d) : null,
      sparkline: statSparkline('crawledPages'),
      loading,
    },
    {
      title: `Crawl errors (${crawlDays}d)`,
      tooltip: `Total Bing crawl errors ${crawlDaysPhrase} across linked Sites.`,
      value: totals ? formatNumber(totals.crawlErrors7d) : null,
      valueClass: totals && totals.crawlErrors7d > 0 ? 'text-warning' : undefined,
      sparkline: statSparkline('crawlErrors'),
      loading,
    },
    {
      title: 'Blocked pages',
      tooltip: 'Latest count of pages blocked by robots.txt as reported by Bing Webmaster Tools.',
      value: totals ? formatNumber(totals.blockedByRobotsTxt) : null,
      valueClass: totals && totals.blockedByRobotsTxt > 0 ? 'text-warning' : undefined,
      sparkline: statSparkline('blockedByRobotsTxt'),
      loading,
    },
  ]
})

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

const indexShareSegments = computed<SegmentedBarItem[]>(() => {
  const ready = siteRows.value
    .filter(row => row.status === 'ready' && (row.inIndex ?? 0) > 0)
    .sort((a, b) => (b.inIndex ?? 0) - (a.inIndex ?? 0))

  if (ready.length < 2)
    return []

  return ready.map((row, index) => {
    const token = gscTopEntityColors[index % gscTopEntityColors.length]!
    const inIndex = row.inIndex ?? 0
    return {
      key: row.site.id,
      label: row.site.hostname,
      value: inIndex,
      formattedValue: `${formatNumber(inIndex)} in index`,
      color: token.color,
      dotClass: token.dot,
    }
  })
})
</script>

<template>
  <div class="flex flex-col gap-5 tabular-nums">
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
      <UiLoadingState :rows="3" />
    </div>
    <UiEmptyState
      v-else-if="!fleetSites.length"
      :animated="false"
      icon="bing"
      title="No Sites yet"
      description="Connect a Site first, then link Bing Webmaster Tools to review Bing indexing across your Sites."
    >
      <UiButton to="/pro/dashboard/sites/connect" purpose="cta" icon="add">
        Connect a Site
      </UiButton>
    </UiEmptyState>

    <template v-else-if="collectingSites.length === 0">
      <ProBingIntegrationCard :bing="bing" />
    </template>

    <template v-else>
      <div v-if="selectedSiteRow" class="flex items-center gap-2">
        <UiButton size="xs" purpose="secondary" icon="close" @click="selectedSiteId = null">
          {{ selectedSiteRow.site.hostname }}
        </UiButton>
      </div>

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
        v-else-if="rollup.delayedCount > 0"
        status="warning"
        :title="rollup.delayedCount === 1
          ? '1 linked Site has a delayed Bing crawl stats sync. Last collection remains visible.'
          : `${rollup.delayedCount} linked Sites have delayed Bing crawl stats syncs. Last collections remain visible.`"
      />

      <UiAlert
        v-if="allSitesFailed"
        :animated="false"
        status="error"
        title="Could not load Bing indexing stats"
        description="Request Indexing could not load Bing crawl stats for your linked Sites. Retry loading to try again."
      >
        <template #action>
          <UiButton size="xs" purpose="secondary" @click="refresh()">
            Retry loading
          </UiButton>
        </template>
      </UiAlert>

      <template v-else>
        <UiStats :data="stats" variant="cards">
          <template #default="{ item }">
            <UiStat v-bind="item" card />
          </template>
        </UiStats>

        <UiCard variant="surface" size="md" class="calm-frame">
          <div class="space-y-4">
            <div class="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
              <UiSectionHeader
                title="Bing indexing activity"
                tooltip="Daily pages in Bing index and crawl activity reported by Bing Webmaster Tools across linked Sites."
              />
              <div class="w-full max-w-full overflow-x-auto sm:w-auto">
                <UiTogglePill v-model="metric" :options="metricOptions" label="Bing indexing measure" />
              </div>
            </div>

            <UiChartSkeleton v-if="isPrimaryLoading" variant="line" :height="200" />
            <UiEmptyState
              v-else-if="!activeRollup.daily.length"
              :animated="false"
              compact
              icon="database"
              :title="selectedSiteRow ? 'No Bing indexing data yet' : (siteRows.some(r => r.status === 'ready') ? 'No shared Bing reporting date yet' : 'No Bing indexing data yet')"
              :description="selectedSiteRow
                ? 'Daily Bing index counts appear here after the first crawl stats sync.'
                : (siteRows.some(r => r.status === 'ready')
                  ? 'Linked Sites have not reported crawl stats on the same date yet. Select a Site below to inspect its series.'
                  : 'Daily Bing index counts appear here after the first crawl stats sync.')"
            />
            <ClientOnly v-else>
              <UiLineChart
                :data="chartRows"
                x-key="date"
                :series="chartSeries"
                :height="200"
                :x-format="value => formatReportingDay(String(value))"
                :y-format="value => formatNumber(value)"
              />
              <template #fallback>
                <UiChartSkeleton variant="line" :height="200" />
              </template>
            </ClientOnly>

            <div
              v-if="activeRollup.statusCodes.length"
              class="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-default pt-3 text-sm text-muted"
            >
              <span>
                Latest response codes<template v-if="activeRollup.latestDate"> ({{ formatReportingDay(activeRollup.latestDate) }})</template>:
              </span>
              <span
                v-for="code in activeRollup.statusCodes"
                :key="code.label"
                class="font-mono text-default tabular-nums"
              >
                {{ code.label }}: {{ formatNumber(code.value) }}
              </span>
            </div>
          </div>
        </UiCard>

        <section
          v-if="siteRows.length > 0"
          aria-label="Bing indexing by Site"
          class="space-y-4 pt-1"
        >
          <UiSegmentedBar
            v-if="indexShareSegments.length >= 2"
            v-model:selected="selectedSiteId"
            :segments="indexShareSegments"
            height="sm"
            selectable
            label="Bing indexed page share across Sites"
          />

          <ProFleetBingIndexingTable
            :rows="siteRows"
            :loading="rollup.loadingCount > 0"
            :primary-metric="metric"
            :selected-site-id="selectedSiteId"
            @select="toggleSiteSelect"
            @retry="retrySite"
          />
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.calm-frame {
  box-shadow: var(--elevation-raised);
}
</style>
