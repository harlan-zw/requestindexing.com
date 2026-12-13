<script setup lang="ts">
import { computed } from 'vue'
import ProGscGenerativeAiReport from '#layers/pro-gsc/app/components/pro/ProGscGenerativeAiReport.vue'
import { useProGscFilters } from '#layers/pro-gsc/app/composables/useProGscFilters'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'

definePageMeta({
  proTab: { feature: 'search-console', label: 'Generative AI', icon: 'i-lucide-sparkles', order: 40 },
  title: 'Generative AI',
  icon: 'i-lucide-sparkles',
})

const { site, siteId, siteStatus, gscdumpSiteId, isNotConnected } = useSite('Generative AI')
const { period, compareMode, searchType, country, device } = useProGscFilters()
const siteHost = computed(() => {
  const current = site.value
  return current
    ? connectedSiteDomain({
        domain: current.domain ?? null,
        gscdumpSiteUrl: current.gscdumpSiteUrl,
        property: current.property ?? current.url ?? null,
      })
    : null
})
</script>

<template>
  <UiAlert v-if="siteStatus === 'error'" status="error" title="Failed to load Site data.">
    <template #action>
      <UiButton size="xs" purpose="secondary" to="/pro/dashboard">
        Back to Sites
      </UiButton>
    </template>
  </UiAlert>
  <UiEmptyState v-else-if="isNotConnected" compact icon="google" title="Connect Search Console">
    <UiButton purpose="secondary" to="/pro/dashboard/integrations">
      Open Integrations
    </UiButton>
  </UiEmptyState>
  <ProGscGenerativeAiReport
    v-else
    v-model:period="period"
    v-model:compare-mode="compareMode"
    v-model:search-type="searchType"
    v-model:country="country"
    v-model:device="device"
    :site-id="siteId"
    :site-host="siteHost"
    :gscdump-site-id="gscdumpSiteId ?? undefined"
  />
</template>
