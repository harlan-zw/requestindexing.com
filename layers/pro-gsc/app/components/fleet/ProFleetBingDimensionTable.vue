<script setup lang="ts">
import type {
  FleetBingDimensionSortKey,
  FleetBingDimensionStatus,
  FleetBingPageRow,
  FleetBingQueryRow,
} from '../../../shared/fleet-bing'
import type { FleetSortDirection } from '../../../shared/fleet-search-console'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber } from '@nuxtseo/design-system/app/composables/formatting'
import {
  nextFleetBingDimensionSortState,
  sortFleetBingDimensionRows,
} from '../../../shared/fleet-bing'
import { filterFleetDimensionRows } from '../../../shared/fleet-search-console-dimensions'

export type FleetBingDimensionDisplayRow
  = | ({ _tag: 'query', searchTargets: readonly string[] } & FleetBingQueryRow)
    | ({ _tag: 'page', searchTargets: readonly string[] } & FleetBingPageRow)

const {
  rows,
  status,
  dimensionLabel,
  itemLabel,
  tableLabel,
  searchPlaceholder,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  showSiteColumn = true,
} = defineProps<{
  rows: readonly FleetBingDimensionDisplayRow[]
  status: FleetBingDimensionStatus
  dimensionLabel: string
  itemLabel: string
  tableLabel: string
  searchPlaceholder: string
  emptyIcon: string
  emptyTitle: string
  emptyDescription: string
  showSiteColumn?: boolean
}>()

const emit = defineEmits<{
  retryAll: []
  retryFailed: []
}>()

const PAGE_STEP = 50
const searchQuery = ref('')
const displayLimit = ref(PAGE_STEP)
const sortState = ref<{ key: FleetBingDimensionSortKey, direction: FleetSortDirection }>({
  key: 'clicks',
  direction: 'desc',
})

watch(() => showSiteColumn, (shown) => {
  if (!shown && sortState.value.key === 'site')
    sortState.value = { key: 'clicks', direction: 'desc' }
})

watch([searchQuery, () => sortState.value.key, () => sortState.value.direction], () => {
  displayLimit.value = PAGE_STEP
})

function onSort(key: FleetBingDimensionSortKey) {
  sortState.value = nextFleetBingDimensionSortState(sortState.value, key)
}

function sortDirFor(key: FleetBingDimensionSortKey): FleetSortDirection | false {
  return sortState.value.key === key ? sortState.value.direction : false
}

function onSearchEscape(event: KeyboardEvent) {
  if (searchQuery.value !== '') {
    event.preventDefault()
    searchQuery.value = ''
  }
  else {
    ;(event.target as HTMLElement | null)?.blur()
  }
}

const filteredRows = computed(() =>
  filterFleetDimensionRows(rows, searchQuery.value, item => item.searchTargets),
)

const sortedRows = computed(() =>
  sortFleetBingDimensionRows(filteredRows.value, sortState.value.key, sortState.value.direction),
)

const visibleRows = computed(() => sortedRows.value.slice(0, displayLimit.value))
const remainingCount = computed(() => Math.max(0, sortedRows.value.length - visibleRows.value.length))
const maxClicks = computed(() =>
  sortedRows.value.reduce((max, item) => Math.max(max, item.clicks), 0),
)

function showMore() {
  displayLimit.value += PAGE_STEP
}

const failedSummary = computed(() => {
  const count = status.failedSites.length
  if (count === 0)
    return ''
  if (count === 1)
    return `Could not load ${status.failedSites[0]!.site.hostname}. Showing ${status.readySites} of ${status.collectingSites} linked Sites.`
  if (count === 2)
    return `Could not load ${status.failedSites[0]!.site.hostname} and ${status.failedSites[1]!.site.hostname}. Showing ${status.readySites} of ${status.collectingSites} linked Sites.`
  return `Could not load ${count} linked Sites. Showing ${status.readySites} of ${status.collectingSites} linked Sites.`
})

const awaitingSummary = computed(() => {
  const count = status.awaitingSites
  if (count === 0)
    return ''
  if (count === 1)
    return `1 linked Site is awaiting its first Bing sync. Showing ${status.readySites} of ${status.collectingSites} linked Sites.`
  return `${count} linked Sites are awaiting their first Bing sync. Showing ${status.readySites} of ${status.collectingSites} linked Sites.`
})

const countSummary = computed(() => {
  const filtered = sortedRows.value.length
  const total = rows.length
  const base = searchQuery.value.trim()
    ? `${formatNumber(filtered)} of ${formatNumber(total)} ${itemLabel}`
    : `${formatNumber(total)} ${itemLabel}`
  if (status.isRefreshing)
    return `${base} (${status.readySites} of ${status.collectingSites} linked Sites loaded)`
  if (status.awaitingSites > 0 && status.readySites > 0)
    return `${base} (${status.readySites} of ${status.collectingSites} linked Sites synced)`
  return base
})

const resolvedEmptyTitle = computed(() =>
  !searchQuery.value.trim() && status.readySites === 0 && status.awaitingSites > 0
    ? 'Awaiting first Bing sync'
    : emptyTitle,
)

const resolvedEmptyDescription = computed(() => {
  if (searchQuery.value.trim())
    return `No ${itemLabel} match "${searchQuery.value.trim()}".`
  if (status.readySites === 0 && status.awaitingSites > 0)
    return 'Bing data appears here after your linked Sites finish their first Bing sync.'
  return emptyDescription
})
</script>

<template>
  <div class="space-y-3 tabular-nums">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="w-full sm:w-64">
        <UiInput
          :model-value="searchQuery"
          :placeholder="searchPlaceholder"
          :aria-label="searchPlaceholder"
          leading-icon="search"
          autocomplete="off"
          size="sm"
          :ui="{ base: 'min-h-11 sm:min-h-0 sm:h-8' }"
          @update:model-value="searchQuery = String($event ?? '')"
          @keydown.escape="onSearchEscape"
        >
          <template #trailing>
            <UiButton
              v-if="searchQuery !== ''"
              purpose="quiet"
              icon="close"
              size="xs"
              aria-label="Clear search"
              class="min-h-11 min-w-11 sm:min-h-0 sm:min-w-0"
              @click="searchQuery = ''"
            />
          </template>
        </UiInput>
      </div>

      <p v-if="!status.isInitialLoading && !status.allFailed" class="text-sm text-muted">
        {{ countSummary }}
      </p>
    </div>

    <UiSummaryStrip
      v-if="status.failedSites.length > 0 && !status.allFailed"
      status="warning"
      :title="failedSummary"
    >
      <template #meta>
        <UiButton size="xs" purpose="secondary" @click="emit('retryFailed')">
          Retry loading
        </UiButton>
      </template>
    </UiSummaryStrip>

    <UiSummaryStrip
      v-if="status.loadingSites === 0 && !status.allFailed && status.awaitingSites > 0 && status.readySites > 0"
      status="info"
      :title="awaitingSummary"
    />

    <UiAlert
      v-if="status.allFailed"
      :animated="false"
      status="error"
      :title="`Could not load Bing ${itemLabel}`"
      description="Request Indexing could not load Bing data for your linked Sites. Retry loading to try again."
    >
      <template #action>
        <UiButton size="xs" purpose="secondary" @click="emit('retryAll')">
          Retry loading
        </UiButton>
      </template>
    </UiAlert>

    <UiTableShell
      v-else-if="status.isInitialLoading"
      :bordered="false"
      :label="tableLabel"
      loading
    >
      <template #head>
        <UiTableTh>{{ dimensionLabel }}</UiTableTh>
        <UiTableTh v-if="showSiteColumn" visible-from="sm">
          Site
        </UiTableTh>
        <UiTableTh numeric>
          Clicks
        </UiTableTh>
        <UiTableTh numeric visible-from="sm">
          Impressions
        </UiTableTh>
        <UiTableTh numeric visible-from="md">
          CTR
        </UiTableTh>
        <UiTableTh numeric visible-from="sm">
          Position
        </UiTableTh>
      </template>

      <tr v-for="i in 8" :key="i">
        <UiTableTd row-header>
          <UiSkeleton type="text" :base="160" :range="80" :index="i" />
        </UiTableTd>
        <UiTableTd v-if="showSiteColumn" visible-from="sm">
          <UiSkeleton type="text" :base="100" :range="40" :index="i + 1" />
        </UiTableTd>
        <UiTableTd numeric>
          <UiSkeleton type="text" :base="44" :range="16" :index="i + 2" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <UiSkeleton type="text" :base="56" :range="20" :index="i + 3" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="md">
          <UiSkeleton type="text" :base="36" :range="10" :index="i + 4" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <UiSkeleton type="text" :base="32" :range="10" :index="i + 5" class="ml-auto" />
        </UiTableTd>
      </tr>
    </UiTableShell>

    <UiEmptyState
      v-else-if="sortedRows.length === 0"
      :animated="false"
      :icon="emptyIcon"
      :title="resolvedEmptyTitle"
      :description="resolvedEmptyDescription"
    >
      <UiButton v-if="searchQuery.trim()" size="sm" purpose="secondary" @click="searchQuery = ''">
        Clear search
      </UiButton>
    </UiEmptyState>

    <template v-else>
      <UiTableShell
        :bordered="false"
        row-hover
        :label="tableLabel"
        :loading="status.isRefreshing"
      >
        <template #head>
          <UiTableTh
            sortable
            :sort-direction="sortDirFor('label')"
            :aria-label="`Sort by ${dimensionLabel.toLowerCase()}`"
            @sort="onSort('label')"
          >
            {{ dimensionLabel }}
          </UiTableTh>
          <UiTableTh
            v-if="showSiteColumn"
            sortable
            visible-from="sm"
            :sort-direction="sortDirFor('site')"
            aria-label="Sort by Site"
            @sort="onSort('site')"
          >
            Site
          </UiTableTh>
          <UiTableTh
            numeric
            sortable
            :sort-direction="sortDirFor('clicks')"
            aria-label="Sort by clicks"
            @sort="onSort('clicks')"
          >
            Clicks
          </UiTableTh>
          <UiTableTh
            numeric
            sortable
            visible-from="sm"
            :sort-direction="sortDirFor('impressions')"
            aria-label="Sort by impressions"
            @sort="onSort('impressions')"
          >
            Impressions
          </UiTableTh>
          <UiTableTh
            numeric
            sortable
            visible-from="md"
            :sort-direction="sortDirFor('ctr')"
            aria-label="Sort by CTR"
            title="Clicks divided by impressions"
            @sort="onSort('ctr')"
          >
            CTR
          </UiTableTh>
          <UiTableTh
            numeric
            sortable
            visible-from="sm"
            :sort-direction="sortDirFor('position')"
            aria-label="Sort by average position"
            title="Average Bing Search position across reported impressions. Lower is better."
            @sort="onSort('position')"
          >
            Position
          </UiTableTh>
        </template>

        <tr v-for="item in visibleRows" :key="item.id">
          <UiTableTd row-header class="max-w-48 sm:max-w-56 lg:max-w-64 2xl:max-w-sm">
            <div v-if="item._tag === 'query'" class="flex min-w-0 flex-col">
              <NuxtLink
                :to="item.sitePath"
                :title="item.query"
                class="inline-flex min-h-11 max-w-full items-center text-sm font-medium text-default hover:text-primary focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0"
              >
                <span class="truncate">{{ item.query }}</span>
              </NuxtLink>
              <span v-if="showSiteColumn" class="truncate text-sm text-muted sm:hidden">
                {{ item.site.hostname }}
              </span>
            </div>

            <div v-else class="flex min-w-0 flex-col">
              <div class="flex min-w-0 items-center gap-1">
                <NuxtLink
                  :to="item.sitePath"
                  :title="item.page"
                  class="inline-flex min-h-11 min-w-0 flex-1 items-center font-mono text-sm text-default hover:text-primary focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0"
                >
                  <span class="truncate">{{ item.displayPath }}</span>
                </NuxtLink>
                <a
                  :href="item.page"
                  target="_blank"
                  rel="noopener"
                  aria-label="Open page in a new tab"
                  class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-sm text-dimmed hover:text-default focus-visible:outline-2 focus-visible:outline-primary sm:size-6 sm:min-h-0 sm:min-w-0"
                >
                  <UiIcon name="external" class="size-3.5" aria-hidden="true" />
                </a>
              </div>
              <span v-if="showSiteColumn" class="truncate text-sm text-muted sm:hidden">
                {{ item.site.hostname }}
              </span>
            </div>
          </UiTableTd>

          <UiTableTd v-if="showSiteColumn" visible-from="sm" class="max-w-44">
            <NuxtLink
              :to="item.sitePath"
              class="inline-flex min-h-11 max-w-full items-center gap-2 rounded text-sm text-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0"
            >
              <UiFavicon :domain="item.site.hostname" :size="16" decorative class="shrink-0" />
              <span class="truncate">{{ item.site.hostname }}</span>
            </NuxtLink>
          </UiTableTd>

          <UiTableTd numeric no-padding class="min-w-24 px-2 sm:min-w-36">
            <UiBarCell
              :percent="maxClicks > 0 ? (item.clicks / maxClicks) * 100 : 0"
              :bar-class="gscMetricColors.clicks.bg"
              class="justify-end"
            >
              <span class="relative z-10 inline-flex items-baseline justify-end font-mono text-sm">
                <span class="font-medium text-highlighted">{{ formatNumber(item.clicks) }}</span>
              </span>
            </UiBarCell>
          </UiTableTd>

          <UiTableTd numeric visible-from="sm" class="font-mono text-sm text-muted">
            {{ formatNumber(item.impressions) }}
          </UiTableTd>

          <UiTableTd numeric visible-from="md">
            <div class="flex justify-end">
              <UiCtrMetric
                v-if="item.ctr != null && item.impressions > 0"
                :value="item.ctr"
                :position="item.position"
                :impressions="item.impressions"
                source="bing"
              />
              <span v-else class="font-mono text-sm text-dimmed">—</span>
            </div>
          </UiTableTd>

          <UiTableTd numeric visible-from="sm">
            <div class="flex justify-end">
              <UiPositionMetric
                v-if="item.position != null"
                :key="`${item.id}:${item.position}`"
                :value="item.position"
                :impressions="item.impressions"
                source="bing"
              />
              <span v-else class="font-mono text-sm text-dimmed">—</span>
            </div>
          </UiTableTd>
        </tr>
      </UiTableShell>

      <div v-if="remainingCount > 0" class="flex flex-col items-center gap-2 pt-1">
        <p class="text-sm text-muted">
          Showing {{ formatNumber(visibleRows.length) }} of {{ formatNumber(sortedRows.length) }} {{ itemLabel }}
        </p>
        <UiButton size="sm" purpose="secondary" @click="showMore">
          Show more {{ itemLabel }}
        </UiButton>
      </div>
    </template>
  </div>
</template>
