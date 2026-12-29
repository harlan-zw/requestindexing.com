<script lang="ts" setup>
import type { IndexingTransitionRow, InspectionStageCounts } from '@gscdump/sdk/indexing'
import type { FactItem } from '@nuxtseo/design-system/app/components/data/UiFactsGrid.vue'
import type { IndexingCoverageTrendViewState } from '@nuxtseo/pro-indexing/shared/coverage-trend'
import type { IndexingSite } from '@nuxtseo/pro-indexing/shared/source'
import type { SitemapLiveness } from '#layers/indexing/shared/contracts/sitemap-liveness'
import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import type { FunnelStep } from '#layers/pro-saas/app/components/pro/ProFunnel.vue'
import { buildIndexingOverviewModel, indexCohortFilterValue, selectIndexCohortLead, selectIndexingRegressionLead, sitemapHistoryCollapsed } from '@gscdump/sdk/indexing'
import { useIndexingSource } from '@nuxtseo/pro-indexing/app/composables/useIndexingSource'
import { resolveProIndexingCopy } from '@nuxtseo/pro-indexing/shared/copy'
import { buildIndexingCoverageTrend } from '@nuxtseo/pro-indexing/shared/coverage-trend'
import { withQuery } from 'ufo'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { ConnectSearchConsoleButton, IndexingCohortList, IndexingCoverageTrend, IndexingDiagnosisPanel } from '#components'
import { INDEXING_OVERVIEW_URLS_LIMIT } from '#layers/indexing/app/composables/useRequestIndexingSource'
import { PRO_INDEXING_COPY_OVERRIDES } from '#layers/indexing/app/pro-indexing'
import { formatIndexingFreshness, resolveIndexingFreshness } from '#layers/indexing/app/utils/indexing-freshness'
import { resolveIndexingOverviewError } from '#layers/indexing/app/utils/indexing-overview-error'
import { describeUnavailableInspectionStages, resolveInspectionStages } from '#layers/indexing/app/utils/indexing-stages'
import { requestIndexingTrustGate } from '#layers/indexing/app/utils/indexing-trust'
import { selectDefaultSitemapPath } from '#layers/indexing/app/utils/sitemap-default'
import { sitemapLivenessSchema } from '#layers/indexing/shared/contracts/sitemap-liveness'
import { diagnoseIndexing } from '#layers/indexing/shared/indexing-diagnosis'
import { detectCrossHostSitemapTarget } from '#layers/indexing/shared/sitemap-error'
import ProSiteSetupOffers from '#layers/pro-gsc/app/components/overview/ProSiteSetupOffers.vue'
import ProGscSyncAlert from '#layers/pro-gsc/app/components/pro/ProGscSyncAlert.vue'
import ProSiteAccessAlert from '#layers/pro-gsc/app/components/pro/ProSiteAccessAlert.vue'
import ProSiteHoldCard from '#layers/pro-gsc/app/components/pro/ProSiteHoldCard.vue'
import ProSiteSourceHealthBanner from '#layers/pro-gsc/app/components/pro/ProSiteSourceHealthBanner.vue'
import {
  useProGscdump,
  useProGscdumpIndexing,
  useProGscdumpIndexingDiagnostics,
  useProGscdumpIndexingUrls,
  useProGscdumpSitemaps,
} from '#layers/pro-gsc/app/composables/useProGscdump'
import { SITE_LINK_REFUSED, SITE_NOT_LINKED_LABEL } from '#layers/pro-gsc/shared/entitlement-copy'
import { siteAccessPrompt } from '#layers/pro-gsc/shared/site-access'
import { SITES_ROUTE } from '#layers/pro-saas/shared/site-lookup'
import ProFirstSiteReport from '../../../../../../components/ProFirstSiteReport.vue'
import SiteIndexingAlertsCard from '../../../../../../internal/components/indexing/SiteIndexingAlertsCard.vue'

definePageMeta({
  proTab: { feature: 'indexing', label: 'Overview', icon: 'i-lucide-layout-dashboard', order: 0 },
  title: 'Indexing',
  icon: 'i-lucide-layout-dashboard',
})

const { siteId, site, siteStatus, refreshSite, siteName, gscdumpSiteId, isNotConnected, isRefused: siteIsRefused, isAwaitingLink: siteIsAwaitingLink, isPermissionLost: siteIsPermissionLost, isLifecycleSettled, hold, gscData, gscError, gscStatusError, refreshGscStatus } = useSite('Indexing')
const isRefused = computed(() => Boolean(siteIsRefused?.value || (!gscdumpSiteId.value && site.value?.syncStatus === 'refused')))
const isAwaitingLink = computed(() => Boolean(siteIsAwaitingLink?.value && !isRefused.value && !gscdumpSiteId.value))
const isPermissionLost = computed(() => Boolean(siteIsPermissionLost?.value || gscData.value?.permissionLost))
const route = useRoute()
// The fix depends on the cause: Reconnect Google for lost permission, Search
// Console for a property that is no longer verified.
const accessPrompt = computed(() => isPermissionLost.value
  ? siteAccessPrompt({
      loss: gscData.value?.accessLoss ?? 'permission_lost',
      returnTo: route.fullPath,
      gscProperty: gscData.value?.gscPropertyUrl || site.value?.gscdumpSiteUrl,
    })
  : null)
const reconnectHref = computed(() => `/auth/integrations/gsc/connect?returnTo=${encodeURIComponent(route.fullPath)}`)
const signInHref = computed(() => `/login?redirect=${encodeURIComponent(route.fullPath)}`)
const proFetch = useProFetch()
const toast = useToast()
const teamPolicy = useTeamPolicy(() => site.value?.teamId)
const canManageSites = computed(() => teamPolicy.can('manage-sites'))

const retryingHold = ref(false)
async function retryHold() {
  if (retryingHold.value || !canManageSites.value || !siteId.value)
    return
  retryingHold.value = true
  try {
    await getAppFetch()(`/api/pro/sites/${encodeURIComponent(siteId.value)}/retry-hold`, { method: 'POST' })
    toast.add({ title: 'Measurement queued', description: `Request Indexing is measuring ${siteName.value} again.`, color: 'success' })
    await refreshGscStatus()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({ title: 'Could not retry check', description: e?.data?.message || e?.message || 'Try again in a moment.', color: 'error' })
  }
  finally {
    retryingHold.value = false
  }
}

const { data: usageData } = useAsyncData(
  'pro:usage:free-allowance',
  () => getAppFetch()<{ allowance: FreeAllowanceView }>('/api/pro/usage'),
  { server: false, lazy: true, dedupe: 'defer' },
)
const inspectionAllowanceChip = computed(() => {
  const view = usageData.value?.allowance
  if (view?._tag === 'Hidden')
    return null
  if (view?._tag === 'Metered') {
    const { used, allowance } = view.entitlements.meters.urlInspections
    if (allowance !== null) {
      return {
        label: `${used.toLocaleString('en-US')} of ${allowance.toLocaleString('en-US')} monthly URL Inspections`,
        percent: allowance > 0 ? Math.min(100, Math.round((used / allowance) * 100)) : 100,
      }
    }
  }
  return { label: 'Check Free allowance', percent: null }
})

// The Site as the shared indexing sections (`@nuxtseo/pro-indexing`) read it.
const indexingSite = computed<IndexingSite | null>(() => siteId.value
  ? { id: siteId.value, ref: siteId.value, label: siteName.value, url: site.value?.url ?? null, dataId: gscdumpSiteId.value ?? null }
  : null)
const indexingSource = useIndexingSource()
const { listSiteIndexingTransitions } = useProGscdump()

// A held Site has no registered host identity, so every proxied engine read
// fails behind the scope check, and each failure toasts beside the hold card.
// The page shows only the hold card, so it reads nothing until the hold ends.
const engineReadSiteId = computed(() => hold.value ? '' : gscdumpSiteId.value ?? '')
const {
  data: indexingData,
  status: indexingProgressStatus,
  error: indexingProgressError,
  refresh: refreshIndexingProgress,
} = useProGscdumpIndexing(engineReadSiteId, 28)
const {
  data: diagnosticsData,
  status: diagnosticsStatus,
  error: diagnosticsError,
  refresh: refreshDiagnostics,
} = useProGscdumpIndexingDiagnostics(engineReadSiteId, { dedupe: 'defer' })
const {
  data: sitemapsData,
  status: sitemapsStatus,
  error: sitemapsError,
  refresh: refreshSitemaps,
} = useProGscdumpSitemaps(computed(() => engineReadSiteId.value || undefined), { dedupe: 'defer' })
const {
  data: indexingUrlsData,
  status: indexingUrlsStatus,
  error: indexingUrlsError,
  refresh: refreshIndexingUrls,
} = useProGscdumpIndexingUrls(engineReadSiteId, { limit: INDEXING_OVERVIEW_URLS_LIMIT }, { dedupe: 'defer' })

const summary = computed(() => diagnosticsData.value?.summary)
const diagnosisMeta = computed(() => diagnosticsData.value?.meta)
const urlInspectionScopeCount = computed(() => {
  const response = indexingUrlsData.value
  if (!response)
    return null
  if (response.pagination.total > 0)
    return response.pagination.total
  return response.urls.length > 0 ? response.urls.length : null
})
const diagnosticSummaryCount = computed(() => {
  const total = summary.value?.totalUrls
  return total != null && total > 0 ? total : null
})
const scopedSitemaps = computed(() => sitemapsData.value?.sitemaps ?? [])
const scopedSitemapUrlHistory = computed(() =>
  Array.from(sitemapsData.value?.history ?? [], point => ({ date: point.date, urlCount: point.urlCount }))
    .sort((left, right) => left.date.localeCompare(right.date)),
)
const inspectedCount = computed(() =>
  urlInspectionScopeCount.value
  ?? diagnosticSummaryCount.value
  ?? indexingData.value?.meta.inspectedCount
  ?? diagnosisMeta.value?.inspectedCount
  ?? 0,
)
// Empty snapshots during first discovery do not establish a missing sitemap.
// The shared Site status re-reads this lifecycle from gscdump, never the local mirror.
// Task completion is not evidence that URL Inspection collection has finished.
const firstCollectionPending = computed(() =>
  isLifecycleSettled.value
  && inspectedCount.value === 0
  && ['waiting_for_sitemaps', 'discovering', 'checking'].includes(gscData.value?.indexingStatus ?? ''),
)
const sitemapTotal = computed(() => {
  if (sitemapsData.value) {
    return scopedSitemaps.value
      .filter(sitemap => !sitemap.isIndex)
      .reduce((total, sitemap) => total + sitemap.urlCount, 0)
  }
  return diagnosisMeta.value?.sitemapTotal
    ?? indexingData.value?.meta.sitemapTotal
    ?? 0
})
const indexingStatus = computed<'pending' | 'partial' | 'complete' | null>(() => {
  if (indexingData.value?.meta.indexingStatus)
    return indexingData.value.meta.indexingStatus
  if (diagnosisMeta.value?.indexingStatus)
    return diagnosisMeta.value.indexingStatus
  const response = indexingUrlsData.value
  if (!summary.value || !response)
    return null
  return !response.pagination.hasMore && response.pagination.total === summary.value.totalUrls
    ? 'complete'
    : 'partial'
})
const completeUrlSnapshot = computed(() => {
  const response = indexingUrlsData.value
  return response && !response.pagination.hasMore && response.urls.length === response.pagination.total
    ? response
    : null
})
const diagnosisTotalUrls = computed(() =>
  diagnosticSummaryCount.value
  ?? completeUrlSnapshot.value?.pagination.total
  ?? 0,
)
const diagnosisIndexed = computed(() =>
  diagnosticSummaryCount.value != null
    ? summary.value?.indexed ?? 0
    : completeUrlSnapshot.value?.urls.filter(row => row.verdict === 'PASS').length ?? 0,
)
const sitemapSourceFailed = computed(() => gscData.value?.sitemapStatus === 'failed')
const overviewError = computed<'diagnosis' | 'sitemap' | 'coverage' | 'sitemap-collection' | null>(() => {
  if (diagnosticsError.value)
    return 'diagnosis'
  if (sitemapsError.value)
    return 'sitemap'
  if (gscStatusError.value)
    return 'coverage'
  return sitemapSourceFailed.value ? 'sitemap-collection' : null
})
const overviewErrorCause = computed<unknown>(() => {
  if (overviewError.value === 'diagnosis')
    return diagnosticsError.value
  if (overviewError.value === 'sitemap')
    return sitemapsError.value
  if (overviewError.value === 'coverage')
    return gscError?.value ?? null
  return null
})
// A successful read of empty snapshots cannot establish absence after the
// authoritative source failed. Previously observed inspections remain useful.
const hasRequiredOverviewEvidence = computed(() =>
  !!summary.value && !!sitemapsData.value && (!sitemapSourceFailed.value || inspectedCount.value > 0),
)
const retryingOverview = ref(false)
const retryAttempts = ref(0)
watch([overviewError, siteId], ([nextError], [, prevSiteId]) => {
  if (!nextError || siteId.value !== prevSiteId)
    retryAttempts.value = 0
})
async function retryOverview() {
  if (retryingOverview.value)
    return
  retryingOverview.value = true
  try {
    if (!site.value)
      await refreshSite?.()
    await Promise.all([
      refreshGscStatus(),
      refreshDiagnostics(),
      refreshSitemaps(),
      refreshIndexingUrls(),
      refreshIndexingProgress(),
    ])
    if (overviewError.value)
      retryAttempts.value++
  }
  finally {
    retryingOverview.value = false
  }
}

const registeredSiteHost = computed(() =>
  site.value?.domain || site.value?.url || sitemapsData.value?.meta?.siteUrl || null,
)
// Same check as the Sitemaps page: when every active sitemap lives on another
// host (such as an apex that redirects to www), no URL in them is inspected
// for this Site. Say so here, so the waiting state has a cause.
const crossHostTarget = computed(() => detectCrossHostSitemapTarget({
  siteHost: registeredSiteHost.value,
  sitemapStatus: gscData.value?.sitemapStatus ?? null,
  sitemaps: sitemapsData.value?.sitemaps ?? null,
}))

// gscdump's sync failed. Permission lost has its own alert above.
const syncFailed = computed(() => gscData.value?.syncStatus === 'error' && !isPermissionLost.value)
// With no URL inspected yet, a known cause replaces the waiting card and the
// URL preview, so the page names one cause. Before, a cross-host Site showed
// "Sitemaps point to" above "Google has not inspected any URLs yet".
const overviewBlockedBy = computed<'cross-host' | 'first-sync-failed' | null>(() => {
  // A failed read keeps its own alert and retry.
  if (inspectedCount.value > 0 || overviewError.value)
    return null
  if (crossHostTarget.value)
    return 'cross-host'
  return syncFailed.value && (gscData.value?.daysSynced ?? 0) === 0 ? 'first-sync-failed' : null
})

const primarySitemap = computed(() => {
  const preferredPath = selectDefaultSitemapPath(scopedSitemaps.value, {
    siteHost: registeredSiteHost.value,
  })
  return (preferredPath ? scopedSitemaps.value.find(sitemap => sitemap.path === preferredPath) : null)
    ?? scopedSitemaps.value[0]
    ?? null
})
const primarySitemapUrl = computed(() => primarySitemap.value?.path)
const livenessReadySite = ref('')
const livenessReady = computed(() => !!gscdumpSiteId.value && (
  livenessReadySite.value === siteId.value
  || sitemapsStatus.value === 'success' || sitemapsStatus.value === 'error'
))
watch(livenessReady, (ready) => {
  if (ready)
    livenessReadySite.value = siteId.value
}, { immediate: true })

function parseSitemapLiveness(value: unknown): SitemapLiveness | null {
  const parsed = sitemapLivenessSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

// The live probe runs client-side only: it costs up to 15s on a cold cache and
// the verdict below reads fine without it.
const { data: rawLivenessData, error: livenessError } = useAsyncData<unknown>(
  computed(() => livenessReady.value ? `sitemap-liveness:${siteId.value}:${primarySitemapUrl.value ?? ''}` : `sitemap-liveness:${siteId.value}:waiting`),
  async () => {
    if (!livenessReady.value)
      return null
    const base = `/api/pro/sites/${siteId.value}/sitemap-liveness`
    return proFetch(primarySitemapUrl.value ? withQuery(base, { sitemap: primarySitemapUrl.value }) : base)
  },
  { server: false, lazy: true, dedupe: 'defer' },
)
const livenessData = computed(() => parseSitemapLiveness(rawLivenessData.value))

const lastDownloadedAt = computed(() =>
  scopedSitemaps.value
    .map(sitemap => sitemap.lastDownloaded)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1) ?? null,
)

const trust = computed(() => {
  if (firstCollectionPending.value)
    return { state: 'pending' as const, reason: 'URL Inspection data has not been collected yet.' }

  if (livenessError.value)
    return { state: 'unknown' as const, reason: 'Sitemap reachability could not be checked.' }

  return requestIndexingTrustGate({
    connected: !!gscdumpSiteId.value && !isNotConnected.value,
    inspectedCount: inspectedCount.value || null,
    totalUrls: summary.value?.totalUrls ?? null,
    indexingStatus: indexingStatus.value,
    sitemapsPending: indexingData.value?.meta.sitemapsPending ?? false,
    noSitemapsSubmitted: !sitemapSourceFailed.value && scopedSitemaps.value.length === 0,
    liveness: livenessData.value,
    lastDownloadedAt: lastDownloadedAt.value,
    sitemapCollapsed: sitemapHistoryCollapsed(scopedSitemapUrlHistory.value),
    sitemapFetchError: scopedSitemaps.value.find(sitemap => sitemap.feed?._tag !== 'dropped' && sitemap.lastError)?.lastError ?? null,
    now: new Date(),
  })
})

const inspectionStages = computed<InspectionStageCounts>(() =>
  resolveInspectionStages({
    diagnostics: diagnosticsData.value as { stages?: unknown } | null | undefined,
    urlsResponse: indexingUrlsData.value,
    inspectedCount: inspectedCount.value,
  }),
)

const overviewModel = computed(() => {
  if (overviewError.value && !hasRequiredOverviewEvidence.value)
    return null

  if (gscdumpSiteId.value && !isLifecycleSettled.value && inspectedCount.value === 0)
    return null

  if (!summary.value || !sitemapsData.value) {
    if (!isNotConnected.value && !firstCollectionPending.value)
      return null
  }

  return buildIndexingOverviewModel({
    totalUrls: diagnosisTotalUrls.value,
    indexed: diagnosisIndexed.value,
    issues: diagnosticsData.value?.issues ?? [],
    indexingStatus: indexingStatus.value,
    // Pair indexed/reason counts with their own snapshot's denominator. The
    // independently refreshed URL listing can already contain more inspections.
    inspectedCount: diagnosisTotalUrls.value,
    sitemapTotal: sitemapTotal.value,
    sitemapHistory: scopedSitemapUrlHistory.value,
    sampleUrls: indexingUrlsData.value?.urls,
    stages: inspectionStages.value,
    trust: trust.value,
  }, diagnoseIndexing)
})

const overviewLoading = computed(() =>
  !overviewModel.value
  && !overviewError.value
  && ((!site.value && (siteStatus?.value === 'pending' || siteStatus?.value === 'idle'))
    || (!isLifecycleSettled.value && !!gscdumpSiteId.value)
    || [diagnosticsStatus.value, sitemapsStatus.value].some(status => status === 'pending' || status === 'idle')),
)
const diagnosisAlertCard = computed(() =>
  overviewModel.value?._tag === 'trust_failure'
  || (overviewModel.value?._tag === 'diagnosis' && overviewModel.value.diagnosis.severity === 'severe'),
)
const overviewRefreshing = computed(() =>
  !!overviewModel.value
  && [diagnosticsStatus.value, sitemapsStatus.value, indexingUrlsStatus.value]
    .some(status => status === 'pending'),
)

function indexingRoute(page: 'sitemaps' | 'urls', query?: Record<string, string>) {
  const base = `/pro/dashboard/sites/${siteId.value}/indexing/${page}`
  return query ? withQuery(base, query) : base
}

// The words the shared panel uses, for the control this page draws in it.
const indexingCopy = resolveProIndexingCopy(PRO_INDEXING_COPY_OVERRIDES)
const urlsRoute = computed(() => indexingRoute('urls'))
const sitemapsRoute = computed(() => indexingRoute('sitemaps'))
const primaryActionRoute = computed(() => {
  const model = overviewModel.value
  if (model?._tag !== 'diagnosis' || !model.primaryAction?.issueType)
    return urlsRoute.value
  return indexingRoute('urls', { issue: model.primaryAction.issueType })
})

// Cohorts partition the inspected set by path and test which part Google
// indexes worse than the rest. Client-side only and best effort: the diagnosis
// above is complete without it. Reuse the overview snapshot when it is whole.
// Wait for that read before asking the server to enumerate any further pages.
// The IndexingSource builds them (`useRequestIndexingSource`), and
// `IndexingCohortList` below reads the same key, so the lead and the list agree.
const cohortsRead = indexingSource?.cohorts?.(indexingSite) ?? null
const cohortState = computed(() => cohortsRead?.data.value ?? null)
const cohortsError = computed(() => cohortsRead?.error.value ?? null)

// Transitions only sharpen the cohort headline. The proxy answers 409 for a
// site whose Search Console credential is missing or revoked, which is an
// account state rather than a fault, so the error is read and dropped here.
const { data: transitionsData, error: transitionsError } = useAsyncData(
  computed(() => `indexing-overview:transitions:${gscdumpSiteId.value ?? ''}`),
  () => gscdumpSiteId.value
    ? listSiteIndexingTransitions({ params: { siteId: gscdumpSiteId.value }, query: {} }, true).then(response => response.transitions)
    : Promise.resolve(null),
  { server: false, lazy: true, watch: [gscdumpSiteId] },
)
const transitions = computed<IndexingTransitionRow[]>(() => transitionsError.value ? [] : transitionsData.value ?? [])

// The hero leads with the worst cohort when one clears the significance test,
// falling back to the reason-derived headline when nothing separates.
const statisticalCohortLead = computed(() =>
  cohortState.value ? selectIndexCohortLead(cohortState.value) : undefined,
)
const cohortLead = computed(() => {
  const lead = statisticalCohortLead.value
  if (lead?._tag !== 'lead')
    return lead

  const regression = selectIndexingRegressionLead(lead.cell, transitions.value)
  if (regression._tag !== 'lead')
    return lead

  return {
    ...lead,
    title: regression.title,
    detail: `${regression.detail} ${lead.title} ${lead.detail}`,
  }
})
const cohortLeadTo = computed(() => {
  const lead = cohortLead.value
  if (lead?._tag !== 'lead')
    return undefined
  // The exact Index cohort, so a lifecycle cohort with no path keeps its URLs.
  return indexingRoute('urls', { status: 'not_indexed', cohort: indexCohortFilterValue(lead.cell) })
})

const funnelStageDescriptions = {
  inspected: 'URLs checked with Google URL Inspection in this snapshot.',
  crawled: 'Inspected URLs Google has fetched at least once.',
  indexable: 'Crawled URLs whose fetch, robots, and indexing signals allow indexing.',
  indexed: 'Inspected URLs Google currently reports as indexed.',
} satisfies Record<'inspected' | 'crawled' | 'indexable' | 'indexed', string>
const funnelSteps = computed<FunnelStep[]>(() => {
  const model = overviewModel.value
  if (model?._tag !== 'diagnosis' || model.stages._tag !== 'available')
    return []
  return model.stages.steps.map(step => ({
    key: step.id,
    label: step.label,
    value: step.value,
    displayValue: step.value.toLocaleString(),
    tooltip: `${step.countLabel}. ${funnelStageDescriptions[step.id]}`,
  }))
})
const funnelUnavailableReason = computed(() => {
  const model = overviewModel.value
  if (model?._tag !== 'diagnosis' || model.stages._tag === 'available')
    return null
  return describeUnavailableInspectionStages({
    reason: model.stages.reason,
    urlsStatus: indexingUrlsStatus.value,
    urlsError: indexingUrlsError.value,
  })
})

const coverageTrendState = computed<IndexingCoverageTrendViewState>(() => {
  if (indexingProgressError.value)
    return { _tag: 'error' }
  if (
    !indexingData.value
    && (indexingProgressStatus.value === 'idle' || indexingProgressStatus.value === 'pending')
  ) {
    return { _tag: 'loading' }
  }
  return { _tag: 'loaded', trend: buildIndexingCoverageTrend(indexingData.value?.trend ?? []) }
})

const inspectionProgress = computed(() => {
  const providerMeta = indexingData.value?.meta
  const inspected = Math.max(0, providerMeta?.inspectedCount ?? inspectedCount.value)
  const total = Math.max(0, providerMeta?.sitemapTotal ?? sitemapTotal.value)
  if (total === 0)
    return null
  const derivedPercent = Math.round(inspected / total * 100)
  const percent = Math.min(100, Math.max(0, providerMeta?.indexingProgress ?? derivedPercent))
  return {
    inspected,
    total,
    percent,
    complete: providerMeta?.indexingStatus === 'complete' && inspected >= total,
  }
})

function formatDate(value: string | null): string {
  if (!value)
    return 'Not fetched yet'
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    return 'Unknown'
  return new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

function formatShortDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    return value
  return new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' }).format(date)
}

const sitemapReachability = computed(() => {
  if (livenessError.value)
    return { value: 'Check unavailable', status: 'warning' as const }
  const live = livenessData.value
  if (!live)
    return { value: 'Checking', status: 'neutral' as const }
  if (live.status === 'reachable')
    return { value: 'Reachable', status: 'success' as const }
  if (live.status === 'timeout')
    return { value: 'Timing out', status: 'warning' as const }
  return { value: live.statusCode ? `HTTP ${live.statusCode}` : 'Unreachable', status: 'error' as const }
})

const totalSitemapErrors = computed(() =>
  scopedSitemaps.value.reduce((total, sitemap) => total + sitemap.errors, 0),
)
const totalSitemapWarnings = computed(() =>
  scopedSitemaps.value.reduce((total, sitemap) => total + sitemap.warnings, 0),
)

function pluralize(count: number, singular: string): string {
  return `${count.toLocaleString()} ${singular}${count === 1 ? '' : 's'}`
}

const sitemapIssueBreakdown = computed(() => {
  const errors = totalSitemapErrors.value
  const warnings = totalSitemapWarnings.value
  if (errors === 0 && warnings === 0)
    return 'No errors or warnings'
  return [errors > 0 ? pluralize(errors, 'error') : null, warnings > 0 ? pluralize(warnings, 'warning') : null]
    .filter(Boolean)
    .join(' · ')
})

const sitemapHistory = computed(() => scopedSitemapUrlHistory.value)
const sitemapIssueHistory = computed(() =>
  [...(sitemapsData.value?.history ?? [])].sort((left, right) => left.date.localeCompare(right.date)),
)
const sitemapCurrentUrlCount = computed(() => sitemapTotal.value)
const sitemapCurrentIssueCount = computed(() => totalSitemapErrors.value + totalSitemapWarnings.value)
const sitemapUrlTrend = computed(() => {
  const points = sitemapHistory.value.map(point => ({ date: point.date, value: point.urlCount }))
  if (!points.length || points.at(-1)?.value !== sitemapCurrentUrlCount.value)
    points.push({ date: 'current', value: sitemapCurrentUrlCount.value })
  return points
})
const sitemapIssueTrend = computed(() => {
  const points = sitemapIssueHistory.value.map(point => ({ date: point.date, value: point.errors + point.warnings }))
  if (!points.length || points.at(-1)?.value !== sitemapCurrentIssueCount.value)
    points.push({ date: 'current', value: sitemapCurrentIssueCount.value })
  return points
})
const sitemapUrlDelta = computed(() => {
  const first = sitemapHistory.value[0]
  return first ? sitemapCurrentUrlCount.value - first.urlCount : undefined
})
const sitemapIssueDelta = computed(() => {
  const first = sitemapIssueHistory.value[0]
  return first ? sitemapCurrentIssueCount.value - (first.errors + first.warnings) : undefined
})
function sitemapHistoryLabel(history: ReadonlyArray<{ date: string }>): string | undefined {
  return history.length ? `since ${formatShortDate(history[0]!.date)}` : undefined
}
const sitemapTrendLabel = computed(() => sitemapHistoryLabel(sitemapHistory.value))
const sitemapIssueTrendLabel = computed(() => sitemapHistoryLabel(sitemapIssueHistory.value))

const sitemapFacts = computed<FactItem[]>(() => [
  ...(scopedSitemaps.value.length === 1
    ? [{
        label: 'Reachability',
        value: sitemapReachability.value.value,
        status: sitemapReachability.value.status,
      }]
    : []),
  { label: 'Last Search Console fetch', value: formatDate(lastDownloadedAt.value) },
  { label: 'Files', value: scopedSitemaps.value.length.toLocaleString() },
  { label: 'Snapshots', value: sitemapHistory.value.length.toLocaleString() },
])

const diagnosisFreshness = computed(() => {
  const age = formatIndexingFreshness(
    resolveIndexingFreshness({ diagnostics: diagnosticsData.value, indexing: indexingData.value }),
    Date.now(),
  )
  if (overviewRefreshing.value)
    return age ? `refreshing · ${age}` : 'refreshing'
  return age
})
const overviewErrorView = computed(() => {
  if (!overviewError.value)
    return null
  return resolveIndexingOverviewError({
    kind: overviewError.value,
    error: overviewErrorCause.value,
    hasSnapshot: !!overviewModel.value,
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    retryAttempts: retryAttempts.value,
  })
})
const overviewErrorTitle = computed(() => overviewErrorView.value?.title ?? '')
const overviewErrorDescription = computed(() => overviewErrorView.value?.description ?? '')
const overviewErrorAction = computed(() => overviewErrorView.value?.actionLabel ?? 'Retry loading')
</script>

<template>
  <div data-testid="indexing-page">
    <ProPageZone v-if="hold" tier="primary" first>
      <ProSiteHoldCard
        :hold="hold"
        :site-id="siteId"
        :can-retry="canManageSites"
        :retrying="retryingHold"
        @retry="retryHold"
      />
    </ProPageZone>

    <ProPageZone v-else-if="isRefused" tier="primary" first>
      <UiCard size="lg" data-testid="indexing-refused-card">
        <div class="flex min-h-48 flex-col justify-center gap-4">
          <UiStatusBadge status="error" :label="SITE_NOT_LINKED_LABEL" />
          <div>
            <h2 class="max-w-2xl text-2xl font-strong text-default">
              Site not linked
            </h2>
            <p class="mt-2 max-w-2xl text-sm text-muted">
              {{ SITE_LINK_REFUSED }}
            </p>
          </div>
          <div class="pt-1">
            <UiButton :to="SITES_ROUTE" purpose="secondary" trailing-icon="next" class="min-h-11">
              Manage Sites
            </UiButton>
          </div>
        </div>
      </UiCard>
    </ProPageZone>

    <ProPageZone v-else-if="isAwaitingLink" tier="primary" first>
      <UiCard size="lg" data-testid="indexing-awaiting-link-card">
        <div class="flex min-h-48 flex-col justify-center gap-4">
          <UiStatusBadge status="neutral" label="Waiting to link" />
          <div>
            <h2 class="max-w-2xl text-2xl font-strong text-default">
              Site not linked yet
            </h2>
            <p class="mt-2 max-w-2xl text-sm text-muted">
              Search Console is connected to your account, while this Site is not linked yet. Open Manage Sites to check its link status or review your Free allowance.
            </p>
          </div>
          <div class="pt-1">
            <UiButton :to="SITES_ROUTE" purpose="secondary" trailing-icon="next" class="min-h-11">
              Manage Sites
            </UiButton>
          </div>
        </div>
      </UiCard>
    </ProPageZone>

    <template v-else>
      <!-- Blocking alerts come first: each names what stops this page, so the
           Setup offers never sit above them. -->
      <div v-if="accessPrompt" class="mb-6" data-testid="indexing-permission-lost-alert">
        <ProSiteAccessAlert :prompt="accessPrompt" :gscdump-site-id="gscdumpSiteId" :checking="retryingOverview" @checked="retryOverview" />
      </div>
      <div v-if="syncFailed" class="mb-6" data-testid="indexing-sync-alert">
        <ProGscSyncAlert :site-id="siteId" />
      </div>
      <div v-if="crossHostTarget" class="mb-6">
        <UiAlert
          status="warning"
          icon="caution"
          :title="`Sitemaps point to ${crossHostTarget.targetHost}`"
          :description="crossHostTarget.description"
          data-testid="indexing-cross-host-alert"
        >
          <template v-if="overviewBlockedBy === 'cross-host'" #action>
            <UiButton :to="sitemapsRoute" purpose="secondary" size="xs" trailing-icon="next" class="min-h-11">
              View sitemaps
            </UiButton>
          </template>
        </UiAlert>
      </div>
      <ProSiteSourceHealthBanner
        source="indexing"
        :site-id="siteId"
        :site="site"
        :gscdump-site-id="gscdumpSiteId ?? null"
        :gsc-account-connected="Boolean(gscdumpSiteId || isAwaitingLink || isRefused || !isNotConnected)"
        :gsc-data="gscData"
        :gsc-status-error="Boolean(gscStatusError)"
        :is-lifecycle-settled="Boolean(isLifecycleSettled)"
        :hold="hold"
        :return-to="route.fullPath"
        :cross-host-sitemaps="crossHostTarget ? { siteHost: registeredSiteHost ?? '', targetHost: crossHostTarget.targetHost } : null"
        :suppress="['held', 'unlinked', 'permission_lost', 'property_unverified', 'sync_failed', 'cross_host', 'empty', 'waiting', 'read_failed']"
        show-summary
        :pending="retryingOverview"
        class="mb-6"
        @refresh="retryOverview"
      />
      <!-- The Site's IndexNow and Watched URLs offers. A one-Site Team lands
           here, so this is where it meets them. They sit above the data in
           every state, so a Site in its first sync shows them too. -->
      <ProSiteSetupOffers :site-id="siteId" :gscdump-site-id="gscdumpSiteId ?? null" class="mb-6" />
      <SiteIndexingAlertsCard
        v-if="gscdumpSiteId && !isNotConnected && !overviewError && !overviewBlockedBy && overviewModel"
        :site-id="siteId"
        :site-name="siteName"
        :can-manage="canManageSites"
        class="mb-6"
      />
      <ProFirstSiteReport v-if="gscdumpSiteId && !overviewBlockedBy && !overviewLoading && overviewModel?._tag !== 'diagnosis'" :site-id="siteId" class="mb-6" />
      <div v-if="overviewError && overviewModel" class="mb-6">
        <UiAlert
          status="warning"
          :title="overviewErrorTitle"
          :description="overviewErrorDescription"
        >
          <template #action>
            <UiButton
              v-if="overviewErrorView?.action === 'reconnect'"
              :to="reconnectHref"
              external
              purpose="secondary"
              size="xs"
              class="min-h-11"
            >
              {{ overviewErrorAction }}
            </UiButton>
            <UiButton
              v-else-if="overviewErrorView?.action === 'sign-in'"
              :to="signInHref"
              purpose="secondary"
              size="xs"
              class="min-h-11"
            >
              {{ overviewErrorAction }}
            </UiButton>
            <UiButton v-else purpose="secondary" size="xs" class="min-h-11" :loading="retryingOverview" :disabled="retryingOverview" @click="retryOverview">
              {{ overviewErrorAction }}
            </UiButton>
          </template>
        </UiAlert>
      </div>

      <ProPageZone v-if="!overviewBlockedBy" tier="primary" first :aria-busy="overviewLoading">
        <IndexingDiagnosisPanel
          v-if="overviewModel"
          :class="{ 'diagnosis-alert-card': diagnosisAlertCard }"
          :state="{ _tag: 'ready', model: overviewModel }"
          :action-to="primaryActionRoute"
          :sitemap-to="sitemapsRoute"
          :freshness="diagnosisFreshness"
          :lead="cohortLead"
          :lead-to="cohortLeadTo"
          lead-detail
        >
          <!-- The one control that clears each waiting state: connect before
             any Search Console grant, the Sitemap before any inspection. -->
          <template #waiting-actions="{ model }">
            <ConnectSearchConsoleButton v-if="model.state === 'not_connected'" />
            <UiButton v-else-if="model.state === 'pending' && !model.progress" :to="sitemapsRoute" purpose="secondary" trailing-icon="next" class="min-h-11">
              {{ indexingCopy.diagnosis.reviewSitemap }}
            </UiButton>
          </template>
        </IndexingDiagnosisPanel>

        <UiAlert
          v-else-if="overviewError"
          status="error"
          :title="overviewErrorTitle"
          :description="overviewErrorDescription"
        >
          <template #action>
            <UiButton
              v-if="overviewErrorView?.action === 'reconnect'"
              :to="reconnectHref"
              external
              purpose="secondary"
              size="xs"
              class="min-h-11"
            >
              {{ overviewErrorAction }}
            </UiButton>
            <UiButton
              v-else-if="overviewErrorView?.action === 'sign-in'"
              :to="signInHref"
              purpose="secondary"
              size="xs"
              class="min-h-11"
            >
              {{ overviewErrorAction }}
            </UiButton>
            <UiButton v-else purpose="secondary" size="xs" class="min-h-11" :loading="retryingOverview" :disabled="retryingOverview" @click="retryOverview">
              {{ overviewErrorAction }}
            </UiButton>
          </template>
        </UiAlert>

        <IndexingDiagnosisPanel
          v-else-if="overviewLoading"
          :state="{ _tag: 'loading' }"
          :action-to="urlsRoute"
          :sitemap-to="sitemapsRoute"
          :freshness="null"
        />

        <UiAlert
          v-else
          status="error"
          title="Indexing evidence is unavailable"
          description="No diagnosis could be built from the current evidence. Retry the indexing checks."
        >
          <template #action>
            <UiButton purpose="secondary" size="xs" class="min-h-11" :loading="retryingOverview" :disabled="retryingOverview" @click="retryOverview">
              Retry
            </UiButton>
          </template>
        </UiAlert>
      </ProPageZone>

      <ProPageZone v-if="overviewLoading && !overviewBlockedBy" tier="secondary" aria-busy="true">
        <ProSecondaryGrid layout="wide-narrow">
          <UiCard title="Why pages stop" size="sm">
            <div class="space-y-4">
              <div class="border-b border-default pb-4">
                <UiSkeleton type="text" :base="180" :range="30" />
                <UiSkeleton type="text" :base="420" :range="80" class="mt-3 !h-24" />
              </div>
              <UiSkeleton :lines="3" :base="260" :range="80" />
            </div>
          </UiCard>
          <div class="space-y-3" aria-label="Sitemap evidence">
            <UiCard title="Sitemap" variant="subtle" size="sm">
              <UiSkeleton :lines="2" :base="120" :range="40" />
            </UiCard>
            <UiStat title="Sitemap URLs" loading card size="sm" />
            <UiStat title="Reported issues" loading card size="sm" />
          </div>
        </ProSecondaryGrid>
      </ProPageZone>

      <ProPageZone v-if="overviewModel?._tag === 'diagnosis'" tier="secondary">
        <ProSecondaryGrid layout="wide-narrow">
          <UiCard title="Why pages stop" size="sm">
            <!--
            Full inspection coverage is a non-event: a 100% bar paints an
            expected state and spends the attention budget the one incomplete
            site needs. Complete coverage degrades to a caption; only a gap
            keeps the bar.
          -->
            <p
              v-if="inspectionProgress?.complete"
              class="mb-4 border-b border-default pb-4 text-mini text-dimmed"
            >
              All {{ inspectionProgress.total.toLocaleString() }} sitemap URLs have current inspection evidence.
            </p>
            <div
              v-else-if="inspectionProgress"
              class="mb-4 border-b border-default pb-4"
            >
              <div class="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                <p class="text-sm font-medium text-default">
                  Inspection coverage
                </p>
                <p class="shrink-0 text-sm numerals-display text-muted">
                  {{ inspectionProgress.inspected.toLocaleString() }} of {{ inspectionProgress.total.toLocaleString() }} sitemap URLs checked · {{ inspectionProgress.percent }}%
                </p>
              </div>
              <UiProgressPercent
                :value="inspectionProgress.percent"
                :total="100"
                :tooltip="`${inspectionProgress.percent}% of known sitemap URLs have current URL Inspection evidence`"
                color="primary"
                class="mt-2"
              />
              <div v-if="inspectionProgress.inspected < inspectionProgress.total && inspectionAllowanceChip" class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <NuxtLink
                  to="/pro/dashboard/usage"
                  class="inline-flex items-center gap-2 rounded-full border border-default bg-elevated px-2.5 py-1 text-xs font-medium tabular-nums text-muted transition-colors hover:border-primary/40 hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  data-testid="inspection-allowance-link"
                >
                  <span v-if="inspectionAllowanceChip.percent !== null" class="h-1.5 w-8 overflow-hidden rounded-full bg-accented" aria-hidden="true">
                    <span
                      class="block h-full rounded-full"
                      :class="inspectionAllowanceChip.percent >= 80 ? 'bg-warning' : 'bg-primary'"
                      :style="{ width: `${inspectionAllowanceChip.percent}%` }"
                    />
                  </span>
                  <UIcon v-else name="i-heroicons-chart-bar" class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span>{{ inspectionAllowanceChip.label }}</span>
                  <UiIcon name="next" class="size-3 shrink-0 text-dimmed" aria-hidden="true" />
                </NuxtLink>
              </div>
            </div>
            <p v-else-if="indexingProgressError" class="mb-4 text-sm text-muted">
              Inspection progress is unavailable.
            </p>

            <IndexingCoverageTrend
              :state="coverageTrendState"
              :action-to="urlsRoute"
              @retry="refreshIndexingProgress"
            />

            <div v-if="funnelSteps.length" class="border-b border-default pb-4">
              <ProFunnel
                :steps="funnelSteps"
                :height="160"
                scale="neutral"
                aria-label="Indexing funnel stages"
              />
            </div>
            <p
              v-else-if="funnelUnavailableReason"
              class="border-b border-default pb-4 text-sm text-muted"
            >
              {{ funnelUnavailableReason }}
            </p>

            <!--
            Cohort comparison replaces the reason-group list. The reason
            taxonomy names Google's symptom ("crawled but not indexed"), which
            the developer cannot act on; the cohort names the part of their
            site Google treats worse than the rest, which they can. Browsing by
            issue type is not lost: the URLs tab owns that filter and the hero's
            primary action deep-links the top reason.
          -->
            <IndexingCohortList
              v-if="cohortState"
              :key="cohortState._tag"
              :site="indexingSite"
              :class="{ 'mt-3': funnelSteps.length || funnelUnavailableReason }"
            />
            <p
              v-else-if="cohortsError"
              class="text-sm text-muted"
              :class="{ 'mt-3': funnelSteps.length || funnelUnavailableReason }"
            >
              Cohort comparison is unavailable.
            </p>
            <UiSkeleton
              v-else
              :lines="3"
              :base="260"
              :range="80"
              :class="{ 'mt-3': funnelSteps.length || funnelUnavailableReason }"
            />
          </UiCard>

          <div class="space-y-3" aria-label="Sitemap evidence">
            <UiCard title="Sitemaps" variant="subtle" size="sm">
              <div class="flex flex-col gap-4">
                <UiFactsGrid :facts="sitemapFacts" :columns="2" />
                <UiButton
                  :to="sitemapsRoute"
                  purpose="link"
                  trailing-icon="next"
                  class="min-h-11 self-start"
                >
                  View sitemaps
                </UiButton>
              </div>
            </UiCard>
            <UiStat
              title="Sitemap URLs"
              tooltip="URLs currently listed across your sitemap files."
              :value="sitemapCurrentUrlCount"
              :trend="sitemapUrlDelta"
              :trend-label="sitemapTrendLabel"
              :sparkline="sitemapUrlTrend.length > 1 ? sitemapUrlTrend : undefined"
              card
              size="sm"
            />
            <UiStat
              title="Reported issues"
              :tooltip="sitemapIssueBreakdown"
              :value="sitemapCurrentIssueCount"
              :value-class="sitemapCurrentIssueCount > 0 ? 'text-warning' : 'text-default'"
              :trend="sitemapIssueDelta"
              :trend-label="sitemapIssueTrendLabel"
              :sparkline="sitemapIssueTrend.length > 1 ? sitemapIssueTrend : undefined"
              invert-trend
              card
              size="sm"
            />
          </div>
        </ProSecondaryGrid>
      </ProPageZone>
    </template>
  </div>
</template>

<style scoped>
/* `@nuxtseo/pro-indexing` hardcodes `UiCard emphasis` on the diagnosis card,
   which applies Request Indexing's emerald primary glow even on red `Action
   needed` and `Cannot confirm indexing` states. Neutralize that green tint on
   alert diagnosis cards so border color does not contradict status. */
.diagnosis-alert-card:deep([data-pro-indexing-section="diagnosis"]),
:deep([data-pro-indexing-section="diagnosis"].diagnosis-alert-card) {
  --elevation-emphasis: var(--elevation-flat);
  border-color: var(--ui-border);
}
</style>
