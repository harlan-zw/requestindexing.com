<script setup lang="ts">
import type { SiteAccessPrompt } from '#layers/pro-gsc/shared/site-access'
import { useProGscdump } from '#layers/pro-gsc/app/composables/useProGscdump'
import { SITE_ACCESS_COPY } from '#layers/pro-gsc/shared/site-access'

// One Site lost Search Console access. The prompt says why and offers the fix
// that can restore it: Reconnect Google when permission is lost, Search Console
// when the property needs verifying.
//
// Check again asks gscdump to re-check the property against Search Console.
// gscdump derives lost access from its stored row, so a plain lifecycle
// re-read returns the same answer until that re-check runs. The page re-reads
// its own state after it (`checked`).
const { prompt, gscdumpSiteId, checking = false } = defineProps<{
  prompt: SiteAccessPrompt
  /** The engine id of the Site. Without it, Check again only re-reads. */
  gscdumpSiteId?: string | null
  /** The page is already re-reading. */
  checking?: boolean
}>()

const emit = defineEmits<{ checked: [] }>()

const { recoverSitePermission } = useProGscdump()
const toast = useToast()
const rechecking = ref(false)

async function checkAgain() {
  if (rechecking.value)
    return
  rechecking.value = true
  try {
    if (gscdumpSiteId) {
      const result = await recoverSitePermission({ params: { siteId: gscdumpSiteId } }, true)
        .catch((error: { data?: { message?: string } }) => ({ success: false, message: error?.data?.message || 'The check failed. Try again in a moment.' } as const))
      if (result.success)
        toast.add({ title: 'Access restored', description: result.message, color: 'success' })
      else
        toast.add({ title: 'Still no access', description: result.message, color: 'error' })
    }
    emit('checked')
  }
  finally {
    rechecking.value = false
  }
}
</script>

<template>
  <UiAlert
    status="error"
    icon="caution"
    :title="prompt.title"
    :description="prompt.description"
    data-testid="site-access-lost-alert"
    :data-access-loss="prompt.loss"
  >
    <template #action>
      <div class="flex flex-wrap items-center gap-2">
        <UiButton
          v-if="prompt.reconnectHref"
          :to="prompt.reconnectHref"
          external
          purpose="cta"
          size="xs"
          class="min-h-11 sm:min-h-0"
          data-testid="site-access-reconnect"
        >
          {{ SITE_ACCESS_COPY.reconnect }}
        </UiButton>
        <UiButton
          :to="prompt.consoleUrl"
          target="_blank"
          purpose="secondary"
          size="xs"
          trailing-icon="external"
          class="min-h-11 sm:min-h-0"
        >
          {{ SITE_ACCESS_COPY.openConsole }}
        </UiButton>
        <UiButton
          purpose="secondary"
          size="xs"
          class="min-h-11 sm:min-h-0"
          :loading="checking || rechecking"
          :disabled="checking || rechecking"
          data-testid="site-access-check"
          @click="checkAgain"
        >
          {{ SITE_ACCESS_COPY.checkAgain }}
        </UiButton>
      </div>
    </template>
  </UiAlert>
</template>
