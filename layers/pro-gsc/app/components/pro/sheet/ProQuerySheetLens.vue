<script setup lang="ts">
import type { MetricsRowItem } from '@nuxtseo/design-system/app/components/data/UiMetricsRow.vue'
import type { EntityRef } from '@nuxtseo/design-system/app/shared/entity-ref'
import type { GscdumpDataRow } from '#layers/pro-gsc/shared/gscdump-api'
import { formatNumber, getPath } from '@nuxtseo/design-system/app/composables/formatting'
import { listSheetQueue, useEntitySheet } from '@nuxtseo/design-system/app/composables/useEntitySheet'
import { pageEntityKey } from '@nuxtseo/design-system/app/shared/entity-ref'
import { computed } from 'vue'
import { UiDataList, UiMetricsRow, UiSectionHeader, UiSheetLens } from '#components'
import { useRoute, useSite, useSitePeriod } from '#imports'
import { useProGscdumpDates, useProGscdumpTableData } from '#layers/pro-gsc/app/composables/useProGscdump'
import { useProGscFilters } from '#layers/pro-gsc/app/composables/useProGscFilters'

const { entity } = defineProps<{
  entity: EntityRef
}>()

const route = useRoute()
const sheet = useEntitySheet()
const { gscdumpSiteId } = useSite()
const { period } = useSitePeriod()
const { stableData, compareMode } = useProGscFilters()

const dimension = computed(() => route.query.rawQuery === '1' ? 'query' as const : 'queryCanonical' as const)

const {
  data: queryDates,
  status: queryDatesStatus,
  error: queryDatesError,
  refresh: refreshQueryDates,
} = useProGscdumpDates(
  computed(() => gscdumpSiteId.value ?? ''),
  period,
  {
    stableData,
    compareMode,
    filter: computed(() => ({ column: dimension.value, value: entity.key })),
  },
)

const metrics = computed<MetricsRowItem[]>(() => {
  const totals = queryDates.value?.period
  if (!totals)
    return []
  return [
    { label: 'Clicks', value: formatNumber(totals.clicks) },
    { label: 'Impressions', value: formatNumber(totals.impressions) },
    { label: 'CTR', value: totals.impressions > 0 ? `${(totals.ctr * 100).toFixed(1)}%` : '—' },
    { label: 'Avg position', value: totals.position > 0 ? totals.position.toFixed(1) : '—' },
  ]
})

const { rows: pageRows, isLoading: pagesLoading } = useProGscdumpTableData<GscdumpDataRow>({
  siteId: computed(() => gscdumpSiteId.value ?? undefined),
  dimension: 'page',
  period,
  stableData,
  compareMode,
  facets: computed(() => [{ column: dimension.value, op: 'eq' as const, value: entity.key }]),
  pageSize: 10,
  loadMore: false,
  defaultSort: { column: 'clicks', direction: 'desc' },
})

interface RankingPageItem {
  page: string
  path: string
  clicks: number
  impressions: number
  position: number
}

const rankingPages = computed<RankingPageItem[]>(() => pageRows.value
  .filter(row => typeof row.page === 'string' && row.page.length > 0)
  .map(row => ({
    page: row.page as string,
    path: getPath(row.page as string),
    clicks: Number(row.clicks) || 0,
    impressions: Number(row.impressions) || 0,
    position: Number(row.position) || 0,
  })))

function drillPage(url: string) {
  const refs = rankingPages.value.map(item => ({ kind: 'page' as const, key: pageEntityKey(item.page) }))
  void sheet.drill({ kind: 'page', key: pageEntityKey(url) }, {
    queue: listSheetQueue(`query-pages:${entity.key}`, 'page', refs),
  })
}

const lensState = computed(() => {
  if (queryDatesError.value && !queryDates.value)
    return 'error' as const
  if (!queryDates.value && gscdumpSiteId.value && queryDatesStatus.value === 'pending')
    return 'loading' as const
  return 'ready' as const
})
</script>

<template>
  <UiSheetLens :state="lensState" :error="queryDatesError" @retry="refreshQueryDates">
    <section class="space-y-4">
      <UiSectionHeader title="Search Console" class="mb-0" />
      <UiMetricsRow v-if="metrics.length" :items="metrics" size="md" />
      <p v-else class="text-sm text-muted">
        No Search Console clicks or impressions recorded for this query in the selected period.
      </p>
    </section>

    <section class="space-y-3 border-t border-default pt-5">
      <UiDataList
        title="Ranking pages"
        :items="rankingPages"
        :loading="pagesLoading && !rankingPages.length"
        empty-text="No pages ranked for this query in the selected period."
        header-class="px-0"
      >
        <template #default="{ item }: { item: RankingPageItem }">
          <button
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded text-left text-sm text-default transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-0"
            :title="item.page"
            @click="drillPage(item.page)"
          >
            <span class="min-w-0 truncate font-medium">{{ item.path }}</span>
            <span class="shrink-0 text-xs text-muted tabular-nums">
              {{ formatNumber(item.clicks) }} clicks · {{ formatNumber(item.impressions) }} impr
            </span>
          </button>
        </template>
      </UiDataList>
    </section>
  </UiSheetLens>
</template>
