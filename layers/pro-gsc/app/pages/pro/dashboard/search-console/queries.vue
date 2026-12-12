<script setup lang="ts">
import type { FleetDimensionDisplayRow } from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleDimensionTable.vue'
import { deltaComparisonCaption } from '@nuxtseo/design-system/app/utils/metric-delta'
import { SEARCH_CONSOLE } from '@nuxtseo/pro-search/shared/navigation'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import ProFleetSearchConsoleDimensionTable from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleDimensionTable.vue'
import ProFleetSearchConsoleTabs from '#layers/pro-gsc/app/components/fleet/ProFleetSearchConsoleTabs.vue'
import ProDateRangePicker from '#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue'
import { useFleetDimensionRollup } from '#layers/pro-gsc/app/composables/useFleetDimensionRollup'
import { buildFleetScopeTooltip, formatFleetRangeLabel } from '#layers/pro-gsc/shared/fleet-search-console'
import { mergeFleetQueryRows } from '#layers/pro-gsc/shared/fleet-search-console-dimensions'

definePageMeta({
  layout: 'pro-dashboard',
  title: SEARCH_CONSOLE.label,
  icon: SEARCH_CONSOLE.icon,
})
useSeoMeta({ title: 'Search Console Queries' })

const { data, status: sitesStatus, error: sitesError, refresh: refreshSites } = await fetchSites()
const rawSites = computed(() => data.value?.sites ?? null)

const {
  period,
  compareMode,
  stableData,
  range,
  dimensionSites,
  payloads,
  status,
  cohortComparisonCoverage,
  retryAll,
  retryFailed,
} = useFleetDimensionRollup({
  dimension: 'queryCanonical',
  scopedSites: rawSites,
})

const rows = computed<FleetDimensionDisplayRow[]>(() =>
  mergeFleetQueryRows(dimensionSites.value, payloads.value, {
    compareEnabled: compareMode.value !== 'none',
  }).map(row => ({
    _tag: 'query',
    ...row,
    sortLabel: row.query,
    sortSite: row.site.hostname,
    searchTargets: [row.query, row.site.hostname],
  })),
)

const rangeLabel = computed(() => formatFleetRangeLabel(range.value.start, range.value.end))
const comparisonCaption = computed(() =>
  deltaComparisonCaption(compareMode.value, range.value.days)?.label ?? null,
)
const scopeTooltip = computed(() => buildFleetScopeTooltip({
  singleHostname: dimensionSites.value.length === 1 ? dimensionSites.value[0]?.hostname ?? null : null,
  readyCount: status.value.readySites,
  totalCount: status.value.totalSites,
  compareCaption: comparisonCaption.value,
}))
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
      <UiFilterBarSkeleton :show-search="false" :show-filter="false" label="Loading query filters" />
      <UiLoadingState :rows="3" />
    </div>

    <UiEmptyState
      v-else-if="!(rawSites?.length)"
      :animated="false"
      icon="google"
      title="No Sites yet"
      description="Connect a Site to compare queries across your Sites."
    >
      <UiButton to="/pro/dashboard/sites/connect" purpose="cta" icon="add">
        Connect a Site
      </UiButton>
    </UiEmptyState>

    <UiEmptyState
      v-else-if="!dimensionSites.length"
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
      <div class="flex flex-wrap items-center gap-2 sm:gap-3" role="toolbar" aria-label="Search Console query filters">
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
        <UiHelpLabel
          :text="rangeLabel"
          :tooltip="scopeTooltip"
          class="min-h-11 text-sm text-muted sm:min-h-0"
        />
      </div>

      <ProFleetSearchConsoleDimensionTable
        :rows="rows"
        :status="status"
        :comparison-coverage="cohortComparisonCoverage"
        dimension-label="Query"
        item-label="queries"
        table-label="Search Console queries across Sites"
        search-placeholder="Filter queries or Sites"
        empty-icon="search"
        empty-title="No queries in this period"
        empty-description="No query data was returned for this period. Try a wider date range."
        :show-site-column="dimensionSites.length > 1"
        @retry-all="retryAll"
        @retry-failed="retryFailed"
      />
    </template>
  </div>
</template>
