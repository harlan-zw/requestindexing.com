<script lang="ts" setup>
import type { TrafficJoinEvidence } from '#layers/indexing/app/utils/indexing-rejection-clusters'
import type { BreakdownInput } from '#layers/pro-gsc/shared/analytics-requests'
import { withQuery } from 'ufo'
import IndexingDormantPages from '#layers/indexing/app/internal/components/indexing/IndexingDormantPages.vue'
import IndexingRejectionClusters from '#layers/indexing/app/internal/components/indexing/IndexingRejectionClusters.vue'
import { REJECTION_ISSUE_TYPES } from '#layers/indexing/app/utils/indexing-rejection-clusters'
import ProSiteSourceHealthBanner from '#layers/pro-gsc/app/components/pro/ProSiteSourceHealthBanner.vue'
import { parseGscdumpError } from '#layers/pro-gsc/app/composables/_gscdump-error'
import { periodToDateRange } from '#layers/pro-gsc/app/composables/useGscPeriod'
import { useProGscdumpData, useProGscdumpIndexingDiagnostics, useProGscdumpIndexingUrls } from '#layers/pro-gsc/app/composables/useProGscdump'

/**
 * Indexing, Recovery. The page behind the quality-rejection verdict.
 *
 * Joins saved Google URL Inspection verdicts with Search Console page traffic
 * over the last 90 days (no crawler: `VISION.md`) to:
 * 1. Show refused URL buckets (`crawled_not_indexed`, `discovered_not_indexed`,
 *    `soft_404`) and traffic-joined route clusters with factual `prune` tags
 *    when complete traffic shows zero clicks and zero impressions.
 * 2. Highlight dormant indexed pages (`verdict === 'PASS'` with zero clicks and
 *    zero impressions over the window) so owners can review or consolidate them.
 */

definePageMeta({
  proTab: { feature: 'indexing', label: 'Recovery', icon: 'i-lucide-life-buoy', order: 10 },
  title: 'Recovery',
  icon: 'i-lucide-life-buoy',
})

const TRAFFIC_ROW_LIMIT = 2_500
const TRAFFIC_PERIOD = '90d' as const

const { siteId, site, gscdumpSiteId, hold, gscData, gscStatusError, isLifecycleSettled, refreshGscStatus } = useSite('Indexing recovery')
const engineSiteId = computed(() => hold?.value ? '' : gscdumpSiteId.value ?? '')

const {
  data: diagnostics,
  status,
  error: diagnosticsError,
  refresh: refreshDiagnostics,
} = useProGscdumpIndexingDiagnostics(engineSiteId)

// The clusters read the refused rows only, so the page never pulls the whole
// inventory to group three buckets. gscdump fills `issueType` only from the
// `issue` filter, so each bucket is its own read: one read without it returns
// every row with `issueType: null`, and the clusters would drop all of them.
const rejectionReads = REJECTION_ISSUE_TYPES.map(issue =>
  useProGscdumpIndexingUrls(engineSiteId, { limit: 200, status: 'not_indexed', issue }),
)
const urlsData = computed(() => {
  const loaded = rejectionReads.filter(read => read.data.value)
  return loaded.length ? { urls: loaded.flatMap(read => read.data.value?.urls ?? []) } : null
})
const urlsError = computed(() => rejectionReads.find(read => read.error.value)?.error.value ?? null)
const urlsStatus = computed(() => rejectionReads.some(read => read.status.value === 'pending')
  ? 'pending'
  : rejectionReads.every(read => read.status.value === 'idle') ? 'idle' : 'success')
function refreshUrls() {
  return Promise.all(rejectionReads.map(read => read.refresh()))
}

const REJECTION_LABELS: Record<typeof REJECTION_ISSUE_TYPES[number], string> = {
  crawled_not_indexed: 'Crawled, then refused',
  discovered_not_indexed: 'Found, never fetched',
  soft_404: 'Served as empty',
}

/**
 * The rejection buckets, in the order they explain each other. Only buckets
 * Search Console actually reports are rendered.
 */
const buckets = computed(() => {
  const issues = diagnostics.value?.issues ?? []
  return REJECTION_ISSUE_TYPES
    .map((type) => {
      const issue = issues.find(candidate => candidate.type === type)
      return issue && issue.count > 0
        ? { type, label: REJECTION_LABELS[type], count: issue.count }
        : null
    })
    .filter(bucket => bucket !== null)
})

const totalRejected = computed(() => buckets.value.reduce((sum, bucket) => sum + bucket.count, 0))

// A site with no Search Console link answers the diagnostics query with
// nothing, and an empty bucket list then reads as "Google is refusing no
// pages". That is a clean bill for a site nobody has checked, so the connect
// state is its own branch.
const isConnected = computed(() => Boolean(gscdumpSiteId.value))
const hasEvidence = computed(() => Boolean(diagnostics.value))
const inspectedCount = computed(() => diagnostics.value?.meta.inspectedCount ?? diagnostics.value?.summary.totalUrls ?? 0)
const indexedCount = computed(() => diagnostics.value?.summary.indexed ?? 0)
const clustersLoading = computed(() =>
  !urlsData.value && !urlsError.value && (urlsStatus.value === 'idle' || urlsStatus.value === 'pending'),
)

// Join Search Console page traffic over the last 90 days for both the
// quality rejection clusters and the Dormant pages section.
const trafficRange = computed(() => periodToDateRange(TRAFFIC_PERIOD, true))
const trafficWindow = computed(() => ({
  startDate: trafficRange.value.start,
  endDate: trafficRange.value.end,
  days: trafficRange.value.days,
}))
const trafficSiteId = computed(() =>
  engineSiteId.value && inspectedCount.value > 0 ? engineSiteId.value : '',
)
const trafficInput = computed<BreakdownInput>(() => ({
  searchType: 'web',
  dimension: 'page',
  range: trafficRange.value,
  comparisonRange: null,
  orderBy: { column: 'impressions', dir: 'desc' },
  rowLimit: TRAFFIC_ROW_LIMIT,
}))
const pageTraffic = useProGscdumpData(trafficSiteId, trafficInput)

// Only treat an empty or complete page-traffic response as full-window evidence
// when Search Console is synced, has active access, is fresh through the window
// end, and covers the requested window start.
const MAX_NEWEST_LAG_MS = 7 * 86_400_000
const hasVerifiedTrafficCoverage = computed(() => {
  const gsc = gscData?.value
  if (!gsc)
    return false
  if (gsc.syncStatus !== 'synced' || gsc.permissionLost)
    return false
  const scData = gsc.dataStates?.searchConsole?.data
  if (scData?._tag === 'held' && scData.freshUntil) {
    const freshUntilMs = Date.parse(scData.freshUntil)
    if (Number.isFinite(freshUntilMs) && freshUntilMs < Date.now())
      return false
  }
  if (typeof gsc.newestDate === 'string' && gsc.newestDate.length >= 10) {
    const newestMs = Date.parse(`${gsc.newestDate.slice(0, 10)}T00:00:00.000Z`)
    const rangeEndMs = Date.parse(`${trafficRange.value.end}T00:00:00.000Z`)
    if (Number.isFinite(newestMs) && Number.isFinite(rangeEndMs) && newestMs < rangeEndMs - MAX_NEWEST_LAG_MS)
      return false
  }
  if (gsc.isComplete)
    return true
  return typeof gsc.oldestDate === 'string'
    && gsc.oldestDate.length >= 10
    && gsc.oldestDate.slice(0, 10) <= trafficRange.value.start
})

const trafficEvidence = computed<TrafficJoinEvidence>(() => {
  const result = pageTraffic.data.value
  if (!result || pageTraffic.error.value)
    return { _tag: 'unavailable' }
  const rows = (result.rows ?? [])
    .filter((row): row is typeof row & { page: string } => typeof row.page === 'string' && row.page.length > 0)
    .map(row => ({
      page: row.page,
      clicks: Number(row.clicks ?? 0),
      impressions: Number(row.impressions ?? 0),
    }))
  const totalPages = typeof result.totalCount === 'number' ? result.totalCount : null
  if (!hasVerifiedTrafficCoverage.value) {
    return rows.length > 0
      ? { _tag: 'partial', reason: 'coverage_incomplete', rows, totalPages, windowDays: trafficWindow.value.days }
      : { _tag: 'unavailable' }
  }
  const truncated = totalPages !== null
    ? totalPages > rows.length
    : rows.length >= TRAFFIC_ROW_LIMIT
  if (truncated) {
    return {
      _tag: 'partial',
      reason: 'row_limit',
      rows,
      totalPages,
      windowDays: trafficWindow.value.days,
    }
  }
  return {
    _tag: 'complete',
    rows,
    totalPages: totalPages ?? rows.length,
    windowDays: trafficWindow.value.days,
  }
})

// Indexed URLs (`verdict === 'PASS'`) for the Dormant pages section.
const indexedReadSiteId = computed(() =>
  engineSiteId.value && indexedCount.value > 0 ? engineSiteId.value : '',
)
const indexedUrlsRead = useProGscdumpIndexingUrls(indexedReadSiteId, { limit: 200, status: 'indexed' })

const trafficProvisioning = computed(() => {
  if (!pageTraffic.error.value)
    return false
  return parseGscdumpError(pageTraffic.error.value).code === 'PROVISIONING'
})

const dormantLoading = computed(() =>
  Boolean(indexedReadSiteId.value)
  && (
    (!indexedUrlsRead.data.value && !indexedUrlsRead.error.value && (indexedUrlsRead.status.value === 'idle' || indexedUrlsRead.status.value === 'pending'))
    || (!pageTraffic.data.value && !pageTraffic.error.value && (pageTraffic.pending.value || pageTraffic.status?.value === 'idle' || pageTraffic.status?.value === 'pending'))
  ),
)
const dormantFailed = computed(() =>
  Boolean(indexedUrlsRead.error.value && !indexedUrlsRead.data.value)
  || Boolean(pageTraffic.error.value && !pageTraffic.data.value && !trafficProvisioning.value),
)
function refreshDormant() {
  return Promise.all([indexedUrlsRead.refresh(), pageTraffic.refresh()])
}
function refreshRecovery() {
  void refreshGscStatus?.()
  void refreshDiagnostics()
  void refreshUrls()
  void refreshDormant()
}

const recoveryReturnTo = computed(() => `/pro/dashboard/sites/${siteId.value}/indexing/recovery`)
const urlsRoute = computed(() => `/pro/dashboard/sites/${siteId.value}/indexing/urls`)
function bucketTo(issueType: string): string {
  return withQuery(urlsRoute.value, { issue: issueType })
}
</script>

<template>
  <ProPageStates>
    <ProPageZone tier="primary" first>
      <ProSiteSourceHealthBanner
        source="indexing"
        :site-id="siteId"
        :site="site ?? null"
        :gscdump-site-id="gscdumpSiteId ?? null"
        :gsc-data="gscData ?? null"
        :gsc-status-error="Boolean(gscStatusError)"
        :is-lifecycle-settled="isLifecycleSettled ?? true"
        :hold="hold ?? null"
        :return-to="recoveryReturnTo"
        :suppress="['unlinked', 'empty', 'waiting', 'read_failed']"
        class="mb-4"
        @refresh="refreshRecovery"
      />

      <UiEmptyState
        v-if="!isConnected"
        icon="link"
        title="Connect Search Console to see refused pages"
        description="Recovery reads the crawled-not-indexed, discovered-not-indexed, and soft-404 buckets from Search Console."
      >
        <ConnectSearchConsoleButton />
      </UiEmptyState>

      <!-- Held Sites render the neutral Held gate above and skip engine reads. -->
      <template v-else-if="hold" />

      <UiAlert
        v-else-if="diagnosticsError && !hasEvidence"
        status="error"
        title="The refusal counts could not load"
        description="Retry to read the Search Console diagnosis again."
      >
        <template #action>
          <UiButton purpose="secondary" size="xs" class="min-h-11 sm:min-h-0" @click="refreshDiagnostics()">
            Retry
          </UiButton>
        </template>
      </UiAlert>

      <UiAlert
        v-else-if="hasEvidence && status === 'success' && inspectedCount === 0"
        status="info"
        title="No URL Inspection results yet"
        description="Recovery needs inspected URLs to show refusal reasons. Open URLs to check the inspection status."
      >
        <template #action>
          <UiButton purpose="secondary" :to="urlsRoute">
            View URLs
          </UiButton>
        </template>
      </UiAlert>

      <div v-else-if="hasEvidence && status === 'success' && inspectedCount > 0 && totalRejected === 0" class="flex flex-col gap-4">
        <UiEmptyState
          compact
          :animated="false"
          icon="success"
          title="No refusal reasons in the inspected URLs"
          description="The inspected URLs have no crawled-not-indexed, discovered-not-indexed, or soft-404 reasons. Other URLs may have different results."
        />

        <IndexingDormantPages
          v-if="indexedCount > 0"
          :site-id="siteId"
          :indexed-urls="indexedUrlsRead.data.value?.urls ?? []"
          :indexed-total="indexedUrlsRead.data.value?.pagination?.total ?? indexedCount"
          :traffic="trafficEvidence"
          :window="trafficWindow"
          :loading="dormantLoading"
          :failed="dormantFailed"
          @retry="refreshDormant()"
        />
      </div>

      <div v-else-if="buckets.length" class="flex flex-col gap-4">
        <UiCard size="sm">
          <template #header>
            <h3 class="text-sm font-strong text-default">
              <UiHelpLabel
                text="Pages Google is refusing"
                tooltip="Counts come from the latest Search Console sync. Google re-evaluates a refusal on its own schedule, so expect movement over weeks."
              />
            </h3>
          </template>
          <div class="grid gap-4 sm:grid-cols-3">
            <UiStat
              v-for="bucket in buckets"
              :key="bucket.type"
              :title="bucket.label"
              :value="bucket.count"
              :to="bucketTo(bucket.type)"
              card
              size="sm"
            />
          </div>
        </UiCard>

        <UiCard size="sm">
          <IndexingRejectionClusters
            :rows="urlsData?.urls ?? []"
            :urls-route="urlsRoute"
            :refused-total="totalRejected"
            :traffic="trafficEvidence"
            :loading="clustersLoading"
            :failed="Boolean(urlsError) && !urlsData"
            help-tooltip="Treat each route as one decision. Clusters tagged prune had zero Search Console traffic over the window. Review pages before you remove or merge them."
            @retry="refreshUrls()"
          />
        </UiCard>

        <IndexingDormantPages
          v-if="indexedCount > 0"
          :site-id="siteId"
          :indexed-urls="indexedUrlsRead.data.value?.urls ?? []"
          :indexed-total="indexedUrlsRead.data.value?.pagination?.total ?? indexedCount"
          :traffic="trafficEvidence"
          :window="trafficWindow"
          :loading="dormantLoading"
          :failed="dormantFailed"
          @retry="refreshDormant()"
        />
      </div>

      <UiCard v-else size="sm">
        <UiSkeleton :lines="3" :base="220" :range="60" />
      </UiCard>
    </ProPageZone>
  </ProPageStates>
</template>
