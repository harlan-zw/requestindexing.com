<script setup lang="ts">
import type { IndexedUrlCandidate } from '#layers/indexing/app/utils/dormant-pages'
import type { TrafficJoinEvidence } from '#layers/indexing/app/utils/indexing-rejection-clusters'
import { withQuery } from 'ufo'
import { computed, ref, watch } from 'vue'
import { NuxtLink, UiAlert, UiButton, UiCard, UiHelpLabel, UiSkeleton } from '#components'
import { classifyDormantPages } from '#layers/indexing/app/utils/dormant-pages'

// Dormant pages: indexed pages (`verdict === 'PASS'`) with zero clicks and zero
// impressions in Search Console over the selected window.
//
// `VISION.md`: This app runs no crawler. Evidence comes strictly from saved
// Google URL Inspection verdicts joined with Search Console page traffic.

const {
  siteId,
  indexedUrls,
  indexedTotal = null,
  traffic,
  window,
  loading = false,
  failed = false,
} = defineProps<{
  siteId: string
  indexedUrls: readonly IndexedUrlCandidate[]
  indexedTotal?: number | null
  traffic: TrafficJoinEvidence
  window: { startDate: string, endDate: string, days: number }
  loading?: boolean
  failed?: boolean
}>()

defineEmits<{ retry: [] }>()

const PAGE_SIZE = 10

const page = ref(1)
watch(() => [siteId, indexedUrls.length], () => {
  page.value = 1
})

const report = computed(() => classifyDormantPages({
  indexedUrls,
  indexedTotal,
  traffic,
  window,
}))

const totalPages = computed(() =>
  report.value._tag === 'ready' ? Math.max(1, Math.ceil(report.value.rows.length / PAGE_SIZE)) : 1,
)
watch(totalPages, (nextTotal) => {
  if (page.value > nextTotal)
    page.value = nextTotal
})

const visibleRows = computed(() => {
  if (report.value._tag !== 'ready')
    return []
  const start = (page.value - 1) * PAGE_SIZE
  return report.value.rows.slice(start, start + PAGE_SIZE)
})

const urlsRoute = computed(() => `/pro/dashboard/sites/${encodeURIComponent(siteId)}/indexing/urls`)

function pageSearchConsoleTo(url: string): string {
  return `/pro/dashboard/sites/${encodeURIComponent(siteId)}/search-console/pages/${encodeURIComponent(url)}`
}

function familyTo(pathPattern: string): string {
  return withQuery(urlsRoute.value, { search: pathPattern.replace(/\/\*$/, '/'), status: 'indexed' })
}

function urlInspectTo(url: string): string {
  return withQuery(urlsRoute.value, { search: url, status: 'indexed' })
}

function formatCalendarDate(value: string): string {
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime()))
    return value
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date)
}

function formatCrawlDate(value: string | null): string {
  if (!value)
    return 'Not recorded'
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    return 'Unknown'
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date)
}
</script>

<template>
  <UiCard size="sm" data-testid="dormant-pages-card">
    <template #header>
      <div class="flex items-center justify-between gap-3">
        <h3 class="text-sm font-strong text-default">
          <UiHelpLabel
            text="Dormant pages"
            tooltip="Indexed pages with zero clicks and zero impressions in Search Console over this window. Based on saved URL Inspection verdicts and Search Console traffic."
          />
        </h3>
        <span class="text-xs text-muted tabular-nums">
          Last {{ window.days }} days
        </span>
      </div>
    </template>

    <div v-if="loading" class="space-y-2" aria-busy="true">
      <p class="text-xs text-muted" role="status">
        Joining indexed URLs with Search Console traffic.
      </p>
      <UiSkeleton :lines="3" :base="220" :range="60" />
    </div>

    <UiAlert
      v-else-if="failed"
      status="warning"
      title="Dormant pages could not load"
      description="Could not join indexed URLs with Search Console page traffic. Retry to check again."
    >
      <template #action>
        <UiButton purpose="secondary" size="xs" class="min-h-11 sm:min-h-0" @click="$emit('retry')">
          Retry
        </UiButton>
      </template>
    </UiAlert>

    <UiAlert
      v-else-if="report._tag === 'refused'"
      status="info"
      title="Too many ranked pages to judge dormant pages"
      description="This Site has more ranked pages in Search Console than one check reads, so a page missing from this sample could still earn traffic."
    />

    <p v-else-if="report._tag === 'unavailable'" class="text-sm text-muted">
      {{ report.reason === 'no_indexed_urls'
        ? 'No indexed URLs are available in the saved URL Inspection set yet.'
        : 'Search Console page traffic is not available for this window yet.' }}
    </p>

    <div v-else class="space-y-4">
      <div class="space-y-1 text-sm" role="status">
        <p v-if="report.totalDormant > 0" class="text-default">
          {{ report.totalDormant.toLocaleString() }} of {{ report.totalJudged.toLocaleString() }} checked indexed {{ report.totalJudged === 1 ? 'page' : 'pages' }} had zero clicks and zero impressions.
          Review each page before you consolidate or remove it. Low traffic alone is not a reason to add noindex.
        </p>
        <p v-else-if="report.totalJudged === 0" class="text-default">
          Only the homepage is in the checked indexed URLs. Inspect additional pages to check for dormant pages.
        </p>
        <p v-else class="text-default">
          All {{ report.totalJudged.toLocaleString() }} checked indexed {{ report.totalJudged === 1 ? 'page' : 'pages' }} earned clicks or impressions in this window.
        </p>
        <p class="text-xs text-muted">
          {{ formatCalendarDate(report.window.startDate) }} to {{ formatCalendarDate(report.window.endDate) }}
          <template v-if="report.sampleTruncated">
            · Checked {{ (report.totalJudged + report.homepageExcludedCount).toLocaleString() }} of {{ report.indexedTotal.toLocaleString() }} indexed URLs
          </template>
          <template v-if="report.homepageExcludedCount > 0">
            · Homepage excluded
          </template>
        </p>
      </div>

      <div v-if="report.families.length" class="space-y-1.5" data-testid="dormant-route-families">
        <p class="text-xs font-medium text-muted">
          Dormant route families
        </p>
        <ul class="space-y-1">
          <li v-for="family in report.families" :key="family.pathPattern">
            <NuxtLink
              :to="familyTo(family.pathPattern)"
              class="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1 text-xs transition-colors hover:bg-elevated/40 sm:min-h-0"
            >
              <span class="truncate font-mono text-default">{{ family.pathPattern }}</span>
              <span class="shrink-0 tabular-nums text-muted">
                {{ family.dormantCount.toLocaleString() }} of {{ family.indexedCount.toLocaleString() }} indexed
              </span>
            </NuxtLink>
          </li>
        </ul>
      </div>

      <div v-if="visibleRows.length" class="space-y-2" data-testid="dormant-pages-list">
        <ul class="divide-y divide-default rounded-md border border-default">
          <li v-for="row in visibleRows" :key="row.url" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
            <div class="min-w-0 flex-1">
              <NuxtLink
                :to="pageSearchConsoleTo(row.url)"
                class="block truncate font-mono text-default hover:text-primary hover:underline"
                :title="row.url"
              >
                {{ row.pathname }}
              </NuxtLink>
              <p class="text-mini text-muted">
                Last crawl: {{ formatCrawlDate(row.lastCrawlTime) }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-3">
              <span class="tabular-nums text-muted">0 clicks · 0 impr</span>
              <NuxtLink :to="urlInspectTo(row.url)" class="text-mini text-primary hover:underline">
                View URL
              </NuxtLink>
            </div>
          </li>
        </ul>

        <div v-if="totalPages > 1" class="flex items-center justify-between gap-2 pt-1 text-xs text-muted">
          <span class="tabular-nums">
            Page {{ page }} of {{ totalPages }}
          </span>
          <div class="flex items-center gap-2">
            <UiButton
              purpose="secondary"
              size="xs"
              :disabled="page <= 1"
              @click="page--"
            >
              Previous
            </UiButton>
            <UiButton
              purpose="secondary"
              size="xs"
              :disabled="page >= totalPages"
              @click="page++"
            >
              Next
            </UiButton>
          </div>
        </div>
      </div>
    </div>
  </UiCard>
</template>
