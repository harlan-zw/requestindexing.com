<script setup lang="ts">
import type { RejectionClusterRow, TrafficJoinEvidence } from '#layers/indexing/app/utils/indexing-rejection-clusters'
import { withQuery } from 'ufo'
import { computed } from 'vue'
import { NuxtLink, UiButton, UiChartSkeleton, UiChip, UiHelpLabel } from '#components'
import { clusterRejectedUrls } from '#layers/indexing/app/utils/indexing-rejection-clusters'

// Refused URLs, grouped by route family and joined with Search Console page
// traffic when available.
//
// `VISION.md`: This app runs no crawler. A `prune` tag marks only clusters
// whose complete Search Console traffic join shows zero clicks and zero
// impressions over the window. A partial or unavailable traffic read never
// displays the `prune` tag.

const {
  rows,
  urlsRoute,
  refusedTotal,
  traffic = { _tag: 'unavailable' },
  loading = false,
  failed = false,
  helpTooltip,
} = defineProps<{
  rows: readonly RejectionClusterRow[]
  urlsRoute: string
  /** The refused count Search Console reports, so a capped read says it is partial. */
  refusedTotal: number
  /** Optional Search Console page traffic to join against each refused route cluster. */
  traffic?: TrafficJoinEvidence
  loading?: boolean
  failed?: boolean
  helpTooltip?: string
}>()

defineEmits<{ retry: [] }>()

const report = computed(() => clusterRejectedUrls(rows, { traffic }))
const maxCount = computed(() => report.value.clusters.reduce((max, cluster) => Math.max(max, cluster.count), 0) || 1)
const unclustered = computed(() => report.value.rejectedTotal - report.value.clusteredTotal)
// The read is capped, so on a large Site the clusters describe part of the
// refused set. A partial read must never pass for the whole count.
const partial = computed(() => report.value.rejectedTotal > 0 && report.value.rejectedTotal < refusedTotal)
const hasPrunableCluster = computed(() => report.value.clusters.some(cluster => cluster.prunable))
const hasPrunableUnclustered = computed(() => report.value.unclusteredUrls.some(item => item.prunable))

function clusterTo(pathPattern: string): string {
  // The URLs page searches on a substring, so send the prefix without the wildcard.
  return withQuery(urlsRoute, { search: pathPattern.replace(/\/\*$/, '/'), status: 'not_indexed' })
}

function urlTo(url: string): string {
  return withQuery(urlsRoute, { search: url, status: 'not_indexed' })
}

function trafficSummary(cluster: { clicks?: number | null, impressions?: number | null }): string | null {
  if (cluster.clicks == null || cluster.impressions == null)
    return null
  const clicks = `${cluster.clicks.toLocaleString()} ${cluster.clicks === 1 ? 'click' : 'clicks'}`
  const impressions = `${cluster.impressions.toLocaleString()} impr`
  return `${clicks} · ${impressions}`
}
</script>

<template>
  <div>
    <div class="mb-2.5 flex items-center justify-between gap-3">
      <span class="text-xs font-medium text-muted">
        <UiHelpLabel v-if="helpTooltip" text="Refused URLs by route" :tooltip="helpTooltip" />
        <template v-else>Refused URLs by route</template>
      </span>
      <NuxtLink :to="urlsRoute" class="text-mini text-primary hover:underline">
        View URLs
      </NuxtLink>
    </div>

    <UiChartSkeleton v-if="loading" variant="wash" :height="120" />

    <div v-else-if="failed" class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-muted">
        The refused URLs could not load, so they cannot be grouped by route.
      </p>
      <UiButton purpose="secondary" size="xs" class="min-h-11 sm:min-h-0" @click="$emit('retry')">
        Retry
      </UiButton>
    </div>

    <template v-else-if="report.clusters.length">
      <ul class="space-y-1">
        <li v-for="cluster in report.clusters" :key="cluster.pathPattern">
          <NuxtLink
            :to="clusterTo(cluster.pathPattern)"
            class="relative flex min-h-11 items-center gap-2.5 overflow-hidden rounded-md px-2 py-1 transition-colors hover:bg-elevated/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-0"
          >
            <span
              class="absolute inset-y-0 left-0 rounded-md bg-accented/50"
              :style="{ width: `${Math.max(4, (cluster.count / maxCount) * 100)}%` }"
              aria-hidden="true"
            />
            <span class="relative size-1.5 shrink-0 rounded-full bg-(--ui-border-accented)" />
            <span class="relative min-w-0 flex-1 truncate font-mono text-xs text-default">{{ cluster.pathPattern }}</span>
            <UiChip v-if="cluster.prunable" purpose="tag" size="xs" class="relative shrink-0" data-testid="rejection-cluster-prune">
              prune
            </UiChip>
            <span v-if="trafficSummary(cluster)" class="relative hidden shrink-0 text-mini text-muted numerals-display sm:inline">
              {{ trafficSummary(cluster) }}
            </span>
            <span class="relative shrink-0 text-mini text-muted numerals-display">{{ Math.round(cluster.share * 100) }}%</span>
            <span class="relative shrink-0 text-xs font-semibold numerals-display text-default">{{ cluster.count.toLocaleString() }}</span>
          </NuxtLink>
        </li>
      </ul>
      <p v-if="hasPrunableCluster && report.trafficWindowDays" class="mt-2.5 text-mini text-dimmed" data-testid="rejection-cluster-prune-note">
        A cluster tagged <span class="font-medium text-muted">prune</span> had zero Search Console clicks and impressions over the last {{ report.trafficWindowDays }} days. Review pages before you remove or consolidate them.
      </p>
      <p v-else-if="report.trafficState === 'partial'" class="mt-2.5 text-mini text-dimmed">
        {{ report.trafficPartialReason === 'coverage_incomplete'
          ? 'Search Console history for this window is incomplete or stale. Zero-traffic prune tags appear once full coverage is ready.'
          : 'Search Console traffic covers the top ranked pages in this window. Zero-traffic prune tags are hidden because not every ranked page fit in one read.' }}
      </p>
      <p v-if="unclustered > 0" class="mt-2 text-mini text-dimmed">
        {{ unclustered.toLocaleString() }} more refused URLs sit in routes with one URL each.
      </p>
      <p v-if="partial" class="mt-1 text-mini text-dimmed">
        Grouped from {{ report.rejectedTotal.toLocaleString() }} of {{ refusedTotal.toLocaleString() }} refused URLs.
      </p>
    </template>

    <template v-else-if="report.unclusteredUrls.length">
      <ul class="space-y-1">
        <li v-for="item in report.unclusteredUrls" :key="item.url">
          <NuxtLink
            :to="urlTo(item.url)"
            class="flex min-h-11 items-center gap-2.5 rounded-md px-2 py-1 transition-colors hover:bg-elevated/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-0"
          >
            <span class="size-1.5 shrink-0 rounded-full bg-(--ui-border-accented)" />
            <span class="min-w-0 flex-1 truncate font-mono text-xs text-default" :title="item.url">{{ item.pathname }}</span>
            <UiChip v-if="item.prunable" purpose="tag" size="xs" class="shrink-0">
              prune
            </UiChip>
            <span v-if="trafficSummary(item)" class="hidden shrink-0 text-mini text-muted numerals-display sm:inline">
              {{ trafficSummary(item) }}
            </span>
            <span class="shrink-0 text-xs font-semibold numerals-display text-default">1</span>
          </NuxtLink>
        </li>
      </ul>
      <p v-if="hasPrunableUnclustered && report.trafficWindowDays" class="mt-2.5 text-mini text-dimmed" data-testid="rejection-cluster-prune-note">
        A URL tagged <span class="font-medium text-muted">prune</span> had zero Search Console clicks and impressions over the last {{ report.trafficWindowDays }} days. Review pages before you remove or consolidate them.
      </p>
      <p v-else-if="report.trafficState === 'partial'" class="mt-2.5 text-mini text-dimmed">
        {{ report.trafficPartialReason === 'coverage_incomplete'
          ? 'Search Console history for this window is incomplete or stale. Zero-traffic prune tags appear once full coverage is ready.'
          : 'Search Console traffic covers the top ranked pages in this window. Zero-traffic prune tags are hidden because not every ranked page fit in one read.' }}
      </p>
      <p v-if="report.rejectedTotal > report.unclusteredUrls.length" class="mt-2 text-mini text-dimmed">
        Showing {{ report.unclusteredUrls.length.toLocaleString() }} of {{ report.rejectedTotal.toLocaleString() }} refused URLs on single routes.
      </p>
      <p v-if="partial" class="mt-1 text-mini text-dimmed">
        Grouped from {{ report.rejectedTotal.toLocaleString() }} of {{ refusedTotal.toLocaleString() }} refused URLs.
      </p>
    </template>

    <p v-else class="text-sm text-muted">
      No route carries more than one refused URL in this sample.
    </p>
  </div>
</template>
