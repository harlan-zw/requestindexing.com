<script setup lang="ts">
import type { GscReconnectReason } from '#layers/pro-gsc/shared/gsc-integration-state'
import { computed } from 'vue'
import { INTEGRATIONS_ROUTE } from '#layers/pro-features/app/utils/integrations-pending'

// Shown across every dashboard page when gscdump reports that Google stopped
// accepting the stored Search Console grant (`reauth_required` or
// `refresh_missing`). Covers single-Site accounts redirected directly to a Site
// page as well as fleet views.
const { reason, retryTo } = defineProps<{
  reason: GscReconnectReason
  /** Where Google returns the user after reconnecting. Defaults to Integrations. */
  retryTo?: string
}>()

const description = computed(() => reason === 'refresh_missing'
  ? 'Google did not keep a refresh token. Reconnect to resume Search Console data collection.'
  : 'Google stopped accepting this connection. Reconnect to resume Search Console data collection.')

const reconnectHref = computed(
  () => `/auth/integrations/gsc/connect?returnTo=${encodeURIComponent(retryTo || INTEGRATIONS_ROUTE)}`,
)
</script>

<template>
  <ProAlert
    color="warning"
    icon="i-lucide-triangle-alert"
    title="Search Console needs reconnecting"
    :description="description"
    data-testid="gsc-reconnect-required"
  >
    <template #action>
      <UiButton
        :to="reconnectHref"
        external
        size="xs"
        purpose="secondary"
        label="Reconnect"
        class="min-h-11 shrink-0 sm:min-h-0"
      />
    </template>
  </ProAlert>
</template>
