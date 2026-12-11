<script setup lang="ts">
import type { FleetBingDimensionDisplayRow } from '#layers/pro-gsc/app/components/fleet/ProFleetBingDimensionTable.vue'
import { WEBMASTER_TOOLS } from '@nuxtseo/pro-search/shared/navigation'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import ProFleetBingDimensionTable from '#layers/pro-gsc/app/components/fleet/ProFleetBingDimensionTable.vue'
import ProFleetBingTabs from '#layers/pro-gsc/app/components/fleet/ProFleetBingTabs.vue'
import ProDateRangePicker from '#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue'
import { useFleetBingDimensions } from '#layers/pro-gsc/app/composables/useFleetBingDimensions'
import ProBingIntegrationCard from '#layers/pro-gsc/app/internal/components/bing/ProBingIntegrationCard.vue'
import { buildFleetBingScopeTooltip, mergeFleetBingQueryRows } from '#layers/pro-gsc/shared/fleet-bing'
import { formatFleetRangeLabel } from '#layers/pro-gsc/shared/fleet-search-console'

definePageMeta({
  layout: 'pro-dashboard',
  title: WEBMASTER_TOOLS.label,
  icon: WEBMASTER_TOOLS.icon,
})
useSeoMeta({ title: 'Bing Queries' })

const { data, status: sitesStatus, error: sitesError, refresh: refreshSites } = await fetchSites()
const rawSites = computed(() => data.value?.sites ?? null)

const {
  bing,
  fleetSites,
  period,
  compareMode,
  stableData,
  range,
  collectingSites,
  payloads,
  status,
  retryAll,
  retryFailed,
} = useFleetBingDimensions({
  kind: 'keywords',
  scopedSites: rawSites,
})

const rows = computed<FleetBingDimensionDisplayRow[]>(() =>
  mergeFleetBingQueryRows(collectingSites.value, payloads.value).map(row => ({
    _tag: 'query',
    ...row,
    searchTargets: [row.query, row.site.hostname],
  })),
)

const rangeLabel = computed(() => formatFleetRangeLabel(range.value.start, range.value.end))
const scopeTooltip = computed(() => buildFleetBingScopeTooltip({
  singleHostname: collectingSites.value.length === 1 && fleetSites.value.length === 1
    ? collectingSites.value[0]?.hostname ?? null
    : null,
  readyCount: status.value.readySites,
  collectingCount: status.value.collectingSites,
  totalCount: status.value.totalSites,
  note: status.value.awaitingSites > 0
    ? (status.value.awaitingSites === 1
        ? '1 linked Site is awaiting its first Bing sync.'
        : `${status.value.awaitingSites} linked Sites are awaiting their first Bing sync.`)
    : null,
}))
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
      <UiFilterBarSkeleton :show-search="false" :show-filter="false" label="Loading Bing query filters" />
      <UiLoadingState :rows="3" />
    </div>
    <UiEmptyState
      v-else-if="!fleetSites.length"
      :animated="false"
      icon="bing"
      title="No Sites yet"
      description="Connect a Site first, then link Bing Webmaster Tools to compare Bing queries across your Sites."
    >
      <UiButton to="/pro/dashboard/sites/connect" purpose="cta" icon="add">
        Connect a Site
      </UiButton>
    </UiEmptyState>

    <template v-else-if="collectingSites.length === 0">
      <ProBingIntegrationCard :bing="bing" />
    </template>

    <template v-else>
      <div class="flex flex-wrap items-center gap-2 sm:gap-3" role="toolbar" aria-label="Bing query filters">
        <ClientOnly>
          <ProDateRangePicker
            v-model:period="period"
            v-model:compare-mode="compareMode"
            v-model:stable-data="stableData"
            :date-range="range"
            :show-compare="false"
            :show-stable="false"
          />
          <template #fallback>
            <div class="h-11 sm:h-8 w-36 shrink-0 rounded-lg bg-muted animate-pulse" aria-hidden="true" />
          </template>
        </ClientOnly>
        <UiHelpLabel
          :text="rangeLabel"
          :tooltip="scopeTooltip"
          class="min-h-11 text-sm text-muted sm:min-h-0"
        />
      </div>

      <ProFleetBingDimensionTable
        :rows="rows"
        :status="status"
        dimension-label="Query"
        item-label="queries"
        table-label="Bing queries across Sites"
        search-placeholder="Filter queries or Sites"
        empty-icon="search"
        empty-title="No Bing queries in this period"
        empty-description="No Bing Search queries recorded clicks or impressions in the selected window."
        :show-site-column="collectingSites.length > 1"
        @retry-all="retryAll"
        @retry-failed="retryFailed"
      />
    </template>
  </div>
</template>
