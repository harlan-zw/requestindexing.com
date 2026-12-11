<script setup lang="ts">
import type { SiteFleetRow } from '~~/layers/core/app/types'
import { siteRosterLabels } from '~~/layers/core/app/utils/site-format'
import { projectGscIntegrationState } from '#layers/pro-gsc/shared/gsc-integration-state'
import { fleetAccessPrompt, SITE_ACCESS_COPY } from '#layers/pro-gsc/shared/site-access'

// The dashboard home names every Site that lost Search Console access, so a
// reader with several Sites sees it before the Site cards. Each Site page says
// how to restore its access. When the whole Google grant is dead, the layout's
// reconnect alert already covers every Site, so this stays out of its way.
const { sites } = defineProps<{
  sites: ReadonlyArray<Pick<SiteFleetRow, 'siteId' | 'domain' | 'property' | 'permissionLost' | 'accessLoss'>>
}>()

const route = useRoute()
const { session } = useUserSession()

const accountReconnectRequired = computed(() => projectGscIntegrationState({
  sessionConnected: !!(session.value?.gscConnected ?? session.value?.gscdumpConnected),
  accountStatus: session.value?.gscdumpAccountStatus ?? null,
  queryStatus: 'idle',
})._tag === 'reconnect-required')

const prompt = computed(() => {
  if (accountReconnectRequired.value)
    return null
  const labels = siteRosterLabels(sites)
  return fleetAccessPrompt({
    sites: sites.map((site, index) => ({
      siteId: site.siteId,
      label: labels[index] || site.siteId,
      permissionLost: site.permissionLost,
      accessLoss: site.accessLoss,
    })),
    returnTo: route.fullPath || '/pro/dashboard',
  })
})
</script>

<template>
  <UiAlert
    v-if="prompt"
    status="error"
    icon="caution"
    :title="prompt.title"
    :description="prompt.description"
    data-testid="fleet-access-lost-alert"
  >
    <ul class="mt-2 flex flex-wrap gap-x-3 gap-y-1">
      <li v-for="site in prompt.sites" :key="site.siteId">
        <UiButton :to="site.to" purpose="link" size="xs">
          {{ site.label }}
        </UiButton>
      </li>
    </ul>
    <template v-if="prompt.reconnectHref" #action>
      <UiButton
        :to="prompt.reconnectHref"
        external
        purpose="cta"
        size="xs"
        class="min-h-11 shrink-0 sm:min-h-0"
        data-testid="fleet-access-reconnect"
      >
        {{ SITE_ACCESS_COPY.reconnect }}
      </UiButton>
    </template>
  </UiAlert>
</template>
