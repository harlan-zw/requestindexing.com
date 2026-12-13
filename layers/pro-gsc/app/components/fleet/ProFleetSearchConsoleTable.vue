<script setup lang="ts">
import type {
  FleetGscMetricKey,
  FleetGscSortKey,
  FleetSiteScoreboardRow,
  FleetSortDirection,
} from '../../../shared/fleet-search-console'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber } from '@nuxtseo/design-system/app/composables/formatting'
import { nextFleetSortState, sortFleetSiteRows } from '../../../shared/fleet-search-console'

const {
  rows,
  loading = false,
  primaryMetric = 'clicks',
  selectedSiteId = null,
} = defineProps<{
  rows: readonly FleetSiteScoreboardRow[]
  loading?: boolean
  primaryMetric?: FleetGscMetricKey
  selectedSiteId?: string | null
}>()

const emit = defineEmits<{
  retry: [siteId: string]
  select: [siteId: string]
}>()

const sortState = ref<{ key: FleetGscSortKey, direction: FleetSortDirection }>({
  key: 'clicks',
  direction: 'desc',
})

function onSort(key: FleetGscSortKey) {
  sortState.value = nextFleetSortState(sortState.value, key)
}

function sortDirFor(key: FleetGscSortKey): FleetSortDirection | false {
  return sortState.value.key === key ? sortState.value.direction : false
}

const sortedRows = computed(() => sortFleetSiteRows(rows, sortState.value.key, sortState.value.direction))

function formatCell(metric: FleetGscMetricKey, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value))
    return '-'
  if (metric === 'ctr')
    return `${(value * 100).toFixed(1)}%`
  if (metric === 'position')
    return value.toFixed(1)
  return formatNumber(value)
}

function usesSyncDot(row: FleetSiteScoreboardRow): boolean {
  return row.status === 'error'
    || row.freshness._tag === 'permission-lost'
    || row.freshness._tag === 'syncing'
}

function syncDotStatus(row: FleetSiteScoreboardRow): 'error' | 'syncing' | 'pending' {
  if (row.status === 'error' || row.freshness._tag === 'permission-lost')
    return 'error'
  if (row.freshness._tag === 'syncing')
    return 'syncing'
  return 'pending'
}

function freshnessTooltip(row: FleetSiteScoreboardRow): string {
  if (row.status === 'error')
    return `Could not load Search Console data for ${row.site.hostname}`
  if (row.freshness._tag === 'permission-lost')
    return `Access lost for ${row.site.hostname}`
  if (row.freshness._tag === 'reauth-required')
    return `Search Console sync stopped for ${row.site.hostname}. Reconnect Google.`
  if (row.freshness._tag === 'syncing')
    return `${row.freshness.label} ${row.site.hostname}`
  if (row.freshness._tag === 'synced')
    return `Synced through ${row.freshness.label}`
  return row.freshness.label
}

function siteSearchConsolePath(siteId: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console`
}
</script>

<template>
  <UiTableShell
    :bordered="false"
    row-hover
    label="Search Console performance by Site"
    :loading="loading"
  >
    <template #head>
      <UiTableTh
        sortable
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
        title="Impression-weighted average ranking position. Lower is better."
        @sort="onSort('position')"
      >
        Position
      </UiTableTh>
      <UiTableTh align="right" visible-from="md">
        Trend
      </UiTableTh>
    </template>

    <tr
      v-for="(row, rowIndex) in sortedRows"
      :key="row.site.id"
      class="transition-opacity duration-150"
      :class="[
        selectedSiteId && selectedSiteId !== row.site.id ? 'opacity-45' : '',
        row.status === 'ready' ? 'cursor-pointer' : '',
      ]"
      @click="row.status === 'ready' && emit('select', row.site.id)"
    >
      <UiTableTd row-header class="max-w-44 font-medium sm:max-w-none">
        <div class="flex min-w-0 items-center gap-2.5">
          <UiFavicon :domain="row.site.hostname" :size="16" decorative class="shrink-0" />
          <NuxtLink
            :to="siteSearchConsolePath(row.site.id)"
            class="inline-flex min-h-11 min-w-0 items-center truncate text-sm text-default hover:text-primary focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0"
            @click.stop
          >
            {{ row.site.hostname }}
          </NuxtLink>
          <UiTooltip :text="freshnessTooltip(row)" trigger-as="span">
            <UiSyncDot
              v-if="usesSyncDot(row)"
              :status="syncDotStatus(row)"
              size="1.5"
            />
            <span
              v-else
              class="inline-block size-1.5 shrink-0 rounded-full"
              :class="row.freshness.tone === 'warning' ? 'bg-warning' : 'bg-accented'"
              role="img"
              :aria-label="freshnessTooltip(row)"
            />
          </UiTooltip>
        </div>
      </UiTableTd>

      <template v-if="row.status === 'loading'">
        <UiTableTd numeric>
          <UiSkeleton type="text" :base="44" :range="16" :index="rowIndex" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <UiSkeleton type="text" :base="52" :range="20" :index="rowIndex + 1" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="md">
          <UiSkeleton type="text" :base="32" :range="10" :index="rowIndex + 2" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <UiSkeleton type="text" :base="32" :range="10" :index="rowIndex + 3" class="ml-auto" />
        </UiTableTd>
        <UiTableTd align="right" visible-from="md">
          <UiSkeleton type="block" class="ml-auto h-5 w-[84px] rounded" />
        </UiTableTd>
      </template>

      <template v-else-if="row.status === 'error'">
        <UiTableTd numeric>
          <UiButton
            size="xs"
            purpose="secondary"
            :aria-label="`Retry loading ${row.site.hostname}`"
            @click.stop="emit('retry', row.site.id)"
          >
            Retry loading
          </UiButton>
        </UiTableTd>
        <UiTableTd visible-from="sm" />
        <UiTableTd visible-from="md" />
        <UiTableTd visible-from="sm" />
        <UiTableTd visible-from="md" />
      </template>

      <template v-else-if="row.status === 'empty'">
        <UiTableTd numeric>
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="md">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd align="right" visible-from="md">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
      </template>

      <template v-else>
        <UiTableTd numeric no-padding class="min-w-28 px-2 sm:min-w-44">
          <UiBarCell
            :percent="row.clicksSharePct ?? 0"
            :bar-class="gscMetricColors.clicks.bg"
            class="justify-end"
          >
            <span
              class="relative z-10 inline-flex items-baseline justify-end gap-1.5 font-mono text-sm"
              :title="row.clicksSharePct != null ? `${row.clicksSharePct}% of clicks across your Sites` : undefined"
            >
              <span class="font-medium text-highlighted">{{ formatCell('clicks', row.current?.clicks) }}</span>
              <UiTrend v-if="row.previous" :delta="row.deltas.clicks" :colored="false" size="2xs" />
            </span>
          </UiBarCell>
        </UiTableTd>

        <UiTableTd numeric visible-from="sm" class="font-mono text-sm text-muted">
          {{ formatCell('impressions', row.current?.impressions) }}
        </UiTableTd>

        <UiTableTd numeric visible-from="md">
          <div class="flex justify-end">
            <UiCtrMetric
              v-if="row.current?.ctr != null && (row.current?.impressions ?? 0) > 0"
              :value="row.current.ctr"
              :previous="row.previous?.ctr"
              :position="row.current.position"
              :impressions="row.current.impressions"
              :previous-impressions="row.previous?.impressions"
              source="gsc"
            />
            <span v-else class="font-mono text-sm text-dimmed">—</span>
          </div>
        </UiTableTd>

        <UiTableTd numeric visible-from="sm">
          <div class="flex justify-end">
            <UiPositionMetric
              v-if="row.current?.position != null"
              :value="row.current.position"
              :previous="row.previous?.position"
              :impressions="row.current.impressions"
              :previous-impressions="row.previous?.impressions"
              :series="row.sparkline.position.length > 1 ? row.sparkline.position : undefined"
              :previous-series="row.prevSparkline.position.length > 1 ? row.prevSparkline.position : undefined"
              source="gsc"
            />
            <span v-else class="font-mono text-sm text-dimmed">—</span>
          </div>
        </UiTableTd>

        <UiTableTd align="right" visible-from="md">
          <div class="flex justify-end">
            <UiSparkline
              v-if="row.sparkline[primaryMetric].length > 1"
              :data="row.sparkline[primaryMetric]"
              :previous-data="row.prevSparkline[primaryMetric].length > 1 ? row.prevSparkline[primaryMetric] : undefined"
              :inverted="primaryMetric === 'position'"
              :color="primaryMetric"
              :width="84"
              :height="24"
            />
            <span v-else class="font-mono text-sm text-dimmed">-</span>
          </div>
        </UiTableTd>
      </template>
    </tr>
  </UiTableShell>
</template>
