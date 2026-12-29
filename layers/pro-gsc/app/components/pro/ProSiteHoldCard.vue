<script setup lang="ts">
import type { SiteHoldReason } from '@gscdump/contracts'
import { computed } from 'vue'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { HELD_LABEL, HELD_TITLE, holdMessage } from '#layers/pro-gsc/shared/entitlement-copy'
import { isLimitHoldReason } from '#layers/pro-saas/shared/billing-pricing'

const {
  hold,
  siteId,
  canRetry = true,
  retrying = false,
  centered = false,
  submitLinks = true,
} = defineProps<{
  hold: SiteHoldReason
  siteId: string
  canRetry?: boolean
  retrying?: boolean
  centered?: boolean
  /**
   * Offer manual submission. False where submission itself failed for the
   * held Site, such as the IndexNow page: it needs the registered host
   * identity, which a held Site does not have.
   */
  submitLinks?: boolean
}>()

const emit = defineEmits<{ retry: [] }>()

const submitGoogleTo = computed(() => `/pro/dashboard/sites/${siteId}/indexing/submit`)
const submitIndexNowTo = computed(() => `/pro/dashboard/sites/${siteId}/indexing/indexnow`)
const isPending = computed(() => hold === 'size_pending')
const isUnknown = computed(() => hold === 'size_unknown')
const billingEnabled = computed(() => typeof useRuntimeConfig === 'function' && readProFeatureFlags(useRuntimeConfig().public).billing === true)
const showUpgradeAction = computed(() => billingEnabled.value && isLimitHoldReason(hold))
</script>

<template>
  <div
    class="rounded-xl border border-default bg-elevated p-5 sm:p-6"
    :class="centered ? 'text-center' : ''"
    data-testid="site-hold-card"
  >
    <div class="flex flex-wrap items-center gap-2.5" :class="centered ? 'justify-center' : ''">
      <span
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-default bg-muted"
        aria-hidden="true"
      >
        <UIcon
          :name="isPending ? 'i-heroicons-arrow-path' : 'i-heroicons-pause-circle'"
          class="size-4"
          :class="isPending ? 'animate-spin text-primary' : 'text-warning'"
        />
      </span>
      <UBadge
        :color="isPending ? 'primary' : 'warning'"
        variant="subtle"
        :label="isPending ? 'Checking size' : HELD_LABEL"
      />
      <h2 class="font-title text-base font-semibold text-highlighted">
        {{ isPending ? 'Checking Site size' : HELD_TITLE }}
      </h2>
    </div>

    <p class="mt-2.5 text-sm leading-relaxed text-muted" :class="centered ? 'mx-auto max-w-md' : 'max-w-2xl'">
      {{ holdMessage(hold) }}
    </p>

    <div v-if="isUnknown" class="mt-4 flex flex-wrap items-center gap-2" :class="centered ? 'justify-center' : ''">
      <span class="inline-flex items-center gap-1.5 rounded-full border border-default bg-muted px-3 py-1 text-xs font-medium text-muted">
        <UIcon name="i-heroicons-clock" class="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span>Size check timed out</span>
      </span>
    </div>

    <!-- Direct actions -->
    <div v-if="submitLinks || showUpgradeAction || (isUnknown && canRetry)" class="mt-4 flex flex-wrap items-center gap-2" :class="centered ? 'justify-center' : ''">
      <template v-if="isUnknown && canRetry">
        <UButton
          color="primary"
          variant="solid"
          size="sm"
          icon="i-heroicons-arrow-path"
          label="Retry check"
          class="min-h-11 sm:min-h-9"
          :loading="retrying"
          :disabled="retrying"
          @click="emit('retry')"
        />
        <UButton
          v-if="submitLinks"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-heroicons-paper-airplane"
          label="Submit to Google"
          class="min-h-11 sm:min-h-9"
          :to="submitGoogleTo"
        />
        <UButton
          v-if="submitLinks"
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-heroicons-link"
          label="Submit with IndexNow"
          class="min-h-11 sm:min-h-9"
          :to="submitIndexNowTo"
        />
      </template>
      <template v-else-if="isPending">
        <UButton
          v-if="submitLinks"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-heroicons-paper-airplane"
          label="Submit to Google"
          class="min-h-11 sm:min-h-9"
          :to="submitGoogleTo"
        />
        <UButton
          v-if="submitLinks"
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-heroicons-link"
          label="Submit with IndexNow"
          class="min-h-11 sm:min-h-9"
          :to="submitIndexNowTo"
        />
      </template>
      <template v-else>
        <UButton
          v-if="showUpgradeAction"
          color="primary"
          variant="solid"
          size="sm"
          icon="i-heroicons-credit-card"
          label="View billing"
          class="min-h-11 sm:min-h-9"
          to="/pro/dashboard/settings/billing?source=held-site"
          data-testid="site-hold-upgrade-btn"
        />
        <UButton
          v-if="submitLinks"
          :color="showUpgradeAction ? 'neutral' : 'primary'"
          :variant="showUpgradeAction ? 'outline' : 'solid'"
          size="sm"
          icon="i-heroicons-paper-airplane"
          label="Submit to Google"
          class="min-h-11 sm:min-h-9"
          :to="submitGoogleTo"
        />
        <UButton
          v-if="submitLinks"
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-heroicons-link"
          label="Submit with IndexNow"
          class="min-h-11 sm:min-h-9"
          :to="submitIndexNowTo"
        />
      </template>
    </div>
  </div>
</template>
