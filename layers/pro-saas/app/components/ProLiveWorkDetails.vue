<script setup lang="ts">
import type { SegmentedBarItem } from '@nuxtseo/design-system/app/components/data/UiSegmentedBar.vue'
import type { SiteFleetRow } from '~~/layers/core/app/types'
import type { LiveWork } from '#layers/pro-saas/shared/live-work'
import { computed } from 'vue'
import { siteLabel } from '~~/layers/core/app/utils/site-format'

const { work } = defineProps<{
  work: LiveWork<SiteFleetRow>[]
}>()

const emit = defineEmits<{
  openDetails: [work: LiveWork<SiteFleetRow>]
}>()

const items = computed(() => work.map((entry) => {
  const primary = entry.activities[0]
  const backfill = entry.activities.find(a => a.source === 'search-console')
  const percent = backfill?.percent ?? primary?.percent ?? null
  const isRunning = entry.phase === 'running'
  const isPaused = entry.phase === 'paused'
  const tone = isPaused ? 'var(--ui-warning)' : isRunning ? 'var(--ui-primary)' : 'var(--ui-text-muted)'
  const segments: SegmentedBarItem[] = percent != null
    ? [
        { key: 'synced', label: 'Synced', value: Math.round(percent), formattedValue: `${Math.round(percent)}%`, color: tone },
        ...(percent < 100
          ? [{ key: 'remaining', label: 'Remaining', value: 100 - Math.round(percent), formattedValue: `${100 - Math.round(percent)}%`, color: 'var(--ui-bg-accented)' }]
          : []),
      ]
    : []
  const syncedRange = entry.site.syncedRange.oldest && entry.site.syncedRange.newest
    ? `${entry.site.syncedRange.oldest} to ${entry.site.syncedRange.newest}`
    : null
  return { entry, primary, percent, isRunning, isPaused, segments, syncedRange }
}))
</script>

<template>
  <ul class="divide-y divide-default/60 text-xs">
    <li v-for="item in items" :key="item.entry.site.siteId" data-live-work-row>
      <div class="space-y-3 p-4">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2 font-semibold text-highlighted">
            <UiFavicon :domain="item.entry.site.property" :size="20" decorative class="shrink-0 rounded" />
            <span class="truncate">{{ siteLabel(item.entry.site) }}</span>
          </div>
          <span
            class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 font-medium"
            :class="item.isPaused ? 'bg-warning/10 text-warning' : item.isRunning ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
          >
            <span
              class="size-1.5 shrink-0 rounded-full"
              :class="item.isRunning ? 'bg-primary motion-safe:animate-pulse' : item.isPaused ? 'bg-warning' : 'bg-muted'"
              aria-hidden="true"
            />
            <span class="truncate">{{ item.primary?.label ?? 'Syncing' }}</span>
          </span>
        </div>

        <div v-if="item.percent != null" class="space-y-1.5">
          <UiSegmentedBar
            v-if="item.segments.length"
            :segments="item.segments"
            height="sm"
            :show-legend="false"
            label="Backfill progress"
          />
          <div class="flex items-baseline justify-between gap-2 tabular-nums">
            <span v-if="item.syncedRange" class="truncate text-muted">{{ item.syncedRange }}</span>
            <span class="ml-auto font-medium text-highlighted">{{ Math.round(item.percent) }}%</span>
          </div>
        </div>
        <p v-else-if="item.entry.activities.length > 1" class="text-muted">
          {{ item.entry.activities.map(a => a.label).join(' · ') }}
        </p>
      </div>

      <div class="flex items-center justify-between gap-2 border-t border-default bg-elevated/30 px-4 py-2.5">
        <span class="text-muted tabular-nums">
          {{ item.entry.activities.length }} {{ item.entry.activities.length === 1 ? 'active task' : 'active tasks' }}
        </span>
        <button
          type="button"
          class="ml-auto inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          @click="emit('openDetails', item.entry)"
        >
          <span>See full details</span>
          <UiIcon name="next" class="size-3 shrink-0" aria-hidden="true" />
        </button>
      </div>
    </li>
  </ul>
</template>
