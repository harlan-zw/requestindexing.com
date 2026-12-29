<script setup lang="ts">
import type { SiteHoldReason } from '@gscdump/contracts'
import type { ProShellSourceGateNotice, ProShellSourceGateState } from '@nuxtseo/pro-shell/shared/source-gate'
import type { PartnerLifecycleAccount, PartnerLifecycleSite } from '#layers/pro-gsc/shared/gscdump-api'
import type { SiteAccessLoss } from '#layers/pro-gsc/shared/site-access'
import type {
  CrossHostSitemapSignal,
  RequestIndexingSourceId,
  SiteHealthBingInput,
  SiteHealthGoogleIndexingApiInput,
  SiteHealthIndexNowInput,
} from '#layers/pro-gsc/shared/source-health'
import ProShellSourceGate from '@nuxtseo/pro-shell/app/components/ProShellSourceGate.vue'
import { computed } from 'vue'
import { NuxtLink } from '#components'
import { useSiteMoveProbe } from '#layers/pro-gsc/app/composables/useSiteMoveProbe'
import {
  classifySiteMove,
  leadNotice,
  projectSiteSourceHealth,
  projectSiteSourceSummary,
  projectSourceGate,
} from '#layers/pro-gsc/shared/source-health'

export type SuppressibleSourceNotice
  = | 'held'
    | 'unlinked'
    | 'permission_lost'
    | 'property_unverified'
    | 'sync_failed'
    | 'cross_host'
    | 'empty'
    | 'waiting'
    | 'read_failed'

export interface SourceHealthSiteSnapshot {
  readonly id?: string
  readonly domain?: string | null
  readonly url?: string | null
  readonly gscdumpSiteId?: string | null
  readonly syncStatus?: string | null
}

export interface SourceHealthGscDataSnapshot {
  readonly gscPropertyUrl?: string | null
  readonly syncStatus?: 'pending' | 'syncing' | 'synced' | 'error' | 'idle' | null
  readonly permissionLost?: boolean
  readonly accessLoss?: SiteAccessLoss | null
  readonly oldestDate?: string | null
  readonly newestDate?: string | null
  readonly daysSynced?: number
  readonly hasData?: boolean
  readonly isComplete?: boolean
  readonly isSyncing?: boolean
  readonly lastSyncAt?: number | null
  readonly sitemapStatus?: string | null
  readonly indexingStatus?: string | null
  readonly indexing?: { readonly completed?: number, readonly total?: number } | null
  readonly dataStates?: PartnerLifecycleSite['dataStates'] | null
  readonly accountStatus?: PartnerLifecycleAccount['status'] | null
  readonly updatedAt?: string | null
  readonly readAt?: number | null
}

const {
  source,
  siteId,
  site = null,
  gscdumpSiteId = undefined,
  gscData = null,
  gscStatusError = false,
  isLifecycleSettled = true,
  hold = null,
  gscAccountConnected = true,
  returnTo = '/pro/dashboard',
  crossHostSitemaps = null,
  indexNow = null,
  bing = null,
  googleIndexingApi = null,
  suppress = [],
  showSummary = false,
  probeMove = true,
  pending = false,
  now = undefined,
} = defineProps<{
  source: RequestIndexingSourceId
  siteId: string
  site?: SourceHealthSiteSnapshot | null
  gscdumpSiteId?: string | null
  gscData?: SourceHealthGscDataSnapshot | null
  gscStatusError?: boolean
  isLifecycleSettled?: boolean
  hold?: SiteHoldReason | null
  gscAccountConnected?: boolean
  returnTo?: string
  crossHostSitemaps?: CrossHostSitemapSignal | null
  indexNow?: SiteHealthIndexNowInput | null
  bing?: SiteHealthBingInput | null
  googleIndexingApi?: SiteHealthGoogleIndexingApiInput | null
  /** States already rendered by a page-specific card/alert above or below this banner. */
  suppress?: readonly SuppressibleSourceNotice[]
  /** Render a compact Source health summary strip across the Site's sources when any needs attention. */
  showSummary?: boolean
  /** Run the advisory moved-host probe on the client. */
  probeMove?: boolean
  pending?: boolean
  /** Deterministic clock override for tests. */
  now?: number
}>()

const emit = defineEmits<{ refresh: [] }>()

const resolvedGscdumpSiteId = computed(() => gscdumpSiteId !== undefined ? gscdumpSiteId : (site?.gscdumpSiteId ?? null))

const moveProbe = useSiteMoveProbe(
  () => siteId,
  { enabled: () => probeMove && Boolean(siteId && resolvedGscdumpSiteId.value) },
)

const siteMove = computed(() => classifySiteMove({
  activeHostSwitch: moveProbe.snapshot.value.activeHostSwitch,
  siteMove: moveProbe.snapshot.value.siteMove,
  hostSuggestion: moveProbe.snapshot.value.hostSuggestion,
  crossHostSitemaps,
}))

const hasLifecycleSnapshot = computed(() => Boolean(
  gscData
  && (
    gscData.dataStates
    || gscData.syncStatus
    || gscData.permissionLost
    || gscData.accessLoss
    || gscData.hasData
    || gscData.isComplete
    || gscData.isSyncing
    || gscData.sitemapStatus
    || gscData.indexingStatus
    || (gscData.daysSynced ?? 0) > 0
    || gscData.accountStatus
  ),
))

const report = computed(() => {
  const clock = now ?? Date.now()
  return projectSiteSourceHealth({
    site: site
      ? {
          id: site.id ?? siteId,
          domain: site.domain ?? null,
          url: site.url ?? null,
          gscdumpSiteId: resolvedGscdumpSiteId.value,
          syncStatus: site.syncStatus ?? null,
        }
      : null,
    gscAccountConnected,
    gscAccountStatus: gscData?.accountStatus ?? null,
    lifecycle: {
      settled: Boolean(isLifecycleSettled && (hasLifecycleSnapshot.value || hold || gscStatusError)),
      failed: gscStatusError,
      readAt: gscData?.readAt ?? clock,
      accountStatus: gscData?.accountStatus ?? null,
      dataStates: gscData?.dataStates ?? null,
      hold,
      syncStatus: gscData?.syncStatus ?? null,
      permissionLost: Boolean(gscData?.permissionLost),
      accessLoss: gscData?.accessLoss ?? null,
      gscPropertyUrl: gscData?.gscPropertyUrl ?? null,
      oldestDate: gscData?.oldestDate ?? null,
      newestDate: gscData?.newestDate ?? null,
      daysSynced: gscData?.daysSynced ?? 0,
      hasData: Boolean(gscData?.hasData),
      isComplete: Boolean(gscData?.isComplete),
      isSyncing: Boolean(gscData?.isSyncing),
      lastSyncAt: gscData?.lastSyncAt ?? null,
      updatedAt: gscData?.updatedAt ?? null,
      sitemapStatus: gscData?.sitemapStatus ?? null,
      indexingStatus: gscData?.indexingStatus ?? null,
      indexingCompleted: gscData?.indexing?.completed ?? 0,
      indexingTotal: gscData?.indexing?.total ?? 0,
    },
    siteMove: siteMove.value,
    indexNow,
    bing,
    googleIndexingApi,
  }, clock)
})

const gateContext = computed(() => ({
  siteId,
  returnTo,
  gscProperty: gscData?.gscPropertyUrl ?? null,
  pending,
}))

const rawGate = computed(() => projectSourceGate(source, report.value, gateContext.value))

const suppressedSet = computed(() => new Set<SuppressibleSourceNotice>(suppress))

const activeNotice = computed<ProShellSourceGateNotice | null>(() => {
  const view = report.value.sources[source].view
  const gate = rawGate.value
  const suppressed = suppressedSet.value

  if (gate._tag === 'Open') {
    if (!gate.notice)
      return null
    const lead = leadNotice(view)
    if (lead === 'paused' && suppressed.has('held'))
      return null
    if (lead === 'site_moved' && siteMove.value._tag === 'cross_host_sitemaps' && suppressed.has('cross_host'))
      return null
    if (lead === 'broken' && view._tag === 'ready' && view.access._tag === 'broken') {
      if (view.access.fault === 'permission_lost' && suppressed.has('permission_lost'))
        return null
      if (view.access.fault === 'property_unverified' && suppressed.has('property_unverified'))
        return null
    }
    if (lead === 'refresh_failed' && suppressed.has('sync_failed'))
      return null
    if (view._tag === 'no_data' && suppressed.has('empty'))
      return null
    return gate.notice
  }

  // Closed gate rendered as a banner notice so existing page frames stay intact
  // while never hiding unlinked / permission_lost / property_unverified / held /
  // site_moved / stale states behind a silent empty report.
  const screen = gate.screen
  if (view._tag === 'unknown' && view.why === 'not_read')
    return null
  if (view._tag === 'unknown' && view.why === 'read_failed' && suppressed.has('read_failed'))
    return null
  if (view._tag === 'not_applicable')
    return null
  if (view._tag === 'pending' && suppressed.has('waiting'))
    return null
  if (view._tag === 'paused' && suppressed.has('held'))
    return null
  if (view._tag === 'unconnected' && suppressed.has('unlinked'))
    return null
  if (view._tag === 'sync_failed') {
    if (view.region === 'access' && view.cause === 'permission_lost' && suppressed.has('permission_lost'))
      return null
    if (view.region === 'access' && view.cause === 'property_unverified' && suppressed.has('property_unverified'))
      return null
    if (view.region === 'access' && (view.cause === 'host_mismatch' || view.cause === 'site_moved') && siteMove.value._tag === 'cross_host_sitemaps' && suppressed.has('cross_host'))
      return null
    if (view.region === 'work' && suppressed.has('sync_failed'))
      return null
  }

  return {
    status: screen.kind === 'error' ? 'error' : screen.kind === 'setup' ? 'warning' : 'neutral',
    icon: screen.icon,
    title: screen.title,
    line: screen.line ?? screen.title,
    action: screen.action,
    note: screen.note,
  }
})

const bannerGate = computed<ProShellSourceGateState>(() => ({
  _tag: 'Open',
  notice: activeNotice.value,
}))

const summaryItems = computed(() =>
  showSummary
    ? projectSiteSourceSummary(report.value, gateContext.value)
        .filter(item => item.gate._tag === 'Open' || item.gate.screen.kind !== 'waiting' || item.gate.screen.label !== 'Checking')
    : [],
)

const visibleSummary = computed(() =>
  showSummary && summaryItems.value.some(item => item.needsAttention),
)
</script>

<template>
  <div
    v-if="activeNotice || visibleSummary"
    data-testid="site-source-health"
    :data-source="source"
    :data-site-move="siteMove._tag"
    class="space-y-3"
  >
    <ProShellSourceGate
      v-if="activeNotice"
      :gate="bannerGate"
      size="page"
      @run="emit('refresh')"
    />

    <div
      v-if="visibleSummary"
      class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-default bg-elevated px-3 py-2 text-xs"
      data-testid="site-source-health-summary"
    >
      <span class="font-medium text-muted">Source health</span>
      <ul class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <li v-for="item in summaryItems" :key="item.id" class="inline-flex items-center gap-1.5">
          <NuxtLink
            :to="item.to"
            class="text-default hover:underline"
          >
            {{ item.label }}
          </NuxtLink>
          <span
            v-if="item.gate._tag === 'Open' && !item.gate.notice"
            class="inline-flex items-center gap-1 text-muted"
          >
            <span class="size-1.5 rounded-full bg-success" aria-hidden="true" />
            <span>{{ item.stateLabel }}</span>
          </span>
          <ProShellSourceGate
            v-else-if="item.gate._tag === 'Closed'"
            :gate="item.gate"
            size="inline"
            @run="emit('refresh')"
          />
          <span
            v-else
            class="inline-flex items-center gap-1"
            :class="item.status === 'error' ? 'text-error' : item.status === 'warning' ? 'text-warning' : 'text-muted'"
          >
            <span
              class="size-1.5 rounded-full"
              :class="item.status === 'error' ? 'bg-error' : item.status === 'warning' ? 'bg-warning' : 'bg-muted'"
              aria-hidden="true"
            />
            <span>{{ item.stateLabel }}</span>
          </span>
        </li>
      </ul>
    </div>
  </div>
</template>
