<script lang="ts" setup>
import { onMounted } from 'vue'
import { useProGscdumpSitemaps } from '#layers/pro-gsc/app/composables/useProGscdump'
import { useRemoveSite } from '#layers/pro-saas/app/composables/useRemoveSite'
import { CONNECT_SITE_ROUTE } from '#layers/pro-saas/shared/onboarding'
import { MISSING_SITE_PATH } from '#layers/pro-saas/shared/site-lookup'

definePageMeta({
  proTab: { feature: 'settings', label: 'Site settings', icon: 'i-heroicons-cog', order: 90 },
  title: 'Site settings',
  icon: 'i-heroicons-cog',
})

const { site, siteId, siteName, gscdumpSiteId } = useSite('Site settings')

// The Sitemaps page reads Search Console through gscdump. This panel used to
// read `sites.sitemaps`, a column nothing writes any more, so a site with a
// live sitemap reported none here. One source, one answer.
const {
  data: sitemapsData,
  status: sitemapsStatus,
  error: sitemapsError,
} = useProGscdumpSitemaps(computed(() => gscdumpSiteId.value ?? undefined))

const sitemaps = computed(() => sitemapsData.value?.sitemaps ?? [])
const sitemapsLoading = computed(() =>
  Boolean(gscdumpSiteId.value)
  && !sitemapsData.value
  && !sitemapsError.value
  && (sitemapsStatus.value === 'idle' || sitemapsStatus.value === 'pending'),
)

interface HostSwitchStatus {
  id: string
  fromHost: string
  toHost: string
  state: 'pending_collection' | 'promoting' | 'completed' | 'failed' | 'aborted'
  lastError: string | null
}

const toast = useToast()
const confirmOpen = ref(false)
const { removeSite: removeSiteById, removing } = useRemoveSite()
const hostSuggestion = ref<{ _tag: 'host-redirects', from: string, to: string } | null>(null)
const domainMove = ref<{ _tag: 'DomainMoved', from: string, to: string, status?: 301 | 308 } | null>(null)
const activeHostSwitch = ref<HostSwitchStatus | null>(null)
const switchingHost = ref(false)

onMounted(() => {
  watch(siteId, async (id, _previous, onCleanup) => {
    hostSuggestion.value = null
    domainMove.value = null
    activeHostSwitch.value = null
    if (!id)
      return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const [suggestionRes, switchRes] = await Promise.all([
      $fetch<{
        hostSuggestion?: { _tag: 'host-redirects', from: string, to: string } | null
        siteMove?: { _tag: 'CanonicalRedirect' | 'DomainMoved', from: string, to: string, status?: 301 | 308 } | null
      }>(
        `/api/pro/sites/${encodeURIComponent(id)}/gsc-host-suggestion`,
        { signal: controller.signal },
      ).catch(() => {
        // Advisory host-redirect hint; settings stay usable when the probe fails or aborts.
        return null
      }),
      $fetch<{ hostSwitch?: HostSwitchStatus | null }>(
        `/api/pro/sites/${encodeURIComponent(id)}/gsc-host-switch`,
        { signal: controller.signal },
      ).catch(() => {
        // Advisory active-switch status; settings stay usable when the read fails or aborts.
        return null
      }),
    ])
    if (controller.signal.aborted || siteId.value !== id)
      return
    const currentSwitch = switchRes?.hostSwitch ?? null
    if (currentSwitch && (currentSwitch.state === 'pending_collection' || currentSwitch.state === 'promoting'))
      activeHostSwitch.value = currentSwitch
    const move = suggestionRes?.siteMove
    if (suggestionRes?.hostSuggestion?._tag === 'host-redirects')
      hostSuggestion.value = suggestionRes.hostSuggestion
    else if (move?._tag === 'DomainMoved')
      domainMove.value = { _tag: 'DomainMoved', from: move.from, to: move.to, status: move.status }
  }, { immediate: true })
})

async function startHostSwitch(targetHost: string) {
  const id = siteId.value
  if (switchingHost.value || !id)
    return
  switchingHost.value = true
  try {
    const res = await $fetch<{ hostSwitch?: HostSwitchStatus | null }>(
      `/api/pro/sites/${encodeURIComponent(id)}/gsc-host-switch`,
      { method: 'POST', body: { targetHost } },
    )
    if (siteId.value !== id)
      return
    if (res.hostSwitch)
      activeHostSwitch.value = res.hostSwitch
    toast.add({
      title: `Switching to ${targetHost}`,
      description: 'Preparing Search Console data for the canonical host. Current reports stay active until cutover completes.',
      color: 'success',
    })
  }
  catch (error: unknown) {
    if (siteId.value !== id)
      return
    const message = (error as { data?: { message?: string }, message?: string })?.data?.message
      ?? 'Could not start host switch. Try again.'
    toast.add({ title: 'Host switch could not start', description: message, color: 'error' })
  }
  finally {
    switchingHost.value = false
  }
}

async function removeSite() {
  const name = siteName.value
  const result = await removeSiteById(siteId.value)
  if (result._tag === 'Err') {
    toast.add({ title: 'Site could not be removed', description: result.message, color: 'error' })
    return
  }

  confirmOpen.value = false
  toast.add({ title: 'Site removed', description: `${name} is no longer connected.`, color: 'success' })
  // The Sites list, as nuxtseo.com does, never the Overview. The Overview sends
  // an account with one Site into that Site, so it is the one page that can
  // bounce the reader back to a Site that is gone.
  await navigateTo(MISSING_SITE_PATH, { replace: true })
}
</script>

<template>
  <div class="max-w-2xl space-y-7">
    <div id="canonical-host">
      <CardTitle>Site</CardTitle>
      <UiAlert
        v-if="activeHostSwitch"
        status="info"
        icon="i-lucide-refresh-cw"
        class="mb-4"
        :title="`Switching registered host from ${activeHostSwitch.fromHost} to ${activeHostSwitch.toHost}`"
        description="Preparing Search Console data for the canonical host. Current reports stay active until cutover completes."
        data-testid="site-host-switch-progress"
      />
      <UiAlert
        v-else-if="hostSuggestion"
        status="warning"
        icon="i-lucide-corner-up-right"
        class="mb-4"
        :title="`${hostSuggestion.from} redirects to ${hostSuggestion.to}`"
        :description="`Search Console metrics, sitemaps, and automatic IndexNow sending are scoped to ${hostSuggestion.from}. Switch this Site to ${hostSuggestion.to} to track the canonical host.`"
        data-testid="site-host-redirect-warning"
      >
        <template #action>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              v-if="gscdumpSiteId"
              size="xs"
              color="primary"
              :loading="switchingHost"
              @click="startHostSwitch(hostSuggestion.to)"
            >
              Switch to {{ hostSuggestion.to }}
            </UButton>
            <UButton size="xs" color="neutral" variant="outline" :to="CONNECT_SITE_ROUTE">
              Connect {{ hostSuggestion.to }}
            </UButton>
          </div>
        </template>
      </UiAlert>
      <UiAlert
        v-else-if="domainMove"
        status="warning"
        icon="i-lucide-corner-up-right"
        class="mb-4"
        :title="`${domainMove.from} permanently redirects to ${domainMove.to}`"
        :description="`This address redirects permanently to ${domainMove.to}. Connect ${domainMove.to} as a Site to track Search Console data and indexing at the new address.`"
        data-testid="site-domain-moved-warning"
      >
        <template #action>
          <UButton size="xs" color="primary" :to="CONNECT_SITE_ROUTE">
            Connect {{ domainMove.to }}
          </UButton>
        </template>
      </UiAlert>
      <UiCard>
        <dl class="space-y-4 text-sm">
          <div>
            <dt class="text-muted">
              Name
            </dt>
            <dd class="font-medium">
              {{ siteName }}
            </dd>
          </div>
          <div>
            <dt class="text-muted">
              Search Console property
            </dt>
            <dd class="font-mono text-xs break-all">
              {{ site?.property }}
            </dd>
          </div>
          <div>
            <dt class="text-muted">
              Sitemaps
            </dt>
            <dd v-if="sitemapsLoading" class="text-muted">
              Loading sitemaps from Search Console.
            </dd>
            <dd v-else-if="sitemapsError" class="text-muted">
              Search Console sitemaps could not be loaded.
            </dd>
            <dd v-else-if="sitemaps.length" class="space-y-1 font-mono text-xs break-all">
              <div v-for="sitemap in sitemaps" :key="sitemap.path">
                {{ sitemap.path }}
              </div>
            </dd>
            <dd v-else class="text-muted">
              None reported by Search Console.
            </dd>
          </div>
        </dl>
      </UiCard>
    </div>

    <div>
      <CardTitle>Remove Site</CardTitle>
      <UCard :ui="{ root: 'ring-error/30' }">
        <p class="mb-4 text-sm text-muted">
          Disconnect {{ siteName }} and delete its archived data.
        </p>
        <UButton color="error" variant="soft" @click="confirmOpen = true">
          Remove Site
        </UButton>
      </UCard>
    </div>

    <UModal
      v-model:open="confirmOpen"
      title="Remove this Site?"
    >
      <template #body>
        <p class="text-sm text-muted">
          Removing {{ siteName }} deletes its archived Search Console data and indexing history. You can connect it again later, but the archive does not come back.
        </p>
      </template>
      <template #footer="{ close }">
        <div class="flex justify-end gap-3">
          <UButton color="neutral" variant="ghost" :disabled="removing" @click="close()">
            Cancel
          </UButton>
          <UButton color="error" :loading="removing" @click="removeSite()">
            Remove Site
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
