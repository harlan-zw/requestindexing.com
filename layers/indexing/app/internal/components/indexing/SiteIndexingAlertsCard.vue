<script setup lang="ts">
import { useClipboard } from '@vueuse/core'

const { siteId, siteName, canManage = false } = defineProps<{
  siteId: string
  siteName: string
  canManage?: boolean
}>()

const proFetch = useProFetch()
const toast = useToast()
const { copy } = useClipboard()

interface AlertsLookup {
  rules: Array<{
    id: string
    siteId: string | null
    presetId: string
    disabled: boolean
  }>
  canEdit: boolean
}

const { data: alertsData, refresh: refreshAlerts } = useAsyncData<AlertsLookup | null>(
  () => `site-indexing-alerts:${siteId}`,
  () => proFetch<AlertsLookup>('/api/pro/alerts').catch(() => null),
  { server: false, lazy: true, dedupe: 'defer' },
)

const monthlySummaryOn = computed(() => {
  const rules = alertsData.value?.rules ?? []
  return rules.some(rule =>
    !rule.disabled
    && rule.presetId === 'monthly-recap'
    && (rule.siteId === null || rule.siteId === siteId),
  )
})

const turningOn = ref(false)
const enabledJustNow = ref(false)
const sharing = ref(false)
const lastShareUrl = ref<string | null>(null)

async function turnOnMonthlySummary() {
  if (turningOn.value)
    return
  turningOn.value = true
  try {
    const res = await proFetch<{ status: 'created' | 'covered' }>('/api/pro/alerts/monthly-summary', {
      method: 'POST',
      body: { siteId },
    })
    enabledJustNow.value = true
    toast.add({
      title: res.status === 'created' ? 'Monthly indexing summary is on' : 'Monthly summary already covers this Site',
      description: `Request Indexing will email monthly indexing changes for ${siteName}.`,
      color: 'success',
    })
    await refreshAlerts()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not turn on monthly summary',
      description: e?.data?.message || e?.message || 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    turningOn.value = false
  }
}

async function shareReport() {
  if (sharing.value)
    return
  sharing.value = true
  try {
    const result = await proFetch<{ shareUrl: string }>('/api/pro/digests/share', {
      method: 'POST',
      body: { siteId },
    })
    lastShareUrl.value = result.shareUrl
    await copy(result.shareUrl)
    toast.add({
      title: 'Shareable report link copied',
      description: 'Anyone with this link can view this read-only indexing summary.',
      color: 'success',
    })
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not create shareable report',
      description: e?.data?.message || e?.message || 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    sharing.value = false
  }
}
</script>

<template>
  <UiCard variant="subtle" size="sm" data-testid="site-indexing-alerts-card">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <p class="text-sm font-medium text-default">
          {{ monthlySummaryOn || enabledJustNow ? 'Monthly indexing summary is on' : 'Monthly indexing summary and alerts' }}
        </p>
        <p class="text-xs text-muted">
          {{ monthlySummaryOn || enabledJustNow
            ? 'Manage de-indexing alerts and delivery channels in Notifications.'
            : 'Get a monthly indexing change digest by email, or generate a read-only shareable report.' }}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UiButton
          v-if="!monthlySummaryOn && !enabledJustNow && (canManage || alertsData?.canEdit)"
          purpose="secondary"
          size="xs"
          icon="bell"
          :loading="turningOn"
          :disabled="turningOn"
          @click="turnOnMonthlySummary"
        >
          Turn on monthly summary
        </UiButton>
        <UiButton
          v-else
          to="/pro/dashboard/settings/notifications"
          purpose="quiet"
          size="xs"
          icon="bell"
        >
          Manage alerts
        </UiButton>

        <UiButton
          v-if="canManage || alertsData?.canEdit"
          purpose="secondary"
          size="xs"
          icon="share"
          :loading="sharing"
          :disabled="sharing"
          @click="shareReport"
        >
          Share report
        </UiButton>

        <UiButton
          v-if="lastShareUrl"
          :to="lastShareUrl"
          target="_blank"
          external
          purpose="link"
          size="xs"
          icon="external"
        >
          Open report
        </UiButton>
      </div>
    </div>
  </UiCard>
</template>
