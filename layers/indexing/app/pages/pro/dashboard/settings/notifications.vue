<script setup lang="ts">
import type { IndexingAlertPresetId } from '../../../../../shared/alert-triggers'
import { useClipboard } from '@vueuse/core'
import {
  DEFAULT_INDEXED_DROP_PERCENT,
  DEFAULT_INDEXED_FLOOR,
  DEFAULT_MONTHLY_DAY_OF_MONTH,
  INDEXING_ALERT_PRESET_IDS,
  INDEXING_ALERT_PRESETS,
  NEW_INDEXING_ISSUE_THRESHOLD,
} from '../../../../../shared/alert-triggers'
import { formatDigestUtcDate } from '../../../../../shared/digest-types'

definePageMeta({
  layout: 'pro-dashboard',
  settingsRail: true,
  title: 'Notifications',
  icon: 'i-lucide-bell',
})

interface SerializedRule {
  id: string
  publicId: string
  siteId: string | null
  name: string
  presetId: IndexingAlertPresetId
  kind: 'threshold' | 'cadence'
  params: Record<string, unknown>
  summary: string
  channels: {
    email: boolean
    discord: boolean
    hasDiscordWebhook: boolean
    slack: boolean
    hasSlackWebhook: boolean
    webhook: boolean
    hasWebhookUrl: boolean
    hasWebhookSecret: boolean
  }
  disabled: boolean
  nextSendAt: string | null
  lastEvaluatedAt: string | null
  lastSentAt: string | null
  lastFailedAt: string | null
  lastFailureReason: string | null
  createdAt: string
}

interface SerializedDigest {
  id: string
  publicId: string
  siteId: string | null
  period: string
  periodLabel: string
  scopeLabel: string
  generatedAt: string
  sentAt: string | null
  deliveryStatus: string
  shareUrl: string
  totals: {
    measured: boolean
    totalIndexed: number
    totalInspected: number
    indexedPercent: number | null
    newlyIndexedCount: number
    deindexedCount: number
  }
}

interface AlertsPayload {
  rules: SerializedRule[]
  digests: SerializedDigest[]
  sites: Array<{ id: string, publicId: string, domain: string | null, property: string }>
  ownerEmail: string | null
  canEdit: boolean
}

const requestFetch = useRequestFetch()
const proFetch = useProFetch()
const toast = useToast()
const { copy } = useClipboard()

const { data, status, refresh } = await useAsyncData<AlertsPayload>(
  'pro:alerts:settings',
  () => requestFetch<AlertsPayload>('/api/pro/alerts'),
)

const rules = computed(() => data.value?.rules ?? [])
const digests = computed(() => data.value?.digests ?? [])
const sites = computed(() => data.value?.sites ?? [])
const ownerEmail = computed(() => data.value?.ownerEmail ?? null)
const canEdit = computed(() => data.value?.canEdit ?? false)

const presetOptions = INDEXING_ALERT_PRESET_IDS.map(id => INDEXING_ALERT_PRESETS[id])

const selectedPreset = ref<IndexingAlertPresetId>('new-indexing-issues')
const selectedSiteId = ref<string>('all')
const dropPercentInput = ref<number>(Math.round(DEFAULT_INDEXED_DROP_PERCENT * 100))
const floorThresholdInput = ref<number>(DEFAULT_INDEXED_FLOOR)
const dropComparator = ref<'relative_drop' | 'below'>('relative_drop')
const exclusionThresholdInput = ref<number>(NEW_INDEXING_ISSUE_THRESHOLD)
const dayOfMonthInput = ref<number>(DEFAULT_MONTHLY_DAY_OF_MONTH)

const emailEnabled = ref(true)
const discordEnabled = ref(false)
const discordWebhookUrl = ref('')
const slackEnabled = ref(false)
const slackWebhookUrl = ref('')
const webhookEnabled = ref(false)
const webhookUrl = ref('')
const webhookSecret = ref('')

const creating = ref(false)
const busyRuleId = ref<string | null>(null)
const sharingSnapshot = ref(false)

function siteNameFor(siteId: string | null): string {
  if (!siteId)
    return 'All Sites'
  const match = sites.value.find(s => s.id === siteId)
  return match?.domain || match?.property || 'Site'
}

function channelLabels(rule: SerializedRule): string[] {
  const labels: string[] = []
  if (rule.channels.email)
    labels.push('Email')
  if (rule.channels.discord)
    labels.push('Discord')
  if (rule.channels.slack)
    labels.push('Slack')
  if (rule.channels.webhook)
    labels.push('Webhook')
  return labels
}

async function createRule() {
  if (creating.value || !canEdit.value)
    return
  creating.value = true
  try {
    const params: Record<string, unknown> = {}
    if (selectedPreset.value === 'indexed-pages-drop') {
      params.comparator = dropComparator.value
      if (dropComparator.value === 'below')
        params.threshold = Number(floorThresholdInput.value) || DEFAULT_INDEXED_FLOOR
      else
        params.dropPercent = Math.max(5, Math.min(95, Number(dropPercentInput.value) || 20)) / 100
    }
    else if (selectedPreset.value === 'new-indexing-issues') {
      params.threshold = Math.max(1, Number(exclusionThresholdInput.value) || NEW_INDEXING_ISSUE_THRESHOLD)
    }
    else if (selectedPreset.value === 'monthly-recap') {
      params.dayOfMonth = Math.max(1, Math.min(28, Number(dayOfMonthInput.value) || DEFAULT_MONTHLY_DAY_OF_MONTH))
    }

    await proFetch('/api/pro/alerts', {
      method: 'POST',
      body: {
        presetId: selectedPreset.value,
        siteId: selectedSiteId.value === 'all' ? null : selectedSiteId.value,
        params,
        channels: {
          email: emailEnabled.value,
          discord: discordEnabled.value,
          ...(discordWebhookUrl.value.trim() ? { discordWebhookUrl: discordWebhookUrl.value.trim() } : {}),
          slack: slackEnabled.value,
          ...(slackWebhookUrl.value.trim() ? { slackWebhookUrl: slackWebhookUrl.value.trim() } : {}),
          webhook: webhookEnabled.value,
          ...(webhookUrl.value.trim() ? { webhookUrl: webhookUrl.value.trim() } : {}),
          ...(webhookSecret.value.trim() ? { webhookSecret: webhookSecret.value.trim() } : {}),
        },
      },
    })
    toast.add({
      title: 'Alert rule saved',
      description: `${INDEXING_ALERT_PRESETS[selectedPreset.value].label} is active.`,
      color: 'success',
    })
    discordWebhookUrl.value = ''
    slackWebhookUrl.value = ''
    webhookUrl.value = ''
    webhookSecret.value = ''
    discordEnabled.value = false
    slackEnabled.value = false
    webhookEnabled.value = false
    await refresh()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not save rule',
      description: e?.data?.message || e?.message || 'Check your channel URLs and try again.',
      color: 'error',
    })
  }
  finally {
    creating.value = false
  }
}

async function toggleRule(rule: SerializedRule, enabled: boolean) {
  if (busyRuleId.value || !canEdit.value)
    return
  busyRuleId.value = rule.id
  try {
    await proFetch(`/api/pro/alerts/${encodeURIComponent(rule.id)}`, {
      method: 'PATCH',
      body: { disabled: !enabled },
    })
    await refresh()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not update rule',
      description: e?.data?.message || e?.message || 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    busyRuleId.value = null
  }
}

async function deleteRule(rule: SerializedRule) {
  if (busyRuleId.value || !canEdit.value)
    return
  busyRuleId.value = rule.id
  try {
    await proFetch(`/api/pro/alerts/${encodeURIComponent(rule.id)}`, { method: 'DELETE' })
    toast.add({ title: 'Rule removed', color: 'success' })
    await refresh()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not remove rule',
      description: e?.data?.message || e?.message || 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    busyRuleId.value = null
  }
}

async function copyShareLink(url: string) {
  await copy(url)
  toast.add({ title: 'Share link copied', description: 'Anyone with this link can view the read-only indexing summary.', color: 'success' })
}

async function generateShareableReport() {
  if (sharingSnapshot.value)
    return
  sharingSnapshot.value = true
  try {
    const result = await proFetch<{ shareUrl: string }>('/api/pro/digests/share', {
      method: 'POST',
      body: { siteId: selectedSiteId.value === 'all' ? null : selectedSiteId.value },
    })
    await copy(result.shareUrl)
    toast.add({
      title: 'Shareable report created',
      description: 'The read-only link was copied to your clipboard.',
      color: 'success',
    })
    await refresh()
  }
  catch (err: unknown) {
    const e = err as { data?: { message?: string }, message?: string } | null
    toast.add({
      title: 'Could not create report',
      description: e?.data?.message || e?.message || 'Try again in a moment.',
      color: 'error',
    })
  }
  finally {
    sharingSnapshot.value = false
  }
}
</script>

<template>
  <div class="max-w-3xl space-y-6">
    <UiCard title="Indexing alerts and summaries" size="md">
      <div class="space-y-4">
        <p class="text-sm text-muted">
          Receive alerts when indexed coverage drops, Google newly excludes 5 or more pages, or a sitemap collapses across snapshots. Email alerts coalesce to at most one combined email per Team every 24 hours; Discord, Slack, and webhook alerts send immediately.
        </p>

        <UiSkeleton v-if="status === 'pending'" :lines="3" :base="200" :range="80" />

        <div v-else-if="!rules.length" class="rounded-lg border border-dashed border-default p-4 text-sm text-muted">
          No indexing alerts or monthly summaries configured yet. Add one below.
        </div>

        <ul v-else class="divide-y divide-default rounded-lg border border-default bg-elevated">
          <li
            v-for="rule in rules"
            :key="rule.id"
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <p class="truncate text-sm font-medium text-default">
                  {{ rule.name }}
                </p>
                <UiStatusBadge
                  :status="rule.disabled ? 'neutral' : rule.lastFailureReason ? 'warning' : 'success'"
                  :label="rule.disabled ? 'Paused' : rule.lastFailureReason ? 'Delivery error' : 'Active'"
                />
              </div>
              <p class="mt-0.5 text-xs text-muted">
                {{ siteNameFor(rule.siteId) }} · {{ rule.summary }} · {{ channelLabels(rule).join(', ') }}
              </p>
              <p v-if="rule.lastSentAt" class="mt-0.5 text-xs text-dimmed">
                Last sent {{ formatDigestUtcDate(rule.lastSentAt) }}
              </p>
              <p v-else-if="rule.nextSendAt && !rule.disabled" class="mt-0.5 text-xs text-dimmed">
                Next summary {{ formatDigestUtcDate(rule.nextSendAt) }}
              </p>
              <p v-if="rule.lastFailureReason" class="mt-0.5 text-xs text-warning">
                {{ rule.lastFailureReason }}
              </p>
            </div>

            <div class="flex shrink-0 items-center gap-2">
              <USwitch
                :model-value="!rule.disabled"
                :disabled="!canEdit || busyRuleId === rule.id"
                :aria-label="`Toggle ${rule.name}`"
                @update:model-value="value => toggleRule(rule, value)"
              />
              <UiButton
                v-if="canEdit"
                purpose="quiet"
                size="xs"
                icon="delete"
                :disabled="busyRuleId === rule.id"
                :aria-label="`Remove ${rule.name}`"
                @click="deleteRule(rule)"
              />
            </div>
          </li>
        </ul>
      </div>
    </UiCard>

    <UiCard v-if="canEdit" title="Add alert or monthly summary" size="md">
      <form class="space-y-4" @submit.prevent="createRule">
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="block space-y-1">
            <span class="text-xs font-medium text-muted">Trigger</span>
            <select
              v-model="selectedPreset"
              class="w-full rounded-md border border-default bg-[var(--ui-bg)] px-3 py-2 text-sm text-default"
            >
              <option v-for="preset in presetOptions" :key="preset.id" :value="preset.id">
                {{ preset.label }}
              </option>
            </select>
          </label>

          <label class="block space-y-1">
            <span class="text-xs font-medium text-muted">Scope</span>
            <select
              v-model="selectedSiteId"
              class="w-full rounded-md border border-default bg-[var(--ui-bg)] px-3 py-2 text-sm text-default"
            >
              <option value="all">
                All Sites
              </option>
              <option v-for="site in sites" :key="site.id" :value="site.id">
                {{ site.domain || site.property }}
              </option>
            </select>
          </label>
        </div>

        <p class="text-xs text-muted">
          {{ INDEXING_ALERT_PRESETS[selectedPreset].description }}
        </p>

        <div v-if="selectedPreset === 'indexed-pages-drop'" class="grid gap-3 sm:grid-cols-2">
          <label class="block space-y-1">
            <span class="text-xs font-medium text-muted">Rule mode</span>
            <select
              v-model="dropComparator"
              class="w-full rounded-md border border-default bg-[var(--ui-bg)] px-3 py-2 text-sm text-default"
            >
              <option value="relative_drop">
                Percentage drop
              </option>
              <option value="below">
                Absolute indexed floor
              </option>
            </select>
          </label>
          <label v-if="dropComparator === 'relative_drop'" class="block space-y-1">
            <span class="text-xs font-medium text-muted">Drop threshold (%)</span>
            <UInput v-model.number="dropPercentInput" type="number" min="5" max="95" step="5" />
          </label>
          <label v-else class="block space-y-1">
            <span class="text-xs font-medium text-muted">Minimum indexed pages</span>
            <UInput v-model.number="floorThresholdInput" type="number" min="1" step="10" />
          </label>
        </div>

        <div v-else-if="selectedPreset === 'new-indexing-issues'" class="max-w-xs">
          <label class="block space-y-1">
            <span class="text-xs font-medium text-muted">Newly excluded pages floor</span>
            <UInput v-model.number="exclusionThresholdInput" type="number" min="1" max="500" />
          </label>
        </div>

        <div v-else-if="selectedPreset === 'monthly-recap'" class="max-w-xs">
          <label class="block space-y-1">
            <span class="text-xs font-medium text-muted">Day of month (UTC)</span>
            <UInput v-model.number="dayOfMonthInput" type="number" min="1" max="28" />
          </label>
        </div>

        <div class="space-y-3 border-t border-default pt-4">
          <p class="text-xs font-medium uppercase tracking-wide text-muted">
            Delivery channels
          </p>

          <div class="flex items-center justify-between gap-3">
            <div>
              <p class="text-sm font-medium text-default">
                Email
              </p>
              <p class="text-xs text-muted">
                {{ ownerEmail || 'Team owner email address' }}
              </p>
            </div>
            <USwitch v-model="emailEnabled" aria-label="Deliver by email" />
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between gap-3">
              <p class="text-sm font-medium text-default">
                Discord webhook
              </p>
              <USwitch v-model="discordEnabled" aria-label="Deliver to Discord" />
            </div>
            <UInput
              v-if="discordEnabled"
              v-model="discordWebhookUrl"
              type="url"
              placeholder="https://discord.com/api/webhooks/..."
            />
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between gap-3">
              <p class="text-sm font-medium text-default">
                Slack incoming webhook
              </p>
              <USwitch v-model="slackEnabled" aria-label="Deliver to Slack" />
            </div>
            <UInput
              v-if="slackEnabled"
              v-model="slackWebhookUrl"
              type="url"
              placeholder="https://hooks.slack.com/services/..."
            />
          </div>

          <div class="space-y-2">
            <div class="flex items-center justify-between gap-3">
              <p class="text-sm font-medium text-default">
                Custom HTTPS webhook
              </p>
              <USwitch v-model="webhookEnabled" aria-label="Deliver to custom webhook" />
            </div>
            <div v-if="webhookEnabled" class="grid gap-2 sm:grid-cols-2">
              <UInput
                v-model="webhookUrl"
                type="url"
                placeholder="https://example.com/webhooks/indexing"
              />
              <UInput
                v-model="webhookSecret"
                type="password"
                placeholder="Optional HMAC signing secret"
              />
            </div>
          </div>
        </div>

        <div class="pt-1">
          <UiButton type="submit" purpose="cta" size="sm" :loading="creating" :disabled="creating">
            Save alert rule
          </UiButton>
        </div>
      </form>
    </UiCard>

    <UiCard title="Shareable indexing summaries" size="md">
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-sm text-muted">
            Generate a read-only indexing summary link to share with a teammate or client.
          </p>
          <UiButton
            v-if="canEdit"
            purpose="secondary"
            size="xs"
            icon="share"
            :loading="sharingSnapshot"
            :disabled="sharingSnapshot"
            @click="generateShareableReport"
          >
            Share report
          </UiButton>
        </div>

        <ul v-if="digests.length" class="divide-y divide-default rounded-lg border border-default bg-elevated">
          <li v-for="digest in digests" :key="digest.id" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div class="min-w-0">
              <p class="truncate text-sm font-medium text-default">
                {{ digest.scopeLabel }} · {{ digest.periodLabel }}
              </p>
              <p class="text-xs text-muted">
                Captured {{ formatDigestUtcDate(digest.generatedAt) }}
                <span v-if="digest.totals.measured">
                  · {{ digest.totals.totalIndexed.toLocaleString('en-US') }}/{{ digest.totals.totalInspected.toLocaleString('en-US') }} indexed
                </span>
              </p>
            </div>
            <div class="flex items-center gap-2">
              <UiButton purpose="secondary" size="xs" icon="copy" @click="copyShareLink(digest.shareUrl)">
                Copy link
              </UiButton>
              <UiButton :to="digest.shareUrl" target="_blank" external purpose="quiet" size="xs" icon="external">
                Open
              </UiButton>
            </div>
          </li>
        </ul>
        <p v-else class="text-sm text-muted">
          No summaries generated yet.
        </p>
      </div>
    </UiCard>
  </div>
</template>
