<script setup lang="ts">
// The account's Free allowance. gscdump counts it per Billing owner across
// every Site, so it lives beside Account, not on one Site's tabs: a Site page
// that said "Sites 3 of 3" under one domain misread as that Site's number.
// nuxtseo.com shows its account usage from the user menu too ("Billing &
// Usage"); this app has no billing, so the page is Usage alone.
//
// Google Submissions show their daily limit on each Site's Submit to Google page.
import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'

import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { FREE_ALLOWANCE_HEADING, FREE_ALLOWANCE_NONE, FREE_ALLOWANCE_READ_FAILURE, meterRows } from '#layers/pro-gsc/shared/entitlement-copy'
import { allowanceUpgradeTrigger } from '#layers/pro-saas/shared/billing-pricing'

definePageMeta({
  layout: 'pro-dashboard',
  settingsRail: true,
  title: 'Usage',
  icon: 'i-ph-gauge-duotone',
})

// The realtime resync re-reads every Nuxt data key a few seconds after load.
// `defer` joins a read already running instead of restarting it, and the
// allowance stays on screen during a re-read. The 2026-10-01 replay once saw
// "Loading your Free allowance" 8 s after a reload.
const { data, status, refresh } = await useAsyncData(
  'pro:usage:free-allowance',
  () => getAppFetch()<{ allowance: FreeAllowanceView }>('/api/pro/usage'),
  { server: false, dedupe: 'defer' },
)

const allowance = computed<FreeAllowanceView | null>(() => data.value?.allowance ?? null)
const meters = computed(() => allowance.value?._tag === 'Metered' ? meterRows(allowance.value.entitlements) : [])
const failed = computed(() => status.value === 'error' || allowance.value?._tag === 'Unavailable')
const pending = computed(() => !data.value && status.value !== 'error')
const billingEnabled = computed(() => readProFeatureFlags(useRuntimeConfig().public).billing === true)
const upgradeTrigger = computed(() => allowance.value?._tag === 'Metered'
  ? allowanceUpgradeTrigger(allowance.value.entitlements)
  : null)
</script>

<template>
  <div class="max-w-3xl space-y-10">
    <UiAlert
      v-if="billingEnabled && upgradeTrigger"
      :status="upgradeTrigger.level === 'reached' ? 'error' : 'warning'"
      icon="warning"
      :title="upgradeTrigger.level === 'reached' ? 'Free allowance reached' : `Free allowance at ${upgradeTrigger.percent}%`"
      description="Upgrade your Team past the Free allowance to keep indexing operations running across your Sites."
      data-testid="usage-upgrade-alert"
    >
      <template #action>
        <UButton color="primary" size="sm" label="View billing" to="/pro/dashboard/settings/billing" />
      </template>
    </UiAlert>

    <section>
      <ProSectionHeader :title="FREE_ALLOWANCE_HEADING" />
      <ProCard>
        <div v-if="pending" class="flex items-center justify-center py-8" aria-live="polite">
          <UIcon name="i-heroicons-arrow-path" class="size-5 animate-spin text-muted" />
          <span class="sr-only">Loading your Free allowance</span>
        </div>
        <div v-else-if="failed" class="flex min-h-24 flex-wrap items-center gap-3 text-sm text-muted" role="alert">
          <span>{{ FREE_ALLOWANCE_READ_FAILURE }}</span>
          <UButton label="Retry" color="neutral" variant="outline" size="sm" @click="refresh()" />
        </div>
        <!-- Exempt, or an account gscdump does not know yet: no Meter applies. -->
        <p v-else-if="!meters.length" class="py-6 text-sm text-muted">
          {{ FREE_ALLOWANCE_NONE }}
        </p>
        <dl v-else class="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div v-for="meter in meters" :key="meter.key" class="min-w-0">
            <dt class="text-sm text-muted">
              <UiHelpLabel v-if="meter.help" :text="meter.label" :tooltip="meter.help" />
              <template v-else>
                {{ meter.label }}
              </template>
            </dt>
            <dd class="mt-1 space-y-2">
              <div class="text-2xl tabular-nums text-highlighted">
                {{ meter.value }}
              </div>
              <UProgress
                v-if="meter.percent !== null"
                :model-value="meter.percent"
                :color="meter.full ? 'warning' : 'primary'"
                size="sm"
                :aria-label="`${meter.label}: ${meter.value}`"
              />
              <p v-if="meter.detail" class="text-xs text-muted">
                {{ meter.detail }}
              </p>
            </dd>
          </div>
        </dl>
      </ProCard>
    </section>
  </div>
</template>
