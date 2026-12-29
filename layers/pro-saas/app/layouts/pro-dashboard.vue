<script setup lang="ts">
// The one dashboard shell. Every `/pro/dashboard/**` page renders through it
// (the pro-features module assigns this layout in `pages:extend`, so a page in a
// feature layer does not have to remember to).
//
// The chrome is `@nuxtseo/pro-shell`'s Dashboard frame: sidebar header and
// command palette trigger, the sidebar nav, the user menu, the page header and
// the Site switcher. This layout keeps what only this app knows: the Site read,
// the Search Console scope alert, the error boundary, and the nav source the
// frame reads.
//
// Sidebar bodies follow nuxtseo.com: the SAME component goes into `#sidebar`
// and `#mobile`, so the desktop rail and the drawer cannot diverge. Scope
// decides which body, not which shell: a Site in the route, or an account with
// exactly one Site, gets the Site nav; anything wider gets the fleet roster.
import type { FeedbackDrawerContext } from '@nuxtseo/pro-shell/shared/feedback'
import type { ProNavSite } from '#layers/pro-features/app/composables/useProSingleSiteNav'
import type { SiteLookup, SiteResource } from '#layers/pro-saas/shared/site-lookup'
import { provideIndexingSource } from '@nuxtseo/pro-indexing/app/composables/useIndexingSource'
import ProShellCommandPalette from '@nuxtseo/pro-shell/app/components/ProShellCommandPalette.vue'
import ProShellCommandPaletteTrigger from '@nuxtseo/pro-shell/app/components/ProShellCommandPaletteTrigger.vue'
import ProShellDashboardFrame from '@nuxtseo/pro-shell/app/components/ProShellDashboardFrame.vue'
import ProShellFeedbackDrawer from '@nuxtseo/pro-shell/app/components/ProShellFeedbackDrawer.vue'
import ProShellMobileNavTrigger from '@nuxtseo/pro-shell/app/components/ProShellMobileNavTrigger.vue'
import ProShellPageHeader from '@nuxtseo/pro-shell/app/components/ProShellPageHeader.vue'
import ProShellSidebarHeader from '@nuxtseo/pro-shell/app/components/ProShellSidebarHeader.vue'
import ProShellSiteSwitcher from '@nuxtseo/pro-shell/app/components/ProShellSiteSwitcher.vue'
import ProShellUserMenu from '@nuxtseo/pro-shell/app/components/ProShellUserMenu.vue'
import { useProShellRoute } from '@nuxtseo/pro-shell/app/composables/useProShellRoute'
import { useEventListener } from '@vueuse/core'
import { fetchSites } from '~~/layers/core/app/composables/fetch'
import { useRequestIndexingSource } from '#layers/indexing/app/composables/useRequestIndexingSource'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import EntitySheetHost from '#layers/pro-gsc/app/components/pro/EntitySheetHost.vue'
import { parseGscConnectReturn } from '#layers/pro-gsc/shared/gsc-grant'
import { projectGscIntegrationState } from '#layers/pro-gsc/shared/gsc-integration-state'
import { resolveGscConnection } from '#layers/pro-saas/shared/onboarding'
import { MISSING_SITE_PATH, readSiteLookup, readSiteRouteId, siteLookupKey } from '#layers/pro-saas/shared/site-lookup'
import { useProFeedback } from '../composables/useProFeedback'
import { useProHeaderMenu } from '../composables/useProHeaderMenu'
import { provideProNavSource } from '../composables/useProNavSource'
import { useProUserMenu } from '../composables/useProUserMenu'
import { getRecentClientErrors } from '../utils/client-error-buffer'
import { shouldOpenFeedbackShortcut } from '../utils/feedback-shortcut'
import { proCurrentSiteCommandGroup, proFleetCommandGroup } from '../utils/pro-command-palette'
import { proNavSiteRef } from '../utils/pro-shell-sites'

const route = useRoute()
const router = useRouter()

// Provide Request Indexing's IndexingSource only inside the dashboard layout
// instead of a global Nuxt plugin, so signed-out and marketing routes never
// bundle `@gscdump/sdk`, `@gscdump/contracts`, or `zod` into `#entry`.
provideIndexingSource(useRequestIndexingSource())
const isDev = import.meta.dev
const featureFlags = computed(() => readProFeatureFlags(useRuntimeConfig().public))

// Compact dashboard type, flat cards and tabular figures, as nuxtseo.com's
// `ProDashboardShell` sets them. The class goes on `<html>` because the
// palette keys on `.light.dashboard-theme` / `.dark.dashboard-theme`, and the
// colour-mode class only ever lands there.
useHead({ htmlAttrs: { class: 'dashboard-theme' } })

// Every Search Console connect link returns to a dashboard page. When Google
// gave no Search Console scope, the callback marks that page with
// `?error=gsc_scope_missing`, so the shell is the one place that says so. A
// returning user carries no marker; gscdump's `scope_missing`, read into the
// session, says it for them. The retry returns to the same page without the
// marker.
const { session } = useUserSession()
const gscConnection = computed(() => resolveGscConnection({
  gscdumpConnected: !!session.value?.gscdumpConnected,
  accountStatus: session.value?.gscdumpAccountStatus ?? null,
  error: route.query.error,
}))
const gscScopeMissing = computed(() => gscConnection.value._tag === 'ScopeMissing')
// A first grant that came back cancelled or failed. A connected account that
// cancels a later step-up keeps its grant, so it sees no alert.
const gscConnectReturn = computed(() => gscConnection.value._tag === 'NotConnected' ? parseGscConnectReturn(route.query.error) : null)
const gscIntegration = computed(() => projectGscIntegrationState({
  sessionConnected: !!(session.value?.gscConnected ?? session.value?.gscdumpConnected),
  accountStatus: session.value?.gscdumpAccountStatus ?? null,
  queryStatus: 'idle',
}))
const gscReconnectReason = computed(() => gscIntegration.value._tag === 'reconnect-required' ? gscIntegration.value.reason : null)
const gscRetryTo = computed(() => {
  const { error: _error, ...query } = route.query
  return router.resolve({ path: route.path, query, hash: route.hash }).fullPath
})

const routeSiteId = computed(() => readSiteRouteId(route.params))

// Site scope, nuxtseo.com's `pro-site-dashboard` shape (ADR-0012): the layout
// is the one place that derives the Site from the route. It reads it once,
// provides it, and owns what happens when the read does not come back.
//
// The roster and the Site read do not depend on each other. Awaiting them one
// after the other added the Site read's whole round trip to every Site page
// before it could render, so both start here and the layout waits once.
const proFetch = useProFetch()
const [
  { data: siteData, status: sitesStatus },
  { data: siteLookup, status: siteLookupStatus, refresh: refreshSiteLookup },
] = await Promise.all([
  fetchSites(),
  // Keep `immediate: true` (default) on this reactive-key `useAsyncData`:
  // Nuxt 4's sync key watcher skips execution on key changes when
  // `immediate` is false, leaving SPA navigations from `/pro/dashboard` to
  // `/pro/dashboard/sites/:id/*` stuck at `idle` forever.
  useAsyncData<SiteLookup | null>(
    () => siteLookupKey(routeSiteId.value || 'none'),
    () => routeSiteId.value ? readSiteLookup(url => proFetch(url), routeSiteId.value) : Promise.resolve(null),
    { watch: [routeSiteId], dedupe: 'defer' },
  ),
])
const sites = computed<ProNavSite[]>(() => (siteData.value?.sites ?? []) as ProNavSite[])
const sitesLoading = computed(() => sitesStatus.value === 'pending')
const singleSite = computed(() => sites.value.length === 1)

const site = computed<SiteResource | null>(() => {
  const found = siteLookup.value?._tag === 'Found' ? siteLookup.value.site : null
  const id = routeSiteId.value
  return found && id && (found.publicId === id || found.id === id) ? found : null
})

/**
 * The Site the sidebar is scoped to, or `null` for the fleet.
 *
 * A Site in the route always wins, even before the roster arrives: the sidebar
 * would otherwise render the fleet list for a beat on every deep link and then
 * swap under the reader's cursor. The roster row names the Site, as the
 * sidebar always has; the layout's own read covers a Site the roster lacks.
 * An account with a single Site collapses to the same body, so the sidebar
 * never flips when crossing shells.
 */
const scopedSite = computed<ProNavSite | null>(() => {
  const id = routeSiteId.value
  if (id)
    return sites.value.find(row => proNavSiteRef(row) === id) ?? (site.value as ProNavSite | null) ?? { publicId: id }
  return singleSite.value ? sites.value[0]! : null
})

const paletteCommandGroups = computed(() => {
  const currentGroup = proCurrentSiteCommandGroup(scopedSite.value, featureFlags.value)
  const fleetGroup = proFleetCommandGroup(featureFlags.value)
  return currentGroup ? [currentGroup, fleetGroup] : [fleetGroup]
})

const liveSiteRef = computed(() => {
  if (!routeSiteId.value)
    return singleSite.value ? proNavSiteRef(sites.value[0]!) : null
  const selected = site.value
  return selected && selected.id === routeSiteId.value ? selected.publicId ?? routeSiteId.value : routeSiteId.value
})
const dashboardTo = useProShellRoute()('dashboard') ?? '/pro/dashboard'

const siteStatus = computed(() => {
  if (!routeSiteId.value)
    return 'idle'
  // A missing Site is on its way to the Sites list, so its page waits.
  if (siteLookup.value?._tag === 'NotFound')
    return 'pending'
  if (siteLookup.value?._tag === 'Unavailable')
    return 'error'
  return siteLookupStatus.value
})
// An id that names no Site used to fall through as "this Site is not connected
// yet", which put the sample-data shell on screen for a Site that does not
// exist. As nuxtseo.com does, a vanished Site sends the reader to the Sites
// list, which lists what the Team can still open.
if (siteLookup.value?._tag === 'NotFound')
  await navigateTo(MISSING_SITE_PATH, { replace: true })
watch(siteLookup, (value) => {
  if (value?._tag === 'NotFound')
    void navigateTo(MISSING_SITE_PATH, { replace: true })
})

provide('site', site)
provide('siteStatus', siteStatus)
provide('refreshSite', refreshSiteLookup)

// Send feedback opens from the page header, the user menu, the `?` keyboard
// shortcut, and the dashboard Next steps card. One instance feeds the nav
// source and the drawer so marking History seen clears the unread dot without
// waiting for a reload.
const feedback = useProFeedback()
feedback.registerDrawerHost()
const feedbackOpen = feedback.isOpen
const feedbackContext = computed<FeedbackDrawerContext>(() => feedback.resolveContext({
  path: route.path,
  siteId: routeSiteId.value ? (site.value?.publicId ?? routeSiteId.value) : undefined,
}))
const feedbackAccount = computed(() => session.value?.user
  ? { email: session.value.user.email ?? null, id: session.value.user.id != null ? String(session.value.user.id) : null }
  : null)
if (import.meta.client) {
  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (!shouldOpenFeedbackShortcut(event))
      return
    event.preventDefault()
    if (!feedbackOpen.value)
      feedback.open()
  })
}
onMounted(() => {
  feedback.prefetchUnread()
})

// The frame, the switcher, the sidebar gates, the page header, and the user menu read this.
provideProNavSource({
  sites: computed(() => sitesLoading.value && !siteData.value ? null : sites.value),
  scopedSite,
  routeSiteRef: routeSiteId,
  openFeedback: context => feedback.open(context),
  feedbackUnreadCount: feedback.unreadCount,
})

const { items: userMenu } = useProUserMenu({ singleSite })

/**
 * The dashboard's one `h1`, drawn by `ProShellPageHeader`, as nuxtseo.com's
 * `pro-dashboard` layout draws it.
 *
 * This app's pages are flat (no parent feature route wrapping a
 * `<NuxtPage>`), so the shell is the one place that mounts the header. Titles
 * come from `definePageMeta({ title })`; a detail page overrides it with
 * `definePageMeta({ proHeader })`, whose ancestors extend the title trail.
 * The error page renders inside this layout and names the error in its own
 * heading, so the header steps aside for it.
 */
const { title: headerMetaTitle, crumbs: headerMetaCrumbs } = useProHeaderPageMeta()
const headerAncestorCrumbs = computed(() => headerMetaCrumbs.value.slice(0, -1))
const { groups: headerMenuGroups } = useProHeaderMenu()
const nuxtError = useError()
const headerTitle = computed(() => {
  if (nuxtError.value)
    return null
  const title = headerMetaTitle.value ?? route.meta.title
  return typeof title === 'string' && title ? title : null
})

// Surface (do not swallow) a page render error the boundary caught, so it
// still reaches the console and Sentry with the route that threw. The router's
// route, not `route`: a page that throws on arrival never finishes, so the
// Nuxt route still names the page before it.
function onPageError(error: unknown) {
  console.error(`[pro-dashboard] page render error on ${router.currentRoute.value.fullPath}:`, error)
}
</script>

<template>
  <ProShellDashboardFrame>
    <template #brand>
      <div class="flex min-w-0 items-center gap-1.5">
        <ProShellSidebarHeader :to="dashboardTo" :search="false">
          <template #brand-mark>
            <OgBrand :size="22" semantic />
          </template>
        </ProShellSidebarHeader>
        <span class="shrink-0 px-0.5 text-xs font-medium text-dimmed">Beta</span>
        <ProShellCommandPaletteTrigger class="h-7 min-w-0 flex-1 gap-1.5! px-2!" />
      </div>
    </template>

    <template #brand-mark>
      <OgBrand :size="22" semantic />
    </template>

    <template #sidebar>
      <ProSingleSiteSidebarNav v-if="scopedSite" :site="scopedSite" class="min-h-full flex-1" />
      <ProFleetSidebarNav v-else :sites="sites" :loading="sitesLoading" class="min-h-full flex-1" />
    </template>

    <template #mobile="{ closeNav }">
      <div class="flex min-w-0 flex-1 flex-col">
        <ProSingleSiteSidebarNav v-if="scopedSite" :site="scopedSite" class="flex-1" @navigate="closeNav" />
        <ProFleetSidebarNav v-else :sites="sites" :loading="sitesLoading" class="flex-1" @navigate="closeNav" />
        <ProShellUserMenu variant="drawer" :items="userMenu" @navigate="closeNav" />
      </div>
    </template>

    <template #footer>
      <ProShellUserMenu :items="userMenu" />
    </template>

    <template #command-palette>
      <ProShellCommandPalette site-commands :groups="paletteCommandGroups" :group-order="{ _tag: 'SiteGroupsFirst' }" />
    </template>

    <!-- Sticky, so the Site crumb survives scrolling. `v-show`, never `v-if`:
         toggling the header must not remount the Site switcher on every
         navigation between a titled and an untitled route. -->
    <ProShellPageHeader
      v-show="headerTitle"
      sticky
      :title="headerTitle ?? ''"
      :crumbs="headerAncestorCrumbs"
      :menu-groups="headerMenuGroups"
    >
      <template #actions>
        <span id="site-activity-control" />
      </template>
      <template v-if="routeSiteId" #crumb>
        <ProShellSiteSwitcher />
      </template>
    </ProShellPageHeader>

    <div class="pro-container pt-4 pb-10 sm:pt-5">
      <!-- With no header on screen, a phone has no other way to the drawer. -->
      <ProShellMobileNavTrigger v-if="!headerTitle" class="mb-4" />

      <ProAdminViewBanner class="mb-6" />
      <ProGscScopeMissingAlert v-if="gscScopeMissing" :retry-to="gscRetryTo" class="mb-6" />
      <ProGscConnectReturnAlert v-else-if="gscConnectReturn" :result="gscConnectReturn" :retry-to="gscRetryTo" class="mb-6" />
      <ProGscReconnectAlert v-else-if="gscReconnectReason" :reason="gscReconnectReason" :retry-to="gscRetryTo" class="mb-6" />

      <ClientOnly>
        <ProLiveWork
          :key="JSON.stringify([session?.user?.id, session?.user?.currentTeamId, liveSiteRef])"
          :site-ref="liveSiteRef"
          :in-header="!!headerTitle"
        />
      </ClientOnly>

      <UiEmptyState
        v-if="siteStatus === 'error'"
        icon="error"
        title="This Site could not be loaded"
        description="The request for this Site failed. Nothing here is out of date; the read did not come back."
      >
        <UButton color="primary" @click="$router.go(0)">
          Try again
        </UButton>
      </UiEmptyState>
      <!-- A page that throws while it renders keeps the sidebar and the
           header: the boundary swaps only the page for this notice, until the
           next navigation. -->
      <ProPageErrorBoundary v-else @error="onPageError">
        <div v-if="route.meta.settingsRail" class="grid gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
          <ProSettingsNav />
          <div class="min-w-0">
            <slot />
          </div>
        </div>
        <slot v-else />
        <template #error="{ error, clearError }">
          <UiAlert
            status="error"
            icon="caution"
            title="This page didn't load"
            :description="isDev ? String(error) : 'Try again. If the error returns, reload the dashboard.'"
          >
            <template #action>
              <div class="flex shrink-0 gap-2">
                <UiButton size="xs" purpose="secondary" icon="refresh" @click="clearError">
                  Try again
                </UiButton>
                <UiButton size="xs" purpose="quiet" @click="reloadNuxtApp({ persistState: false })">
                  Reload
                </UiButton>
              </div>
            </template>
          </UiAlert>
        </template>
      </ProPageErrorBoundary>
    </div>

    <ProShellFeedbackDrawer
      v-model:open="feedbackOpen"
      :context="feedbackContext"
      :account="feedbackAccount"
      :submit="feedback.submit"
      :load-history="feedback.loadHistory"
      :unread-count="feedback.unreadCount.value"
      :collect-client-errors="getRecentClientErrors"
      @history-seen="feedback.markHistorySeen"
    >
      <template #footer="{ replyAddress }">
        <div class="flex items-start gap-2.5">
          <img
            src="https://avatars.githubusercontent.com/u/5326365?v=4"
            alt=""
            width="32"
            height="32"
            loading="lazy"
            referrerpolicy="no-referrer"
            class="size-8 shrink-0 rounded-full bg-muted object-cover ring-1 ring-default"
          >
          <div class="min-w-0 space-y-1 text-xs leading-relaxed text-muted">
            <p>Harlan Wilton reads your feedback.</p>
            <p v-if="feedbackAccount?.email">
              Replies to feedback go to <span class="break-all font-mono">{{ replyAddress }}</span>.
            </p>
            <p>
              For private support, email <a href="mailto:harlan@harlanzw.com" class="break-all text-default underline" translate="no">harlan@harlanzw.com</a>. Harlan usually replies within two business days.
            </p>
          </div>
        </div>
      </template>
    </ProShellFeedbackDrawer>
    <EntitySheetHost v-if="routeSiteId" />
  </ProShellDashboardFrame>
</template>
