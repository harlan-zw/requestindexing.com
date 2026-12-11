<script setup lang="ts">
import type { BingSitemapViewV1 } from '@gscdump/contracts/v1/http'
import type {
  FleetBingIndexingMetricKey,
  FleetBingIndexingSiteRow,
  FleetBingIndexingSortKey,
} from '../../../shared/fleet-bing'
import type { FleetSortDirection } from '../../../shared/fleet-search-console'
import { gscMetricColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { formatNumber } from '@nuxtseo/design-system/app/composables/formatting'
import {
  nextFleetBingIndexingSortState,
  sortFleetBingIndexingSiteRows,
} from '../../../shared/fleet-bing'

const {
  rows,
  loading = false,
  primaryMetric = 'inIndex',
  selectedSiteId = null,
} = defineProps<{
  rows: readonly FleetBingIndexingSiteRow[]
  loading?: boolean
  primaryMetric?: FleetBingIndexingMetricKey
  selectedSiteId?: string | null
}>()

const emit = defineEmits<{
  retry: [siteId: string]
  select: [siteId: string]
}>()

const sortState = ref<{ key: FleetBingIndexingSortKey, direction: FleetSortDirection }>({
  key: 'inIndex',
  direction: 'desc',
})

function onSort(key: FleetBingIndexingSortKey) {
  sortState.value = nextFleetBingIndexingSortState(sortState.value, key)
}

function sortDirFor(key: FleetBingIndexingSortKey): FleetSortDirection | false {
  return sortState.value.key === key ? sortState.value.direction : false
}

const sortedRows = computed(() => sortFleetBingIndexingSiteRows(rows, sortState.value.key, sortState.value.direction))

function formatCount(value: number | null): string {
  return value == null ? '-' : formatNumber(value)
}

function sitemapLabel(sitemap: BingSitemapViewV1 | null): string {
  if (!sitemap)
    return '-'
  switch (sitemap._tag) {
    case 'submitted':
      return sitemap.sitemapCount === 1 ? '1 submitted' : `${sitemap.sitemapCount} submitted`
    case 'awaiting-bing':
      return 'Submitted'
    case 'missing':
      return 'Not submitted'
    default:
      return 'Not checked yet'
  }
}

function freshnessTooltip(row: FleetBingIndexingSiteRow): string {
  if (row.status === 'error')
    return `Could not load Bing crawl stats for ${row.site.hostname}`
  if (row.freshness._tag === 'synced')
    return `Collected through ${row.freshness.label}`
  return row.freshness.label
}

function siteBingCrawlPath(siteId: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}/webmaster-tools/crawl`
}
</script>

<template>
  <UiTableShell
    :bordered="false"
    row-hover
    label="Bing indexing by Site"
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
        :sort-direction="sortDirFor('inIndex')"
        aria-label="Sort by pages in Bing index"
        title="Latest daily count of pages reported in Bing index."
        @sort="onSort('inIndex')"
      >
        In index
      </UiTableTh>
      <UiTableTh
        numeric
        sortable
        visible-from="sm"
        :sort-direction="sortDirFor('crawledPages')"
        aria-label="Sort by crawled pages in the last 7 days"
        title="Pages Bing crawled over the last 7 reported days."
        @sort="onSort('crawledPages')"
      >
        Crawled (7d)
      </UiTableTh>
      <UiTableTh
        numeric
        sortable
        visible-from="sm"
        :sort-direction="sortDirFor('crawlErrors')"
        aria-label="Sort by crawl errors in the last 7 days"
        title="Crawl errors Bing reported over the last 7 reported days."
        @sort="onSort('crawlErrors')"
      >
        Errors (7d)
      </UiTableTh>
      <UiTableTh
        numeric
        sortable
        visible-from="lg"
        :sort-direction="sortDirFor('blockedByRobotsTxt')"
        aria-label="Sort by pages blocked by robots.txt"
        @sort="onSort('blockedByRobotsTxt')"
      >
        Blocked
      </UiTableTh>
      <UiTableTh
        sortable
        visible-from="md"
        :sort-direction="sortDirFor('sitemap')"
        aria-label="Sort by Bing Sitemap status"
        @sort="onSort('sitemap')"
      >
        Sitemap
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
            :to="siteBingCrawlPath(row.site.id)"
            class="inline-flex min-h-11 min-w-0 items-center truncate text-sm text-default hover:text-primary focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0"
            @click.stop
          >
            {{ row.site.hostname }}
          </NuxtLink>
          <UiTooltip :text="freshnessTooltip(row)" trigger-as="span">
            <UiSyncDot v-if="row.status === 'error'" status="error" size="1.5" />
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
          <UiSkeleton type="text" :base="44" :range="16" :index="rowIndex + 1" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <UiSkeleton type="text" :base="28" :range="10" :index="rowIndex + 2" class="ml-auto" />
        </UiTableTd>
        <UiTableTd numeric visible-from="lg">
          <UiSkeleton type="text" :base="28" :range="10" :index="rowIndex + 3" class="ml-auto" />
        </UiTableTd>
        <UiTableTd visible-from="md">
          <UiSkeleton type="text" :base="72" :range="20" :index="rowIndex + 4" />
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
        <UiTableTd visible-from="sm" />
        <UiTableTd visible-from="lg" />
        <UiTableTd visible-from="md" />
        <UiTableTd visible-from="md" />
      </template>

      <template v-else-if="row.status === 'unlinked' && row.setup">
        <UiTableTd numeric>
          <NuxtLink
            :to="row.setup.to"
            class="inline-flex min-h-11 items-center whitespace-nowrap rounded border px-2.5 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary sm:min-h-0 sm:py-0.5 md:hidden"
            :class="row.setup.tone === 'warning'
              ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
              : 'border-(--ui-border-control) bg-default text-default hover:border-accented'"
            @click.stop
          >
            {{ row.setup.verb }}
          </NuxtLink>
          <span class="hidden font-mono text-sm text-dimmed md:inline">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="lg">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd visible-from="md">
          <span class="text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd align="right" visible-from="md">
          <NuxtLink
            :to="row.setup.to"
            class="inline-flex items-center rounded border px-2.5 py-0.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary"
            :class="row.setup.tone === 'warning'
              ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
              : 'border-(--ui-border-control) bg-default text-default hover:border-accented'"
            @click.stop
          >
            {{ row.setup.verb }}
          </NuxtLink>
        </UiTableTd>
      </template>

      <template v-else-if="row.status === 'empty'">
        <UiTableTd numeric>
          <span class="text-sm text-muted md:hidden">Awaiting sync</span>
          <span class="hidden font-mono text-sm text-dimmed md:inline">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="sm">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd numeric visible-from="lg">
          <span class="font-mono text-sm text-dimmed">-</span>
        </UiTableTd>
        <UiTableTd visible-from="md" class="text-sm text-muted">
          {{ sitemapLabel(row.sitemap) }}
        </UiTableTd>
        <UiTableTd align="right" visible-from="md">
          <span class="text-sm text-muted">Awaiting sync</span>
        </UiTableTd>
      </template>

      <template v-else>
        <UiTableTd numeric no-padding class="min-w-28 px-2 sm:min-w-44">
          <UiBarCell
            :percent="row.inIndexSharePct ?? 0"
            :bar-class="gscMetricColors.clicks.bg"
            class="justify-end"
          >
            <span
              class="relative z-10 inline-flex items-baseline justify-end gap-1.5 font-mono text-sm"
              :title="row.inIndexSharePct != null ? `${row.inIndexSharePct}% of Bing indexed pages across your Sites` : undefined"
            >
              <span class="font-medium text-highlighted">{{ formatCount(row.inIndex) }}</span>
              <UiTrend
                v-if="row.inIndexChange7d != null && row.inIndexChange7d !== 0"
                :value="row.inIndexChange7d"
                show-sign
                :colored="false"
                size="2xs"
                :formatter="formatNumber"
                note="Change over the last 7 days"
              />
            </span>
          </UiBarCell>
        </UiTableTd>

        <UiTableTd
          numeric
          visible-from="sm"
          class="font-mono text-sm text-muted"
          :title="row.crawlWindowDays != null && row.crawlWindowDays < 7 ? `Summed across ${row.crawlWindowDays} reported ${row.crawlWindowDays === 1 ? 'day' : 'days'} in the last 7 days` : undefined"
        >
          {{ formatCount(row.crawledPages7d) }}<span v-if="row.crawlWindowDays != null && row.crawlWindowDays < 7" class="ml-1 text-dimmed">({{ row.crawlWindowDays }}d)</span>
        </UiTableTd>

        <UiTableTd
          numeric
          visible-from="sm"
          class="font-mono text-sm"
          :title="row.crawlWindowDays != null && row.crawlWindowDays < 7 ? `Summed across ${row.crawlWindowDays} reported ${row.crawlWindowDays === 1 ? 'day' : 'days'} in the last 7 days` : undefined"
        >
          <span :class="(row.crawlErrors7d ?? 0) > 0 ? 'text-warning font-medium' : 'text-muted'">
            {{ formatCount(row.crawlErrors7d) }}
          </span><span v-if="row.crawlWindowDays != null && row.crawlWindowDays < 7" class="ml-1 text-dimmed">({{ row.crawlWindowDays }}d)</span>
        </UiTableTd>

        <UiTableTd numeric visible-from="lg" class="font-mono text-sm">
          <span :class="(row.blockedByRobotsTxt ?? 0) > 0 ? 'text-warning' : 'text-muted'">
            {{ formatCount(row.blockedByRobotsTxt) }}
          </span>
        </UiTableTd>

        <UiTableTd visible-from="md" class="text-sm">
          <span :class="row.sitemap?._tag === 'missing' ? 'text-warning' : 'text-muted'">
            {{ sitemapLabel(row.sitemap) }}
          </span>
        </UiTableTd>

        <UiTableTd align="right" visible-from="md">
          <div class="flex justify-end">
            <UiSparkline
              v-if="row.sparkline[primaryMetric].length > 1"
              :data="row.sparkline[primaryMetric]"
              color="neutral"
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
