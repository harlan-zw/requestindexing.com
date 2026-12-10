<script lang="ts" setup>
import { gscConsoleUrl } from '@gscdump/sdk/gsc-console-url'
import { useProGscdump } from '#layers/pro-gsc/app/composables/useProGscdump'
import { describeSyncFailure, SYNC_FAILURE_COPY } from '#layers/pro-gsc/shared/sync-failure'
import { useSite } from '#layers/pro-saas/app/composables/useSite'

const props = defineProps<{
  siteId: string
}>()

const { data: status, refresh, fetchStatus, isNotConnected, isTokenRevoked, isPermissionLost, hasError, hasSyncError } = useProGscStatus(() => props.siteId)
const { site } = useSite()
const { recoverSitePermission } = useProGscdump()
const toast = useToast()

const syncFailure = computed(() => describeSyncFailure({
  daysSynced: status.value?.daysSynced ?? 0,
  lastError: status.value?.lastError ?? null,
}))

const route = useRoute()
const reconnectHref = computed(() => `/auth/integrations/gsc/connect?returnTo=${encodeURIComponent(route.fullPath)}`)

const consoleUrl = computed(() => {
  const resource = status.value?.gscSiteUrl || status.value?.gscdumpSiteUrl
  return resource ? gscConsoleUrl({ siteLabel: resource, resource: 'performance' }) : 'https://search.google.com/search-console'
})

const isRefreshing = ref(false)
async function handleRefresh() {
  isRefreshing.value = true
  await refresh()
  isRefreshing.value = false
}

async function handleRecoverPermission() {
  const gscdumpSiteId = site.value?.gscdumpSiteId
  if (!gscdumpSiteId)
    return
  isRefreshing.value = true
  const result = await recoverSitePermission({ params: { siteId: gscdumpSiteId } }, true)
    .catch(e => ({ success: false, message: e?.data?.message || 'Recovery failed. Try again in a moment.' } as const))
  if (result.success) {
    toast.add({ title: 'Permission restored', description: result.message, color: 'success' })
  }
  else {
    toast.add({ title: 'Still no access', description: result.message, color: 'error' })
  }
  await refresh()
  isRefreshing.value = false
}

// The grant starts at connect. The callback only finishes a grant Google sent.
function reconnectGoogle() {
  navigateTo(reconnectHref.value, { external: true })
}
</script>

<template>
  <!-- Permission lost on the GSC property itself (user removed from the property in GSC) -->
  <ProAlert
    v-if="isPermissionLost"
    color="error"
    icon="i-lucide-shield-off"
    title="Search Console access lost"
    description="Your Google account no longer has access to this property in Search Console. Re-verify or ask the owner to grant access, then retry."
  >
    <template #action>
      <div class="flex items-center gap-2">
        <UButton
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-external-link"
          :to="consoleUrl"
          target="_blank"
        >
          Open Search Console
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-refresh-cw"
          :loading="isRefreshing || fetchStatus === 'pending'"
          @click="handleRecoverPermission"
        >
          Retry
        </UButton>
      </div>
    </template>
  </ProAlert>

  <!-- Token revoked -->
  <ProAlert
    v-else-if="isTokenRevoked"
    color="error"
    icon="i-lucide-unplug"
    title="Google access revoked"
    description="Your Google Search Console access was revoked. Reconnect to continue syncing data."
  >
    <template #action>
      <UButton
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-cable"
        @click="reconnectGoogle"
      >
        Reconnect
      </UButton>
    </template>
  </ProAlert>

  <!-- Not connected -->
  <ProAlert
    v-else-if="isNotConnected"
    color="warning"
    icon="i-lucide-unlink"
    title="Search Console not connected"
    description="Connect Google Search Console to see keyword rankings, pages, and traffic data."
  >
    <template #action>
      <UButton
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-cable"
        :to="`/pro/dashboard/sites/${siteId}/search-console`"
      >
        Connect
      </UButton>
    </template>
  </ProAlert>

  <!-- Refresh reads status. It does not restart collection. -->
  <ProAlert
    v-else-if="hasError"
    color="error"
    icon="i-lucide-circle-alert"
    title="Search Console status unavailable"
    description="Could not read the Search Console status. Retry this check."
  >
    <template #action>
      <UButton
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-refresh-cw"
        :loading="isRefreshing || fetchStatus === 'pending'"
        @click="handleRefresh"
      >
        Retry status check
      </UButton>
    </template>
  </ProAlert>

  <ProAlert
    v-else-if="hasSyncError"
    color="error"
    icon="i-lucide-circle-alert"
    :title="syncFailure.title"
    :description="syncFailure.description"
  >
    <p v-if="syncFailure.detail" class="mt-2 text-sm text-muted">
      {{ syncFailure.detail }}
    </p>
    <template #action>
      <div class="flex items-center gap-2">
        <UButton
          size="xs"
          color="neutral"
          variant="subtle"
          icon="i-lucide-refresh-cw"
          :loading="isRefreshing || fetchStatus === 'pending'"
          @click="handleRefresh"
        >
          Refresh status
        </UButton>
        <UButton
          v-if="syncFailure._tag === 'FirstSync'"
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-cable"
          :to="reconnectHref"
          external
        >
          {{ SYNC_FAILURE_COPY.reconnect }}
        </UButton>
      </div>
    </template>
  </ProAlert>
</template>
