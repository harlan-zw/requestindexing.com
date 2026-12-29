<script setup lang="ts">
import type { FactItem } from '@nuxtseo/design-system/app/components/data/UiFactsGrid.vue'
import type { MetricsRowItem } from '@nuxtseo/design-system/app/components/data/UiMetricsRow.vue'
import type { EntityRef } from '@nuxtseo/design-system/app/shared/entity-ref'
import type { IndexingSite } from '@nuxtseo/pro-indexing/shared/source'
import type { StoredInvestigationRecord } from '#layers/pro-gsc/shared/entity-sheet-route'
import type { GscdumpDataRow, GscdumpIndexingUrl } from '#layers/pro-gsc/shared/gscdump-api'
import { gscConsoleUrl } from '@gscdump/sdk/gsc-console-url'
import { formatNumber, formatTimeAgo } from '@nuxtseo/design-system/app/composables/formatting'
import { listSheetQueue, useEntitySheet } from '@nuxtseo/design-system/app/composables/useEntitySheet'
import { pageEntityUrl } from '@nuxtseo/design-system/app/shared/entity-ref'
import { useProIndexingCopy } from '@nuxtseo/pro-indexing/app/composables/useProIndexingCopy'
import { coverageStateLabel } from '@nuxtseo/pro-indexing/shared/copy'
import { withQuery } from 'ufo'
import { computed, ref, watch } from 'vue'
import {
  IndexingCrawlPipeline,
  IndexingSubmissionTimeline,
  UiButton,
  UiDataList,
  UiFactsGrid,
  UiMetricsRow,
  UiSectionHeader,
  UiSelect,
  UiSheetLens,
  UiSkeleton,
  UTextarea,
} from '#components'
import { useAsyncData, useCaller, useProFetch, useSite, useSitePeriod, useTeamPolicy, useToast } from '#imports'
import { investigationStatusConfig } from '#layers/indexing/app/utils/indexing-issues'
import {
  useProGscdumpDates,
  useProGscdumpIndexingUrls,
  useProGscdumpInspectUrls,
  useProGscdumpTableData,
} from '#layers/pro-gsc/app/composables/useProGscdump'
import { useProGscFilters } from '#layers/pro-gsc/app/composables/useProGscFilters'
import {
  findMatchingInvestigation,
  matchExactInspectionUrl,
  resolveInvestigationIssueType,
} from '#layers/pro-gsc/shared/entity-sheet-route'

const { entity } = defineProps<{
  entity: EntityRef
}>()

const sheet = useEntitySheet()
const toast = useToast()
const proFetch = useProFetch()
const { siteId, siteName, site, gscdumpSiteId } = useSite()
const { period } = useSitePeriod()
const { stableData, compareMode } = useProGscFilters()
const { isAdmin } = useCaller()
const teamPolicy = useTeamPolicy(() => site.value?.teamId)
const canWrite = computed(() => isAdmin.value || teamPolicy.can('write-data'))
const copy = useProIndexingCopy().urls

const pageUrl = computed(() => pageEntityUrl(entity.key, site.value?.url))
const indexingSite = computed<IndexingSite | null>(() => siteId.value
  ? {
      id: siteId.value,
      ref: siteId.value,
      label: siteName.value,
      url: site.value?.url ?? null,
      dataId: gscdumpSiteId.value ?? null,
    }
  : null)

// 1. Saved Google URL Inspection verdict & coverage details
const inspectionParams = computed(() => ({
  search: pageUrl.value,
  limit: 500,
  offset: 0,
}))
const {
  data: inspectionList,
  status: inspectionStatus,
  error: inspectionError,
  refresh: refreshInspection,
} = useProGscdumpIndexingUrls(
  computed(() => gscdumpSiteId.value ?? ''),
  inspectionParams,
  { searchDebounceMs: 0 },
)

const liveInspectionOverride = ref<Partial<GscdumpIndexingUrl> | null>(null)
watch(pageUrl, () => {
  liveInspectionOverride.value = null
})

const savedInspection = computed<GscdumpIndexingUrl | null>(() =>
  matchExactInspectionUrl(inspectionList.value?.urls ?? [], pageUrl.value),
)
const inspection = computed<GscdumpIndexingUrl | null>(() => {
  if (liveInspectionOverride.value) {
    return {
      ...(savedInspection.value ?? {
        url: pageUrl.value,
        verdict: null,
        coverageState: null,
        indexingState: null,
        robotsTxtState: null,
        pageFetchState: null,
        lastCrawlTime: null,
        lastCheckedAt: new Date().toISOString(),
      }),
      ...liveInspectionOverride.value,
    } as GscdumpIndexingUrl
  }
  return savedInspection.value
})

const inspectUrls = useProGscdumpInspectUrls()
const inspecting = ref(false)
async function recheckWithGoogle() {
  if (!gscdumpSiteId.value || !canWrite.value || inspecting.value)
    return
  inspecting.value = true
  try {
    const result = await inspectUrls(gscdumpSiteId.value, [pageUrl.value])
    if ('error' in result) {
      toast.add({
        title: 'URL Inspection unavailable',
        description: result.message || 'Try again later.',
        color: 'warning',
      })
      return
    }
    const row = result.results[0]
    if (row) {
      liveInspectionOverride.value = {
        url: row.url,
        verdict: row.verdict ?? null,
        coverageState: row.coverageState ?? null,
        indexingState: row.indexingState ?? null,
        robotsTxtState: row.robotsTxtState ?? null,
        pageFetchState: row.pageFetchState ?? null,
        lastCrawlTime: row.lastCrawlTime ?? null,
        googleCanonical: row.googleCanonical ?? null,
        userCanonical: row.userCanonical ?? null,
        lastCheckedAt: new Date().toISOString(),
      }
      toast.add({
        title: 'URL Inspection updated',
        description: row.coverageState || row.verdict || 'Saved the latest verdict from Google.',
        icon: 'check',
        color: 'success',
      })
      await refreshInspection()
    }
    else if (result.errors[0]) {
      toast.add({
        title: 'URL Inspection failed',
        description: result.errors[0].error,
        color: 'error',
      })
    }
  }
  catch (err: unknown) {
    toast.add({
      title: 'URL Inspection failed',
      description: err instanceof Error ? err.message : 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    inspecting.value = false
  }
}

type StepSeverity = 'success' | 'error' | 'warning' | 'neutral'
function stateSeverity(raw: string | null | undefined, successValues: string[]): StepSeverity {
  if (!raw || raw.includes('UNSPECIFIED') || raw === 'NEUTRAL')
    return 'neutral'
  return successValues.includes(raw) ? 'success' : 'error'
}
function humanize(raw: string | null | undefined, labels: Readonly<Record<string, string>>): string {
  if (!raw)
    return copy.noValue
  return labels[raw] || raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).replace(/\s(Unspecified|State)/gi, '').trim()
}

const verdictLabel = computed(() => {
  const raw = inspection.value?.verdict
  if (!raw)
    return 'Not checked'
  const labels: Record<string, string> = {
    PASS: 'Indexed',
    PARTIAL: 'Partial',
    FAIL: 'Not indexed',
    NEUTRAL: 'Not indexed',
  }
  return labels[raw] ?? raw
})

const inspectionLead = computed<string | null>(() => {
  const row = inspection.value
  if (!row)
    return null
  if (row.verdict !== 'PASS' && row.coverageState)
    return `Google reports "${coverageStateLabel(copy.coverageStates, row.coverageState) ?? row.coverageState}".`
  if (row.googleCanonical && row.userCanonical && row.googleCanonical !== row.userCanonical)
    return `Google selected ${row.googleCanonical} as canonical.`
  return null
})

const inspectionMetrics = computed<MetricsRowItem[]>(() => {
  const row = inspection.value
  if (!row)
    return [{ label: copy.stageVerdict, value: 'Not checked' }]
  return [
    { label: copy.stageVerdict, value: verdictLabel.value },
    { label: 'Checked', value: row.lastCheckedAt ? formatTimeAgo(row.lastCheckedAt) : copy.noValue },
    { label: 'Last crawl', value: row.lastCrawlTime ? formatTimeAgo(row.lastCrawlTime) : copy.noValue },
  ]
})

const pipelineSteps = computed(() => {
  const row = inspection.value
  if (!row)
    return []
  return [
    { label: copy.stageRobots, status: stateSeverity(row.robotsTxtState, ['ALLOWED']), value: humanize(row.robotsTxtState, copy.robotsTxtStates) },
    { label: copy.stageFetch, status: stateSeverity(row.pageFetchState, ['SUCCESSFUL']), value: humanize(row.pageFetchState, copy.pageFetchStates) },
    { label: copy.stageIndexing, status: stateSeverity(row.indexingState, ['INDEXING_ALLOWED']), value: humanize(row.indexingState, copy.indexingStates) },
  ]
})

const inspectionFacts = computed<FactItem[]>(() => {
  const row = inspection.value
  if (!row)
    return []
  const mismatch = Boolean(row.googleCanonical && row.userCanonical && row.googleCanonical !== row.userCanonical)
  const inSitemap = Array.isArray(row.sitemaps) ? row.sitemaps.length > 0 : null
  const items: Array<FactItem | null> = [
    row.coverageState
      ? { label: copy.columnCoverage, value: coverageStateLabel(copy.coverageStates, row.coverageState) ?? row.coverageState, span: true, wrap: true }
      : null,
    row.userCanonical
      ? { label: copy.detailCanonical, value: row.userCanonical, span: true, wrap: true }
      : null,
    mismatch
      ? { label: copy.detailGoogleCanonical, value: row.googleCanonical ?? '', status: 'warning', span: true, wrap: true }
      : null,
    inSitemap !== null
      ? { label: copy.columnInSitemap, value: inSitemap ? 'Yes' : 'No', status: inSitemap ? undefined : 'warning' }
      : null,
    row.crawlingUserAgent
      ? { label: copy.detailCrawler, value: copy.crawlers[row.crawlingUserAgent as keyof typeof copy.crawlers] ?? row.crawlingUserAgent }
      : null,
  ]
  return items.filter((item): item is FactItem => item !== null)
})

const searchConsoleInspectHref = computed(() => {
  const property = inspectionList.value?.meta?.siteUrl || site.value?.url
  if (!property || !pageUrl.value.startsWith('http'))
    return null
  return gscConsoleUrl({ siteLabel: property, resource: 'url-inspection', page: pageUrl.value })
})

// 2. Quick submit links (respecting GLOSSARY.md channels: IndexNow & Submit to Google)
const submitGoogleTo = computed(() =>
  siteId.value ? withQuery(`/pro/dashboard/sites/${siteId.value}/indexing/submit`, { url: pageUrl.value }) : null,
)
const submitIndexNowTo = computed(() =>
  siteId.value ? `/pro/dashboard/sites/${siteId.value}/indexing/indexnow` : null,
)

// 3. Search Console summary (clicks, impressions, CTR, position + top queries)
const { data: pageDates, status: pageDatesStatus } = useProGscdumpDates(
  computed(() => gscdumpSiteId.value ?? ''),
  period,
  {
    stableData,
    compareMode,
    filter: computed(() => ({ column: 'page' as const, value: pageUrl.value })),
  },
)

const gscSummaryMetrics = computed<MetricsRowItem[]>(() => {
  const totals = pageDates.value?.period
  if (!totals)
    return []
  return [
    { label: 'Clicks', value: formatNumber(totals.clicks) },
    { label: 'Impressions', value: formatNumber(totals.impressions) },
    { label: 'CTR', value: totals.impressions > 0 ? `${(totals.ctr * 100).toFixed(1)}%` : '—' },
    { label: 'Avg position', value: totals.position > 0 ? totals.position.toFixed(1) : '—' },
  ]
})

const { rows: topQueryRows, isLoading: topQueriesLoading } = useProGscdumpTableData<GscdumpDataRow>({
  siteId: computed(() => gscdumpSiteId.value ?? undefined),
  dimension: 'query',
  period,
  stableData,
  compareMode,
  facets: computed(() => [{ column: 'page' as const, op: 'eq' as const, value: pageUrl.value }]),
  pageSize: 6,
  loadMore: false,
  defaultSort: { column: 'clicks', direction: 'desc' },
})

interface TopQueryItem {
  query: string
  clicks: number
  impressions: number
  position: number
}

const topQueries = computed<TopQueryItem[]>(() => topQueryRows.value
  .filter(row => typeof row.query === 'string' && row.query.length > 0)
  .map(row => ({
    query: row.query as string,
    clicks: Number(row.clicks) || 0,
    impressions: Number(row.impressions) || 0,
    position: Number(row.position) || 0,
  })))

function drillQuery(query: string) {
  const refs = topQueries.value.map(item => ({ kind: 'query' as const, key: item.query }))
  void sheet.drill({ kind: 'query', key: query }, {
    query: { rawQuery: '1' },
    queue: listSheetQueue(`page-queries:${entity.key}`, 'query', refs),
  })
}

// 4. Local tracking status & note editor (`indexing_investigations` table)
// Per GLOSSARY.md, "Investigation" is never surfaced as a customer noun.
const {
  data: investigationsData,
  refresh: refreshInvestigations,
} = useAsyncData<{ investigations: StoredInvestigationRecord[] } | null>(
  computed(() => siteId.value ? `site-investigations:${siteId.value}` : 'site-investigations:none'),
  () => siteId.value
    ? proFetch<{ investigations: StoredInvestigationRecord[] }>(`/api/pro/sites/${siteId.value}/indexing/investigations`)
    : Promise.resolve(null),
  { server: false, lazy: true, dedupe: 'defer' },
)

const activeIssueType = computed(() => resolveInvestigationIssueType(inspection.value))
const currentRecord = computed(() =>
  findMatchingInvestigation(investigationsData.value?.investigations ?? [], pageUrl.value, activeIssueType.value),
)

const statusItems = Object.entries(investigationStatusConfig).map(([value, config]) => ({
  label: config.label,
  value,
  icon: config.icon,
}))

const draftStatus = ref<string>('investigated')
const draftNote = ref<string>('')
const savingStatus = ref(false)
const clearingStatus = ref(false)

watch([pageUrl, currentRecord], ([, record]) => {
  draftStatus.value = record?.status ?? 'investigated'
  draftNote.value = record?.note ?? ''
}, { immediate: true })

async function saveTrackingNote() {
  if (!siteId.value || !canWrite.value || savingStatus.value)
    return
  savingStatus.value = true
  try {
    await proFetch(`/api/pro/sites/${siteId.value}/indexing/investigations`, {
      method: 'POST',
      body: {
        url: pageUrl.value,
        issueType: currentRecord.value?.issueType ?? activeIssueType.value,
        investigated: true,
        status: draftStatus.value,
        note: draftNote.value.trim(),
      },
    })
    await refreshInvestigations()
    toast.add({
      title: 'Status saved',
      description: 'Your note for this URL is saved.',
      icon: 'check',
      color: 'success',
      duration: 2400,
    })
  }
  catch (err: unknown) {
    toast.add({
      title: 'Could not save status',
      description: err instanceof Error ? err.message : 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    savingStatus.value = false
  }
}

async function clearTrackingNote() {
  if (!siteId.value || !canWrite.value || !currentRecord.value || clearingStatus.value)
    return
  clearingStatus.value = true
  try {
    await proFetch(`/api/pro/sites/${siteId.value}/indexing/investigations`, {
      method: 'POST',
      body: {
        url: pageUrl.value,
        issueType: currentRecord.value.issueType,
        investigated: false,
      },
    })
    draftNote.value = ''
    await refreshInvestigations()
    toast.add({
      title: 'Status cleared',
      icon: 'check',
      color: 'success',
      duration: 2200,
    })
  }
  catch (err: unknown) {
    toast.add({
      title: 'Could not clear status',
      description: err instanceof Error ? err.message : 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    clearingStatus.value = false
  }
}

const lensState = computed(() => {
  if (inspectionError.value && !inspection.value)
    return 'error' as const
  if (!inspection.value && gscdumpSiteId.value && inspectionStatus.value === 'pending')
    return 'loading' as const
  return 'ready' as const
})
</script>

<template>
  <UiSheetLens :state="lensState" :error="inspectionError" :verdict="inspectionLead" @retry="refreshInspection">
    <!-- URL Inspection verdict & coverage -->
    <section class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <UiSectionHeader title="URL Inspection" class="mb-0" />
        <div class="flex flex-wrap items-center gap-1.5">
          <UiButton
            v-if="canWrite && gscdumpSiteId"
            size="xs"
            purpose="secondary"
            icon="refresh"
            :loading="inspecting"
            :disabled="inspecting"
            class="min-h-11 sm:min-h-0"
            @click="recheckWithGoogle"
          >
            Re-check with Google
          </UiButton>
          <UiButton
            v-if="searchConsoleInspectHref"
            :href="searchConsoleInspectHref"
            target="_blank"
            rel="noopener"
            size="xs"
            purpose="quiet"
            trailing-icon="external"
            class="min-h-11 sm:min-h-0"
          >
            Inspect in Search Console
          </UiButton>
        </div>
      </div>

      <UiMetricsRow :items="inspectionMetrics" size="md" />
      <IndexingCrawlPipeline v-if="pipelineSteps.length" variant="inline" :steps="pipelineSteps" />
      <UiFactsGrid v-if="inspectionFacts.length" :facts="inspectionFacts" :columns="2" readable-labels />
      <p v-else-if="!inspection" class="text-sm text-muted">
        No saved URL Inspection verdict exists for this exact URL yet.
      </p>
    </section>

    <!-- Submissions timeline & quick submit links -->
    <section class="space-y-3 border-t border-default pt-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <UiSectionHeader title="Submissions" class="mb-0" />
        <div class="flex flex-wrap items-center gap-1.5">
          <UiButton
            v-if="submitIndexNowTo"
            :to="submitIndexNowTo"
            size="xs"
            purpose="secondary"
            icon="send"
            class="min-h-11 sm:min-h-0"
          >
            Submit with IndexNow
          </UiButton>
          <UiButton
            v-if="submitGoogleTo"
            :to="submitGoogleTo"
            size="xs"
            purpose="quiet"
            icon="send"
            class="min-h-11 sm:min-h-0"
          >
            Submit to Google
          </UiButton>
        </div>
      </div>
      <IndexingSubmissionTimeline v-if="indexingSite" :site="indexingSite" :url="pageUrl" />
    </section>

    <!-- Search Console summary (clicks, impressions, CTR, position + top queries) -->
    <section v-if="gscdumpSiteId" class="space-y-4 border-t border-default pt-5">
      <UiSectionHeader title="Search Console" class="mb-0" />
      <UiSkeleton v-if="pageDatesStatus === 'pending' && !pageDates" type="block" class="h-16 w-full rounded-lg" />
      <UiMetricsRow v-else-if="gscSummaryMetrics.length" :items="gscSummaryMetrics" size="md" />
      <p v-else class="text-sm text-muted">
        No Search Console clicks or impressions recorded for this page in the selected period.
      </p>

      <UiDataList
        v-if="topQueries.length || topQueriesLoading"
        title="Top queries"
        :items="topQueries"
        :loading="topQueriesLoading && !topQueries.length"
        header-class="px-0"
      >
        <template #default="{ item }: { item: TopQueryItem }">
          <button
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded text-left text-sm text-default transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-0"
            @click="drillQuery(item.query)"
          >
            <span class="min-w-0 truncate font-medium">{{ item.query }}</span>
            <span class="shrink-0 text-xs text-muted tabular-nums">
              {{ formatNumber(item.clicks) }} clicks · {{ formatNumber(item.impressions) }} impr
            </span>
          </button>
        </template>
      </UiDataList>
    </section>

    <!-- Local status & notes (`indexing_investigations`) -->
    <section class="space-y-3 border-t border-default pt-5" data-testid="sheet-tracking-notes">
      <UiSectionHeader title="Status & notes" tooltip="Your Team's own status and notes for this URL. Never sent to Google." class="mb-0" />
      <template v-if="canWrite">
        <div class="flex flex-col gap-3">
          <UiSelect
            v-model="draftStatus"
            :items="statusItems"
            value-key="value"
            label-key="label"
            size="sm"
            aria-label="Tracking status"
            class="w-full sm:w-56"
          />
          <UTextarea
            v-model="draftNote"
            :rows="3"
            :maxlength="2000"
            placeholder="Add notes on what you checked or changed on this page..."
            aria-label="Tracking notes"
            class="w-full"
          />
          <div class="flex flex-wrap items-center gap-2">
            <UiButton
              size="xs"
              purpose="secondary"
              icon="check"
              :loading="savingStatus"
              :disabled="savingStatus"
              class="min-h-11 sm:min-h-0"
              @click="saveTrackingNote"
            >
              Save status
            </UiButton>
            <UiButton
              v-if="currentRecord"
              size="xs"
              purpose="quiet"
              :loading="clearingStatus"
              :disabled="clearingStatus"
              class="min-h-11 sm:min-h-0"
              @click="clearTrackingNote"
            >
              Clear status
            </UiButton>
          </div>
        </div>
      </template>
      <template v-else>
        <p v-if="currentRecord" class="text-sm text-default">
          <span class="font-medium">{{ investigationStatusConfig[currentRecord.status]?.label ?? currentRecord.status }}</span>
          <span v-if="currentRecord.note" class="block mt-1 text-muted">{{ currentRecord.note }}</span>
        </p>
        <p v-else class="text-sm text-muted">
          Your Team role allows viewing only.
        </p>
      </template>
    </section>
  </UiSheetLens>
</template>
