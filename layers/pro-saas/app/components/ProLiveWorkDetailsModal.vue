<script setup lang="ts">
import type { SegmentedBarItem } from '@nuxtseo/design-system/app/components/data/UiSegmentedBar.vue'
import type { SiteFleetRow } from '~~/layers/core/app/types'
import type { LiveWork } from '#layers/pro-saas/shared/live-work'
import { computed } from 'vue'
import { siteLabel } from '~~/layers/core/app/utils/site-format'

const { work } = defineProps<{
  work: LiveWork<SiteFleetRow>
}>()

const open = defineModel<boolean>('open', { default: false })

const name = computed(() => siteLabel(work.site))
const primaryActivity = computed(() => work.activities[0] ?? null)
const backfillActivity = computed(() => work.activities.find(a => a.source === 'search-console') ?? null)
const progressPercent = computed(() => backfillActivity.value?.percent ?? primaryActivity.value?.percent ?? null)
const isRunning = computed(() => work.phase === 'running')
const isPaused = computed(() => work.phase === 'paused')
const hasMonthlyLimit = computed(() => work.activities.some(a => a.monthly))

const progressColor = computed(() => {
  if (isPaused.value)
    return 'var(--ui-warning)'
  return isRunning.value ? 'var(--ui-primary)' : 'var(--ui-text-muted)'
})

const progressSegments = computed<SegmentedBarItem[]>(() => {
  const pct = progressPercent.value
  if (pct == null)
    return []
  const clamped = Math.max(0, Math.min(100, Math.round(pct)))
  const segments: SegmentedBarItem[] = [
    { key: 'complete', label: 'Synced', value: clamped, formattedValue: `${clamped}%`, color: progressColor.value },
  ]
  if (clamped < 100)
    segments.push({ key: 'remaining', label: 'Remaining', value: 100 - clamped, formattedValue: `${100 - clamped}%`, color: 'var(--ui-bg-accented)' })
  return segments
})

const syncedRange = computed(() => {
  const { oldest, newest } = work.site.syncedRange
  return oldest && newest ? `${oldest} to ${newest}` : null
})

function sourceLinkLabel(source: 'inspection' | 'sitemaps' | 'search-console') {
  if (source === 'inspection')
    return 'Indexing'
  if (source === 'sitemaps')
    return 'Sitemaps'
  return 'Search Console'
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`${name} sync details`"
    :content="{ onOpenAutoFocus: (e: Event) => e.preventDefault() }"
    :ui="{ content: 'sm:max-w-2xl' }"
  >
    <template #header>
      <div class="flex min-w-0 flex-1 items-center gap-2.5">
        <UiFavicon :domain="work.site.property" :size="24" decorative class="shrink-0 rounded" />
        <div class="min-w-0 flex-1">
          <h2 class="truncate text-base font-semibold text-highlighted">
            {{ name }}
          </h2>
          <p class="truncate text-xs text-muted">
            {{ work.site.property }}
          </p>
        </div>
        <span
          class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
          :class="isPaused ? 'bg-warning/10 text-warning' : isRunning ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
        >
          <span
            class="size-1.5 shrink-0 rounded-full"
            :class="isRunning ? 'bg-primary motion-safe:animate-pulse' : isPaused ? 'bg-warning' : 'bg-muted'"
            aria-hidden="true"
          />
          <span>{{ primaryActivity?.label ?? 'Syncing' }}</span>
        </span>
        <UiButton
          size="xs"
          purpose="quiet"
          icon="close"
          aria-label="Close"
          class="shrink-0"
          @click="open = false"
        />
      </div>
    </template>

    <template #body>
      <div class="space-y-5" data-backfill-details-modal>
        <!-- Visual progress hero -->
        <section v-if="progressPercent != null || syncedRange" class="space-y-4 rounded-xl border border-default bg-elevated p-4">
          <div class="flex items-center gap-4">
            <div v-if="progressPercent != null" class="relative grid shrink-0 place-items-center">
              <UiProgressCircle
                :percent="progressPercent"
                :size="68"
                :stroke-size="6"
                rounded
                lighter
                :color="progressColor"
                :label="`Backfill progress: ${progressPercent}%`"
              />
              <span class="pointer-events-none absolute text-sm font-semibold text-highlighted tabular-nums">
                {{ Math.round(progressPercent) }}%
              </span>
            </div>

            <div class="min-w-0 flex-1 space-y-2.5">
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <p class="text-sm font-semibold text-highlighted">
                  {{ backfillActivity?.label ?? primaryActivity?.label ?? 'Search Console backfill' }}
                </p>
                <span v-if="isRunning" class="inline-flex items-center gap-1.5 text-xs text-muted">
                  <span class="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  <span>Live updates</span>
                </span>
              </div>

              <UiSegmentedBar
                v-if="progressSegments.length"
                :segments="progressSegments"
                height="sm"
                :show-legend="false"
                label="Backfill progress"
              />

              <p v-if="syncedRange" class="text-xs text-muted tabular-nums">
                Saved history: {{ syncedRange }}
              </p>
            </div>
          </div>
        </section>

        <!-- Active sync & indexing tasks -->
        <section class="overflow-hidden rounded-xl border border-default bg-elevated">
          <div class="flex items-center justify-between gap-2 border-b border-default bg-muted px-4 py-2 text-xs">
            <span class="font-medium text-highlighted">Active work</span>
            <span class="text-muted tabular-nums">
              {{ work.activities.length }} {{ work.activities.length === 1 ? 'task' : 'tasks' }}
            </span>
          </div>
          <ul class="divide-y divide-default/60 text-xs">
            <li
              v-for="activity in work.activities"
              :key="activity.source"
              class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center gap-2">
                  <span
                    class="size-1.5 shrink-0 rounded-full"
                    :class="activity.phase === 'running' ? 'bg-primary motion-safe:animate-pulse' : activity.phase === 'paused' ? 'bg-warning' : 'bg-dimmed'"
                    aria-hidden="true"
                  />
                  <span class="font-medium text-highlighted">{{ activity.label }}</span>
                  <span v-if="activity.percent != null" class="text-muted tabular-nums">{{ Math.round(activity.percent) }}%</span>
                </div>
                <UiMeter
                  v-if="activity.percent != null"
                  class="max-w-xs"
                  size="xs"
                  progress
                  :tone="activity.phase === 'paused' ? 'warning' : 'primary'"
                  :label="activity.label"
                  :max="100"
                  :value="activity.percent"
                />
              </div>
              <NuxtLink
                :to="activity.to"
                class="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                @click="open = false"
              >
                <span>{{ sourceLinkLabel(activity.source) }}</span>
                <UiIcon name="next" class="size-3 shrink-0" aria-hidden="true" />
              </NuxtLink>
            </li>
          </ul>
        </section>

        <ProLiveInspectionAllowance v-if="hasMonthlyLimit" />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-between gap-3">
        <NuxtLink
          v-if="primaryActivity"
          :to="primaryActivity.to"
          class="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          @click="open = false"
        >
          <span>Open {{ sourceLinkLabel(primaryActivity.source) }}</span>
          <UiIcon name="next" class="size-3 shrink-0" aria-hidden="true" />
        </NuxtLink>
        <UiButton size="sm" purpose="secondary" label="Close" class="ml-auto" @click="open = false" />
      </div>
    </template>
  </UModal>
</template>
