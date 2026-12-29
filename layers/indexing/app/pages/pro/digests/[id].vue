<script setup lang="ts">
import type { PublicDigestResponse } from '../../../../shared/digest-types'
import { useClipboard } from '@vueuse/core'
import { formatDigestUtcDate } from '../../../../shared/digest-types'
import { reportShareCopy } from '../../../../shared/report-share-copy'

// Public shared indexing digest view: renders standalone without dashboard auth chrome.
definePageMeta({ layout: false })

const route = useRoute()
const requestFetch = useRequestFetch()
const digestId = computed(() => String(route.params.id ?? ''))
const token = computed(() => typeof route.query.token === 'string' ? route.query.token : undefined)

const { data, status, error } = await useAsyncData<PublicDigestResponse | null>(
  () => `public-digest:${digestId.value}:${token.value ?? ''}`,
  async () => {
    if (!digestId.value)
      return null
    return await requestFetch<PublicDigestResponse>(`/api/pro/digests/${encodeURIComponent(digestId.value)}`, {
      query: token.value ? { token: token.value } : undefined,
    }).catch(() => null)
  },
  { watch: [digestId, token] },
)

const payload = computed(() => data.value?.payload ?? null)
const periodLabel = computed(() => payload.value?.periodLabel || 'Indexing summary')
const scopeLabel = computed(() => payload.value?.scopeLabel || '')
const shareCopy = computed(() => payload.value ? reportShareCopy(payload.value) : null)

useSeoMeta({
  title: () => `${periodLabel.value} · Indexing summary · Request Indexing`,
  description: () => shareCopy.value?.ogDescription ?? 'Indexing coverage and change summary from Request Indexing.',
  robots: 'noindex, follow',
})

const { copy, copied } = useClipboard()
const requestUrl = useRequestURL()
const shareUrl = computed(() => requestUrl.href)
const xShareUrl = computed(() => {
  const text = shareCopy.value?.shareText ?? `${periodLabel.value} indexing summary on Request Indexing`
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl.value)}`
})

function formatDelta(value: number | null): string | null {
  if (value === null)
    return null
  return value > 0 ? `+${value.toLocaleString('en-US')}` : value.toLocaleString('en-US')
}

function copyCurrentLink() {
  if (shareUrl.value)
    void copy(shareUrl.value)
}
</script>

<template>
  <div class="min-h-screen bg-[var(--ui-bg)] text-default">
    <div class="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <header class="mb-8 flex items-center justify-between gap-4 border-b border-default pb-4">
        <NuxtLink to="/" class="flex items-center gap-2.5 text-base font-semibold text-highlighted">
          <OgBrand :size="24" semantic />
          <span>Request Indexing</span>
        </NuxtLink>
        <div v-if="data" class="text-xs text-muted">
          {{ data.sentAt ? `Sent ${formatDigestUtcDate(data.sentAt)}` : `Captured ${formatDigestUtcDate(data.generatedAt)}` }}
        </div>
      </header>

      <UiSkeleton v-if="status === 'pending'" :lines="6" :base="220" :range="80" />

      <UiEmptyState
        v-else-if="error || !payload"
        icon="file-x"
        title="This indexing summary is not available"
        description="The link may be incomplete or invalid. Ask the Site owner for a fresh share link."
      >
        <UiButton to="/" purpose="secondary" size="sm">
          Open Request Indexing
        </UiButton>
      </UiEmptyState>

      <main v-else class="space-y-8">
        <section class="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p class="text-xs font-medium uppercase tracking-wide text-muted">
              {{ payload.periodLabel }}
            </p>
            <h1 class="mt-1 text-3xl font-semibold tracking-tight text-highlighted">
              Indexing summary
            </h1>
            <p v-if="scopeLabel" class="mt-1 text-sm text-muted">
              {{ scopeLabel }}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UiButton
              purpose="secondary"
              size="xs"
              :icon="copied ? 'check' : 'copy'"
              @click="copyCurrentLink"
            >
              {{ copied ? 'Link copied' : 'Copy link' }}
            </UiButton>
            <UiButton
              :to="xShareUrl"
              target="_blank"
              external
              purpose="secondary"
              size="xs"
              icon="share"
            >
              Share
            </UiButton>
          </div>
        </section>

        <section v-if="payload.totals.measured" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <UiCard size="sm" variant="subtle">
            <p class="text-xs font-medium text-muted">
              Indexed URLs
            </p>
            <p class="mt-1 text-2xl font-semibold tabular-nums text-highlighted">
              {{ payload.totals.totalIndexed.toLocaleString('en-US') }}
              <span v-if="payload.totals.indexedPercent !== null" class="text-sm font-normal text-muted">
                ({{ payload.totals.indexedPercent }}%)
              </span>
            </p>
            <p class="mt-0.5 text-xs text-muted">
              of {{ payload.totals.totalInspected.toLocaleString('en-US') }} inspected
              <span v-if="formatDelta(payload.totals.indexedDelta)">
                · {{ formatDelta(payload.totals.indexedDelta) }} in period
              </span>
            </p>
          </UiCard>

          <UiCard size="sm" variant="subtle">
            <p class="text-xs font-medium text-muted">
              Newly indexed
            </p>
            <p class="mt-1 text-2xl font-semibold tabular-nums text-success">
              +{{ payload.totals.newlyIndexedCount.toLocaleString('en-US') }}
            </p>
            <p class="mt-0.5 text-xs text-muted">
              URLs that moved to indexed
            </p>
          </UiCard>

          <UiCard size="sm" variant="subtle">
            <p class="text-xs font-medium text-muted">
              De-indexed
            </p>
            <p class="mt-1 text-2xl font-semibold tabular-nums" :class="payload.totals.deindexedCount > 0 ? 'text-warning' : 'text-highlighted'">
              {{ payload.totals.deindexedCount.toLocaleString('en-US') }}
            </p>
            <p class="mt-0.5 text-xs text-muted">
              URLs that left the index
            </p>
          </UiCard>

          <UiCard size="sm" variant="subtle">
            <p class="text-xs font-medium text-muted">
              Submissions accepted
            </p>
            <p class="mt-1 text-2xl font-semibold tabular-nums text-highlighted">
              {{ (payload.totals.submissionsIndexNowAccepted + payload.totals.submissionsGoogleAccepted).toLocaleString('en-US') }}
            </p>
            <p class="mt-0.5 text-xs text-muted">
              {{ payload.totals.submissionsIndexNowAccepted.toLocaleString('en-US') }} IndexNow · {{ payload.totals.submissionsGoogleAccepted.toLocaleString('en-US') }} Google
            </p>
          </UiCard>
        </section>

        <UiAlert
          v-else
          status="warning"
          title="Indexing coverage was not measured"
          description="Google Search Console inspection data was unavailable when this summary was generated."
        />

        <section v-for="site in payload.sites" :key="site.siteId" class="space-y-4">
          <UiCard :title="site.domain" size="md">
            <div v-if="!site.measured" class="text-sm text-muted">
              Search Console inspection data was unavailable for this Site during this period.
            </div>
            <div v-else class="space-y-6">
              <div class="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
                <span>
                  Indexed: <strong class="font-medium text-default">{{ site.indexedCount.toLocaleString('en-US') }}</strong>
                  of {{ site.inspectedCount.toLocaleString('en-US') }}
                  <span v-if="site.indexedPercent !== null">({{ site.indexedPercent }}%)</span>
                </span>
                <span>
                  Sitemaps: <strong class="font-medium text-default">{{ site.sitemaps.totalUrls.toLocaleString('en-US') }}</strong> URLs across {{ site.sitemaps.count }} {{ site.sitemaps.count === 1 ? 'file' : 'files' }}
                  <span v-if="site.sitemaps.errors > 0" class="text-warning">
                    · {{ site.sitemaps.errors }} {{ site.sitemaps.errors === 1 ? 'error' : 'errors' }}
                  </span>
                </span>
                <span v-if="site.submissions.automaticSending !== null">
                  Automatic sending: <strong class="font-medium text-default">{{ site.submissions.automaticSending ? 'On' : 'Off' }}</strong>
                </span>
              </div>

              <div v-if="site.deindexed.length" class="space-y-2">
                <h3 class="text-sm font-semibold text-highlighted">
                  De-indexed URLs ({{ site.deindexedTotal.toLocaleString('en-US') }})
                </h3>
                <div class="overflow-x-auto rounded-lg border border-default bg-elevated">
                  <table class="w-full text-left text-sm">
                    <thead class="border-b border-default bg-muted/40 text-xs text-muted">
                      <tr>
                        <th class="px-3 py-2 font-medium">
                          URL
                        </th>
                        <th class="px-3 py-2 font-medium">
                          Google reason
                        </th>
                        <th class="px-3 py-2 font-medium whitespace-nowrap">
                          Date
                        </th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-default">
                      <tr v-for="item in site.deindexed" :key="`${item.url}:${item.date}`">
                        <td class="max-w-sm truncate px-3 py-2 font-mono text-xs text-default" :title="item.url">
                          {{ item.url }}
                        </td>
                        <td class="px-3 py-2 text-xs text-muted">
                          {{ item.googleReason || 'Not indexed' }}
                        </td>
                        <td class="px-3 py-2 text-xs whitespace-nowrap text-muted">
                          {{ formatDigestUtcDate(item.date) }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-if="site.deindexedTotal > site.deindexed.length" class="text-xs text-muted">
                  Showing {{ site.deindexed.length }} of {{ site.deindexedTotal.toLocaleString('en-US') }} de-indexed URLs.
                </p>
              </div>

              <div v-if="site.newlyIndexed.length" class="space-y-2">
                <h3 class="text-sm font-semibold text-highlighted">
                  Newly indexed and recovered URLs ({{ site.newlyIndexedTotal.toLocaleString('en-US') }})
                </h3>
                <div class="overflow-x-auto rounded-lg border border-default bg-elevated">
                  <table class="w-full text-left text-sm">
                    <thead class="border-b border-default bg-muted/40 text-xs text-muted">
                      <tr>
                        <th class="px-3 py-2 font-medium">
                          URL
                        </th>
                        <th class="px-3 py-2 font-medium whitespace-nowrap">
                          Date
                        </th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-default">
                      <tr v-for="item in site.newlyIndexed" :key="`${item.url}:${item.date}`">
                        <td class="max-w-md truncate px-3 py-2 font-mono text-xs text-default" :title="item.url">
                          {{ item.url }}
                        </td>
                        <td class="px-3 py-2 text-xs whitespace-nowrap text-muted">
                          {{ formatDigestUtcDate(item.date) }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-if="site.newlyIndexedTotal > site.newlyIndexed.length" class="text-xs text-muted">
                  Showing {{ site.newlyIndexed.length }} of {{ site.newlyIndexedTotal.toLocaleString('en-US') }} newly indexed URLs.
                </p>
              </div>

              <div v-if="site.topIssues.length" class="space-y-2">
                <h3 class="text-sm font-semibold text-highlighted">
                  Top non-indexed reasons
                </h3>
                <ul class="divide-y divide-default rounded-lg border border-default bg-elevated">
                  <li v-for="issue in site.topIssues" :key="issue.issueType" class="flex items-center justify-between gap-4 px-3 py-2 text-sm">
                    <span class="text-default">{{ issue.label }}</span>
                    <span class="font-mono text-xs text-muted">{{ issue.count.toLocaleString('en-US') }} URLs</span>
                  </li>
                </ul>
              </div>
            </div>
          </UiCard>
        </section>

        <p class="text-xs text-muted">
          Indexing verdicts come from Google URL Inspection. A Submission notifies a search engine that a page changed; each engine decides whether to index it.
        </p>

        <UiCard variant="subtle" size="md">
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="min-w-0">
              <p class="font-medium text-highlighted">
                Track indexing changes for your Sites
              </p>
              <p class="mt-0.5 text-sm text-muted">
                Get de-indexing alerts, monthly indexing summaries, and automatic IndexNow sending with Request Indexing.
              </p>
            </div>
            <UiButton to="/" purpose="secondary" size="sm" trailing-icon="next">
              Get Request Indexing
            </UiButton>
          </div>
        </UiCard>
      </main>
    </div>
  </div>
</template>
