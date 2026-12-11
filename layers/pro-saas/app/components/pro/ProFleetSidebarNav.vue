<script setup lang="ts">
// The fleet sidebar body: Dashboard, Sites roster, Across Sites (Search Console
// and Bing accordions matching gscdump.com), then the Manage rail.
//
// Rendered only when the resolved scope is more than one Site. At n=1 the
// layout mounts `ProSingleSiteSidebarNav` instead, so a one-Site account never
// sees a list of one and the sidebar never flips when crossing shells.
import type { UiNavLink } from '@nuxtseo/design-system/app/shared/nav'
import type { ProShellNavManifest } from '@nuxtseo/pro-shell/shared/nav'
import type { ProNavSite } from '#layers/pro-features/app/composables/useProSingleSiteNav'
import type { SiteSyncStatus } from '#layers/pro-saas/shared/site-sync'
import { SEARCH_CONSOLE, WEBMASTER_TOOLS } from '@nuxtseo/pro-search/shared/navigation'
import ProShellSidebarNav from '@nuxtseo/pro-shell/app/components/ProShellSidebarNav.vue'
import { useProShellRoute } from '@nuxtseo/pro-shell/app/composables/useProShellRoute'
import { pathNavItems } from '@nuxtseo/pro-shell/shared/nav'
import { computed } from 'vue'
import { NuxtLink, UiFavicon, UiIcon, UiNavList, UiSkeleton } from '#components'
import { useProNavSetupBadges } from '#layers/pro-features/app/composables/useProNavSetupBadges'
import { integrationsRailLinks } from '#layers/pro-features/app/utils/integrations-pending'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { HELD_LABEL, HELD_TITLE } from '#layers/pro-gsc/shared/entitlement-copy'
import { isFleetBingIndexingPath, isFleetBingPerformancePath } from '#layers/pro-gsc/shared/fleet-bing'
import { isFleetSearchConsolePath } from '#layers/pro-gsc/shared/fleet-search-console-dimensions'
import { selectSidebarSites } from '#layers/pro-saas/shared/site-roster'

const { sites, loading = false } = defineProps<{
  sites: ProNavSite[]
  loading?: boolean
}>()

const emit = defineEmits<{ navigate: [] }>()

const resolveRoute = useProShellRoute()
const dashboardTo = resolveRoute('dashboard') ?? '/pro/dashboard'
const sitesTo = resolveRoute('sites') ?? '/pro/dashboard/sites'
const addSiteTo = resolveRoute('addSite')

const { integrationsSetup } = useProNavSetupBadges()
const features = readProFeatureFlags(useRuntimeConfig().public)

const manifest = computed<ProShellNavManifest>(() => ({
  pinnedLabel: 'Team',
  pinned: [
    { id: 'dashboard', label: 'Dashboard', icon: 'home', target: { _tag: 'Route', name: 'dashboard' }, active: (p: string) => p === dashboardTo },
  ],
  railLabel: 'Manage',
  rail: [
    ...pathNavItems(integrationsRailLinks(integrationsSetup.value)),
    {
      id: 'developers',
      label: 'Agent setup',
      icon: 'terminal',
      target: { _tag: 'Route', name: 'developers' },
      active: (p: string) => p === '/pro/dashboard/developers' || p.startsWith('/pro/dashboard/developers/'),
    },
    { id: 'sites', label: 'Manage Sites', icon: 'settings', target: { _tag: 'Route', name: 'sites' }, active: (p: string) => p === sitesTo },
  ],
}))

function hostnameOf(value: string): string {
  try {
    return new URL(value.startsWith('http') ? value : `https://${value}`).hostname
  }
  catch {
    return value
  }
}

const route = useRoute()

interface FleetSiteLink extends UiNavLink {
  domain: string
  hold?: string | null
  syncStatus?: SiteSyncStatus | null
}

const siteLinks = computed<FleetSiteLink[]>(() => sites.map((site) => {
  const ref = site.publicId ?? site.siteId ?? site.id ?? ''
  const raw = site.domain || site.url || site.property || ''
  const domain = raw ? hostnameOf(raw) : ''
  const to = resolveRoute('siteOverview', { site: ref }) ?? `/pro/dashboard/sites/${ref}`
  return {
    label: site.name || domain || 'Site',
    to,
    domain,
    hold: site.hold ?? null,
    syncStatus: site.syncStatus ?? null,
    ...(site.hold ? { badge: HELD_LABEL, badgeColor: 'warning' as const, title: HELD_TITLE } : {}),
    active: (path: string) => path === to || path.startsWith(`${to}/`),
  }
}))

const sidebarRoster = computed(() => selectSidebarSites(siteLinks.value, { activePath: route.path }))

const showAcrossSites = computed(() => siteLinks.value.length >= 2)

const gscCollapsed = useCookie<boolean>('ri:fleet-gsc-collapse-v1', {
  default: () => true,
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
  path: '/',
})

const gscPerformanceActive = computed(() => isFleetSearchConsolePath(route.path))
const gscIndexingActive = computed(() => route.path === '/pro/dashboard/indexing' || route.path.startsWith('/pro/dashboard/indexing/'))
const gscSectionActive = computed(() => gscPerformanceActive.value || gscIndexingActive.value)
const gscExpanded = computed(() => gscSectionActive.value || !gscCollapsed.value)

function toggleGsc() {
  gscCollapsed.value = gscExpanded.value
}

const bingCollapsed = useCookie<boolean>('ri:fleet-bing-collapse-v1', {
  default: () => true,
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
  path: '/',
})

const bingPerformanceActive = computed(() => isFleetBingPerformancePath(route.path))
const bingIndexingActive = computed(() => isFleetBingIndexingPath(route.path))
const bingSectionActive = computed(() => bingPerformanceActive.value || bingIndexingActive.value)
const bingExpanded = computed(() => bingSectionActive.value || !bingCollapsed.value)

function toggleBing() {
  bingCollapsed.value = bingExpanded.value
}
</script>

<template>
  <ProShellSidebarNav :manifest="manifest" @navigate="emit('navigate')">
    <template #middle>
      <div class="flex flex-col gap-4">
        <div>
          <div class="mb-0.5 flex items-center justify-between px-1 lg:mb-1.5">
            <span class="text-sm font-medium text-dimmed lg:text-xs dark:text-muted">Sites</span>
            <NuxtLink
              v-if="addSiteTo"
              :to="addSiteTo"
              aria-label="Connect a Site"
              class="flex size-11 items-center justify-center rounded text-dimmed transition-colors hover:bg-elevated hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:size-6"
              @click="emit('navigate')"
            >
              <UiIcon name="add" class="size-3.5" aria-hidden="true" />
            </NuxtLink>
          </div>
          <!-- A roster that has not arrived yet is three rows of nothing, not an
               empty list: an empty list reads as "you have no sites". -->
          <div v-if="loading && !siteLinks.length" class="space-y-1 px-1" aria-hidden="true">
            <UiSkeleton v-for="n in 3" :key="n" type="block" class="h-7 w-full rounded" />
          </div>
          <p v-else-if="!siteLinks.length" class="px-1 text-sm text-muted">
            No Sites yet.
          </p>
          <template v-else>
            <UiNavList
              variant="sidebar"
              tone="default"
              label="Sites"
              :links="sidebarRoster.visible"
              @click="emit('navigate')"
            >
              <template #icon="{ link }">
                <span class="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border border-default bg-default">
                  <UiFavicon :domain="(link as FleetSiteLink).domain" :size="12" decorative class="shrink-0" />
                </span>
              </template>
            </UiNavList>
            <NuxtLink
              v-if="sidebarRoster.capped"
              :to="sitesTo"
              class="mt-1 flex items-center justify-between rounded-md px-2 py-1.5 text-sm font-medium text-muted transition-colors hover:bg-elevated hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              @click="emit('navigate')"
            >
              <span>View all {{ sidebarRoster.total }} Sites</span>
              <UiIcon name="chevron-right" class="size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
            </NuxtLink>
          </template>
        </div>

        <div v-if="showAcrossSites" class="shrink-0">
          <div class="mb-1 px-2 text-sm font-medium text-dimmed lg:text-xs dark:text-muted">
            Across Sites
          </div>
          <nav aria-label="Across Sites" class="space-y-0.5">
            <div>
              <button
                type="button"
                class="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                :class="gscSectionActive ? 'font-medium text-highlighted' : 'text-default dark:text-toned'"
                :aria-expanded="gscExpanded"
                @click="toggleGsc"
              >
                <UiIcon
                  :name="SEARCH_CONSOLE.icon"
                  class="size-4 shrink-0"
                  :class="gscSectionActive ? 'text-highlighted' : 'text-muted'"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate">Search Console</span>
                <UiIcon
                  name="chevron-right"
                  class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
                  :class="gscExpanded ? 'rotate-90' : ''"
                  aria-hidden="true"
                />
              </button>
              <div
                v-if="gscExpanded"
                class="mt-0.5 ml-3 space-y-0.5 border-l border-default pl-2"
              >
                <NuxtLink
                  to="/pro/dashboard/search-console/overview"
                  :aria-current="gscPerformanceActive ? 'page' : undefined"
                  class="relative flex min-h-11 items-center rounded-md border px-2 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                  :class="gscPerformanceActive
                    ? 'border-default bg-elevated font-medium text-highlighted'
                    : 'border-transparent text-muted hover:bg-muted hover:text-highlighted'"
                  @click="emit('navigate')"
                >
                  <span
                    v-if="gscPerformanceActive"
                    class="absolute top-1.5 bottom-1.5 -left-2.5 w-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  Performance
                </NuxtLink>
                <NuxtLink
                  to="/pro/dashboard/indexing"
                  :aria-current="gscIndexingActive ? 'page' : undefined"
                  class="relative flex min-h-11 items-center rounded-md border px-2 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                  :class="gscIndexingActive
                    ? 'border-default bg-elevated font-medium text-highlighted'
                    : 'border-transparent text-muted hover:bg-muted hover:text-highlighted'"
                  @click="emit('navigate')"
                >
                  <span
                    v-if="gscIndexingActive"
                    class="absolute top-1.5 bottom-1.5 -left-2.5 w-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  Indexing
                </NuxtLink>
              </div>
            </div>

            <div v-if="features.bing">
              <button
                type="button"
                class="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                :class="bingSectionActive ? 'font-medium text-highlighted' : 'text-default dark:text-toned'"
                :aria-expanded="bingExpanded"
                @click="toggleBing"
              >
                <UiIcon
                  :name="WEBMASTER_TOOLS.icon"
                  class="size-4 shrink-0"
                  :class="bingSectionActive ? 'text-highlighted' : 'text-muted'"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate">Bing</span>
                <UiIcon
                  name="chevron-right"
                  class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
                  :class="bingExpanded ? 'rotate-90' : ''"
                  aria-hidden="true"
                />
              </button>
              <div
                v-if="bingExpanded"
                class="mt-0.5 ml-3 space-y-0.5 border-l border-default pl-2"
              >
                <NuxtLink
                  to="/pro/dashboard/webmaster-tools/overview"
                  :aria-current="bingPerformanceActive ? 'page' : undefined"
                  class="relative flex min-h-11 items-center rounded-md border px-2 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                  :class="bingPerformanceActive
                    ? 'border-default bg-elevated font-medium text-highlighted'
                    : 'border-transparent text-muted hover:bg-muted hover:text-highlighted'"
                  @click="emit('navigate')"
                >
                  <span
                    v-if="bingPerformanceActive"
                    class="absolute top-1.5 bottom-1.5 -left-2.5 w-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  Performance
                </NuxtLink>
                <NuxtLink
                  to="/pro/dashboard/webmaster-tools/indexing"
                  :aria-current="bingIndexingActive ? 'page' : undefined"
                  class="relative flex min-h-11 items-center rounded-md border px-2 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:min-h-0"
                  :class="bingIndexingActive
                    ? 'border-default bg-elevated font-medium text-highlighted'
                    : 'border-transparent text-muted hover:bg-muted hover:text-highlighted'"
                  @click="emit('navigate')"
                >
                  <span
                    v-if="bingIndexingActive"
                    class="absolute top-1.5 bottom-1.5 -left-2.5 w-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  Indexing
                </NuxtLink>
              </div>
            </div>
          </nav>
        </div>
      </div>
    </template>
  </ProShellSidebarNav>
</template>
