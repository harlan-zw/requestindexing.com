<script setup lang="ts">
import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import type { BillingCheckoutResponse, BillingPortalResponse, BillingStatusResponse } from '#layers/pro-saas/shared/billing-contracts'
import type { BillingCycle, StripeSubscriptionStatus } from '#layers/pro-saas/shared/billing-pricing'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { FREE_ALLOWANCE_HEADING, FREE_ALLOWANCE_NONE, FREE_ALLOWANCE_READ_FAILURE, meterRows } from '#layers/pro-gsc/shared/entitlement-copy'
import {
  allowanceUpgradeTrigger,
  formatUsdCents,
  isActiveSubscriptionStatus,
  REQUEST_INDEXING_PRICING,
  siteScaledPriceBreakdown,
} from '#layers/pro-saas/shared/billing-pricing'
import { readProErrorMessage } from '#layers/pro-saas/shared/errors'

definePageMeta({
  layout: 'pro-dashboard',
  settingsRail: true,
  title: 'Billing',
  icon: 'i-heroicons-credit-card',
})

const route = useRoute()
const toast = useToast()
const { currentTeamId } = useCurrentWorkspace()
const { can } = useTeamPolicy(currentTeamId)

const billingEnabled = computed(() => readProFeatureFlags(useRuntimeConfig().public).billing === true)
const canManageBilling = computed(() => can('manage-billing'))

const checkoutNotice = computed<'success' | 'canceled' | null>(() => {
  if (route.query.checkout === 'success')
    return 'success'
  if (route.query.checkout === 'canceled')
    return 'canceled'
  return null
})
const fromHeldSite = computed(() => route.query.source === 'held-site')

const {
  data: usageData,
  status: usageStatus,
  refresh: refreshUsage,
} = await useAsyncData(
  'pro:usage:free-allowance',
  () => getAppFetch()<{ allowance: FreeAllowanceView }>('/api/pro/usage'),
  { server: false, dedupe: 'defer' },
)

const billingUnavailableOnServer = ref(false)
const {
  data: billingData,
  status: billingStatus,
  error: billingError,
  refresh: refreshBilling,
} = await useAsyncData<BillingStatusResponse | null>(
  () => `pro:billing:status:${currentTeamId.value ?? 'none'}`,
  async () => {
    billingUnavailableOnServer.value = false
    if (!billingEnabled.value || !canManageBilling.value)
      return null
    try {
      return await getAppFetch()<BillingStatusResponse>('/api/pro/billing/status')
    }
    catch (error: unknown) {
      const statusCode = (error as { statusCode?: number, response?: { status?: number } } | null)?.statusCode
        ?? (error as { response?: { status?: number } } | null)?.response?.status
      if (statusCode === 404) {
        billingUnavailableOnServer.value = true
        return null
      }
      throw error
    }
  },
  {
    server: false,
    dedupe: 'defer',
    watch: [currentTeamId, billingEnabled, canManageBilling],
  },
)

const allowance = computed<FreeAllowanceView | null>(() => billingData.value?.allowance ?? usageData.value?.allowance ?? null)
const meters = computed(() => allowance.value?._tag === 'Metered' ? meterRows(allowance.value.entitlements) : [])
const usageFailed = computed(() => (usageStatus.value === 'error' && !billingData.value) || allowance.value?._tag === 'Unavailable')
const usagePending = computed(() => !allowance.value && usageStatus.value !== 'error')

const upgradeTrigger = computed(() => allowance.value?._tag === 'Metered'
  ? allowanceUpgradeTrigger(allowance.value.entitlements)
  : null)

const subscription = computed(() => billingData.value?.subscription ?? null)
const hasActiveSubscription = computed(() => isActiveSubscriptionStatus(subscription.value?.status))
const showAllowanceUpgradeAlert = computed(() =>
  upgradeTrigger.value !== null && !hasActiveSubscription.value,
)

const selectedCycle = ref<BillingCycle>('monthly')
const cycleOptions = [
  { label: 'Monthly', value: 'monthly' as const },
  { label: 'Annual (2 months free)', value: 'annual' as const },
]

const teamSiteCount = computed(() => billingData.value?.siteCount ?? 1)
const pricingBreakdown = computed(() => siteScaledPriceBreakdown(teamSiteCount.value, selectedCycle.value))

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

function formatUnixDate(unixSeconds: number | null | undefined): string | null {
  if (!unixSeconds)
    return null
  const date = new Date(unixSeconds * 1000)
  if (Number.isNaN(date.getTime()))
    return null
  return dateFormatter.format(date)
}

interface StatusBadge {
  label: string
  color: 'success' | 'warning' | 'error' | 'neutral' | 'primary'
  detail: string
}

function describeSubscriptionStatus(
  status: StripeSubscriptionStatus | null,
  cancelAtPeriodEnd: boolean,
  periodEnd: string | null,
): StatusBadge {
  if (status === 'active') {
    if (cancelAtPeriodEnd) {
      return {
        label: 'Canceling',
        color: 'warning',
        detail: periodEnd ? `Your subscription ends on ${periodEnd}.` : 'Your subscription cancels at period end.',
      }
    }
    return {
      label: 'Active',
      color: 'success',
      detail: periodEnd ? `Renews on ${periodEnd}.` : 'Your subscription is active.',
    }
  }
  if (status === 'trialing') {
    return {
      label: 'Trial',
      color: 'primary',
      detail: periodEnd ? `Trial ends on ${periodEnd}.` : 'Your trial is active.',
    }
  }
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete') {
    return {
      label: 'Payment needed',
      color: 'error',
      detail: 'Update your payment method in the billing portal to keep your subscription active.',
    }
  }
  if (status === 'paused') {
    return {
      label: 'Paused',
      color: 'warning',
      detail: 'Subscription collection is paused. Manage your subscription in the billing portal.',
    }
  }
  return {
    label: 'Ended',
    color: 'neutral',
    detail: 'This subscription ended. Start a new subscription any time.',
  }
}

const subscriptionBadge = computed(() => {
  if (!subscription.value)
    return null
  return describeSubscriptionStatus(
    subscription.value.status,
    subscription.value.cancelAtPeriodEnd,
    formatUnixDate(subscription.value.currentPeriodEnd),
  )
})

const triggerMeterLabel = computed(() => {
  switch (upgradeTrigger.value?.meter) {
    case 'sites':
      return 'Sites'
    case 'preserved_rows':
      return 'Preserved rows'
    case 'url_inspections':
      return 'monthly URL Inspections'
    default:
      return 'Free allowance'
  }
})

const checkoutLoading = ref(false)
const portalLoading = ref(false)

async function startCheckout() {
  if (checkoutLoading.value)
    return
  checkoutLoading.value = true
  try {
    const res = await getAppFetch()<BillingCheckoutResponse>('/api/pro/billing/checkout', {
      method: 'POST',
      body: { cycle: selectedCycle.value },
    })
    if (res?.url)
      window.location.assign(res.url)
  }
  catch (error: unknown) {
    toast.add({
      title: 'Could not start checkout',
      description: readProErrorMessage(error) ?? 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    checkoutLoading.value = false
  }
}

async function openPortal() {
  if (portalLoading.value)
    return
  portalLoading.value = true
  try {
    const res = await getAppFetch()<BillingPortalResponse>('/api/pro/billing/portal', {
      method: 'POST',
    })
    if (res?.url)
      window.location.assign(res.url)
  }
  catch (error: unknown) {
    toast.add({
      title: 'Could not open billing portal',
      description: readProErrorMessage(error) ?? 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    portalLoading.value = false
  }
}

function retryAll() {
  void refreshUsage()
  if (billingEnabled.value && canManageBilling.value)
    void refreshBilling()
}
</script>

<template>
  <div class="max-w-3xl space-y-8">
    <UiAlert
      v-if="billingEnabled && checkoutNotice === 'success'"
      status="success"
      icon="check"
      title="Checkout completed"
      description="Stripe is syncing your subscription. Status appears below once Stripe confirms the update. Manage invoices in the billing portal."
    />

    <UiAlert
      v-else-if="billingEnabled && checkoutNotice === 'canceled'"
      status="info"
      icon="info"
      title="Checkout canceled"
      description="No charge was made. Your Team stays on its current allowance."
    />

    <UiAlert
      v-if="billingEnabled && fromHeldSite && !hasActiveSubscription"
      status="info"
      icon="info"
      title="Held Site outside the Free allowance"
      description="Upgrade your Team past the Free allowance to import Search Console history for held Sites."
    />

    <UiAlert
      v-if="showAllowanceUpgradeAlert && upgradeTrigger"
      :status="upgradeTrigger.level === 'reached' ? 'error' : 'warning'"
      icon="warning"
      :title="upgradeTrigger.level === 'reached'
        ? `Free allowance reached for ${triggerMeterLabel}`
        : `Free allowance at ${upgradeTrigger.percent}% for ${triggerMeterLabel}`"
      :description="billingEnabled
        ? (canManageBilling
          ? 'Start a site-scaled subscription to keep indexing operations running across your Sites.'
          : 'Ask your Team owner to start a site-scaled subscription.')
        : 'Your account stays within the Free allowance that gscdump enforces across your Sites.'"
      data-testid="allowance-threshold-alert"
    >
      <template v-if="billingEnabled && canManageBilling && !billingUnavailableOnServer" #action>
        <UButton
          color="primary"
          size="sm"
          label="Start subscription"
          :loading="checkoutLoading"
          @click="startCheckout"
        />
      </template>
    </UiAlert>

    <section v-if="billingEnabled" data-testid="billing-subscription-section">
      <ProSectionHeader title="Subscription" />
      <p class="mb-3 text-sm text-muted">
        Site-scaled billing for multi-Site indexing operations under Request Indexing.
      </p>
      <ProCard>
        <div v-if="!canManageBilling" class="py-4 text-sm text-muted" data-testid="billing-owner-only">
          Only the Team owner can view or manage billing for this Team.
        </div>

        <div v-else-if="billingUnavailableOnServer" class="py-4 text-sm text-muted" data-testid="billing-disabled-server">
          Paid billing is not enabled yet. Your account stays on the Free allowance.
        </div>

        <div v-else-if="billingStatus === 'pending' && !billingData" class="flex items-center justify-center py-8" aria-live="polite">
          <UIcon name="i-heroicons-arrow-path" class="size-5 animate-spin text-muted" />
          <span class="sr-only">Loading billing status</span>
        </div>

        <div v-else-if="billingError" class="flex min-h-24 flex-wrap items-center gap-3 text-sm text-muted" role="alert">
          <span>Billing status could not load. Retry to read the latest subscription state.</span>
          <UButton label="Retry" color="neutral" variant="outline" size="sm" @click="retryAll" />
        </div>

        <div v-else-if="billingData && hasActiveSubscription && subscription && subscriptionBadge" class="space-y-5" data-testid="billing-active-card">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="space-y-1.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-base font-semibold text-highlighted">Site-scaled subscription</span>
                <UBadge :color="subscriptionBadge.color" variant="subtle" :label="subscriptionBadge.label" />
              </div>
              <p class="text-sm text-muted">
                {{ subscriptionBadge.detail }}
              </p>
              <p v-if="subscription.collectionPaused" class="text-xs text-warning">
                Invoice collection is currently paused on this subscription.
              </p>
            </div>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :label="billingData.action.intent === 'update_payment' ? 'Update payment method' : 'Manage billing'"
              :loading="portalLoading"
              data-testid="billing-portal-btn"
              @click="openPortal"
            />
          </div>

          <dl class="grid grid-cols-1 gap-4 border-t border-default pt-4 text-sm sm:grid-cols-3">
            <div>
              <dt class="text-muted">
                Billing cycle
              </dt>
              <dd class="mt-0.5 font-medium text-highlighted">
                {{ subscription.billingCycle === 'annual' ? 'Annual' : subscription.billingCycle === 'monthly' ? 'Monthly' : 'Standard' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Billed Sites
              </dt>
              <dd class="mt-0.5 font-medium tabular-nums text-highlighted">
                {{ subscription.siteQuantity ?? billingData.siteCount }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Active Sites
              </dt>
              <dd class="mt-0.5 font-medium tabular-nums text-highlighted">
                {{ billingData.siteCount }}
              </dd>
            </div>
          </dl>
        </div>

        <div v-else-if="billingData" class="space-y-5" data-testid="billing-checkout-card">
          <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="space-y-1">
              <div class="flex items-baseline gap-1.5">
                <span class="text-2xl font-semibold tabular-nums text-highlighted" data-testid="billing-price-estimate">
                  {{ formatUsdCents(pricingBreakdown.totalCents) }}
                </span>
                <span class="text-sm text-muted">
                  {{ selectedCycle === 'annual' ? '/year' : '/month' }}
                </span>
              </div>
              <p class="text-sm text-muted">
                Estimated for {{ billingData.siteCount }} active {{ billingData.siteCount === 1 ? 'Site' : 'Sites' }} across your owned Teams.
                Confirm the final price at checkout.
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <USelect
                v-model="selectedCycle"
                :items="cycleOptions"
                size="sm"
                aria-label="Billing cycle"
                class="w-48"
              />
              <UButton
                color="primary"
                size="sm"
                :label="billingData.action.intent === 'resubscribe' ? 'Restart subscription' : 'Start subscription'"
                :loading="checkoutLoading"
                data-testid="billing-checkout-btn"
                @click="startCheckout"
              />
              <UButton
                v-if="billingData.hasCustomer"
                color="neutral"
                variant="outline"
                size="sm"
                label="Manage billing"
                :loading="portalLoading"
                data-testid="billing-portal-btn"
                @click="openPortal"
              />
            </div>
          </div>

          <dl class="grid grid-cols-1 gap-4 border-t border-default pt-4 text-sm sm:grid-cols-3">
            <div>
              <dt class="text-muted">
                Base allowance
              </dt>
              <dd class="mt-0.5 font-medium text-highlighted">
                Up to {{ REQUEST_INDEXING_PRICING.includedSites }} Sites ({{ formatUsdCents(pricingBreakdown.base.amountCents) }}/{{ selectedCycle === 'annual' ? 'year' : 'month' }})
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Sites 6 to 25
              </dt>
              <dd class="mt-0.5 font-medium text-highlighted">
                {{ formatUsdCents(pricingBreakdown.additional[0]!.unitAmountCents) }}/Site/{{ selectedCycle === 'annual' ? 'year' : 'month' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Sites 26+
              </dt>
              <dd class="mt-0.5 font-medium text-highlighted">
                {{ formatUsdCents(pricingBreakdown.additional[1]!.unitAmountCents) }}/Site/{{ selectedCycle === 'annual' ? 'year' : 'month' }}
              </dd>
            </div>
          </dl>

          <p v-if="subscriptionBadge && subscription?.status === 'canceled'" class="border-t border-default pt-3 text-xs text-muted">
            {{ subscriptionBadge.detail }}
          </p>
        </div>
      </ProCard>
    </section>

    <section>
      <ProSectionHeader :title="FREE_ALLOWANCE_HEADING" />
      <p class="mb-3 text-sm text-muted">
        Your Free allowance, counted for your account across every Site.
      </p>
      <ProCard>
        <div v-if="usagePending" class="flex items-center justify-center py-8" aria-live="polite">
          <UIcon name="i-heroicons-arrow-path" class="size-5 animate-spin text-muted" />
          <span class="sr-only">Loading your Free allowance</span>
        </div>
        <div v-else-if="usageFailed" class="flex min-h-24 flex-wrap items-center gap-3 text-sm text-muted" role="alert">
          <span>{{ FREE_ALLOWANCE_READ_FAILURE }}</span>
          <UButton label="Retry" color="neutral" variant="outline" size="sm" @click="retryAll" />
        </div>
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
        <p v-if="!billingEnabled && meters.length" class="mt-5 border-t border-default pt-4 text-xs text-muted" data-testid="free-allowance-status-note">
          Request Indexing is free within your Free allowance. gscdump tracks these Meters across your account.
        </p>
      </ProCard>
    </section>
  </div>
</template>
