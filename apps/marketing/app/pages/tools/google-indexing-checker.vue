<script setup lang="ts">
import type { ToolError } from '~~/layers/core/app/composables/useRateLimitError'
import { extractDomain, trackToolFathomEvent, useLoadingMessages, useToolSeo } from '~~/layers/core/app/composables/tools'
import { parseRateLimitError, toolErrorCode } from '~~/layers/core/app/composables/useRateLimitError'
import { useToolHistory } from '~~/layers/core/app/composables/useToolHistory'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'

const faqs = [
  {
    question: 'How do I check if Google indexed my page?',
    answer: 'Use the site: search operator (for example, site:example.com/page), Search Console\'s URL Inspection tool, or this free checker. A site: search gives an estimate from public search results. URL Inspection gives Google\'s own verdict and the detailed coverage state.',
  },
  {
    question: 'Why is my page not showing in Google?',
    answer: 'Common reasons include a new page Google has not discovered yet, robots.txt blocking crawlers, a noindex tag, a canonical pointing elsewhere, or Google crawling the page and choosing not to index it. Run URL Inspection in Search Console to read Google\'s exact reason before fixing the cause.',
  },
  {
    question: 'How long does Google take to index a new page?',
    answer: 'Google must discover and crawl a URL before indexing it. October 2026 reporting puts typical new-URL discovery around 20 hours, with slow cases reaching weeks or never. These internal observations are context, not a deadline for your page or a measure of API speed. A notification does not prove crawling or indexing.',
    sources: [
      { label: 'Reported Gary Illyes timing observations', to: 'https://www.seroundtable.com/google-crawling-indexing-serving-data-42225.html' },
      { label: 'Google Search Central', to: 'https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl' },
      { label: 'Understand Google Search timelines', to: 'https://nuxtseo.com/learn-seo/google-search-timelines' },
    ],
  },
  {
    question: 'What\'s the difference between "Discovered" and "Crawled" not indexed?',
    answer: '"Discovered - currently not indexed" means Google knows your URL exists but has not crawled it yet. "Crawled - currently not indexed" means Google visited the page and chose not to index it. Gary Illyes of Google named "dupe elimination" and "the general quality of the site" as two possible causes.',
    sources: [
      { label: 'Gary Illyes at SERP Conf 2024', to: 'https://www.youtube.com/watch?v=DJVaGCZLmt8' },
    ],
  },
  {
    question: 'How does this tool check indexing status?',
    answer: 'This tool runs a site: search through an API to see whether your URL is in Google\'s search results. The result is an estimate. For Google\'s own verdict and the detailed status, such as "Discovered" or "Crawled" but not indexed, connect your Google Search Console account.',
  },
]

useToolSeo({
  toolId: 'google-indexing-checker',
  description: 'Free tool to check whether Google has indexed your URL. See if the page appears in search results, and what to do if it does not.',
  faqs,
})

const route = useRoute()
const urlInput = ref('')
const loading = ref(false)
const error = ref<ToolError | null>(null)
const durationMs = ref<number | null>(null)
const result = ref<{
  url: string
  indexed: boolean
  matchedUrl?: string
  matchedTitle?: string
  totalSiteResults?: number
  cached?: boolean
  checkedAt: string
} | null>(null)

const { history, push: pushHistory, clear: clearHistory } = useToolHistory('google-indexing-checker')
const loadingMessages = useLoadingMessages([
  'Running a Google site: search…',
  'Matching your URL against public search results…',
])

const checkedDomain = computed(() => result.value ? extractDomain(result.value.url) : undefined)
const feedbackContext = computed(() => ({
  hasError: Boolean(error.value),
  ...(error.value ? { errorCode: toolErrorCode(error.value) } : {}),
  ...(result.value
    ? {
        indexed: result.value.indexed,
        cached: Boolean(result.value.cached),
        resultCount: result.value.totalSiteResults ?? (result.value.indexed ? 1 : 0),
      }
    : {}),
  urlCount: 1,
  ...(durationMs.value !== null ? { durationMs: durationMs.value } : {}),
}))

function checkIndex() {
  const trimmed = urlInput.value.trim()
  if (!trimmed)
    return

  const startedAt = Date.now()
  loading.value = true
  error.value = null
  result.value = null
  durationMs.value = null
  loadingMessages.start()
  trackToolFathomEvent('tool:check-index:run')

  if (import.meta.client) {
    void navigateTo({ query: { ...route.query, url: trimmed } }, { replace: true })
  }

  getAppFetch()('/api/tools/check-index', {
    method: 'POST',
    body: { url: trimmed },
  })
    .then((data) => {
      result.value = data
      pushHistory(trimmed)
    })
    .catch((err: unknown) => {
      error.value = parseRateLimitError(err)
    })
    .finally(() => {
      durationMs.value = Date.now() - startedAt
      loadingMessages.stop()
      loading.value = false
    })
}

function selectFromHistory(query: string) {
  urlInput.value = query
  checkIndex()
}

onMounted(() => {
  const initialUrl = typeof route.query.url === 'string' ? route.query.url.trim() : ''
  if (initialUrl) {
    urlInput.value = initialUrl
    checkIndex()
  }
})
</script>

<template>
  <ToolsToolPageLayout>
    <ToolsToolHero
      title="Google Index"
      accent="Checker"
      description="Check whether a URL appears in Google search results."
    />

    <ToolsToolInputGlow>
      <ToolsToolUrlInput
        v-model="urlInput"
        label="Page URL"
        placeholder="https://example.com/page"
        button-text="Check URL"
        loading-text="Checking…"
        :loading="loading"
        :history="history"
        @submit="checkIndex"
        @select-history="selectFromHistory"
        @clear-history="clearHistory"
      />
    </ToolsToolInputGlow>

    <ToolsToolError :error="error" :on-retry="checkIndex" />

    <ToolsToolLoadingMessage :show="loading" :message="loadingMessages.message.value" />

    <!-- Result -->
    <div v-if="result">
      <div
        class="rounded-xl bg-elevated border p-6 mb-6"
        :class="result.indexed ? 'border-success/40' : 'border-error/40'"
      >
        <div class="flex items-start gap-4">
          <div
            class="p-2.5 rounded-xl shrink-0"
            :class="result.indexed ? 'bg-success/10' : 'bg-error/10'"
          >
            <UIcon
              :name="result.indexed ? 'i-heroicons-check-circle' : 'i-heroicons-x-circle'"
              class="size-7"
              :class="result.indexed ? 'text-success' : 'text-error'"
            />
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-2 mb-1">
              <h2
                class="font-title text-2xl font-bold"
                :class="result.indexed ? 'text-success' : 'text-error'"
              >
                {{ result.indexed ? 'Indexed' : 'Not indexed' }}
              </h2>
              <UBadge v-if="result.cached" color="neutral" variant="subtle" size="xs">
                Cached
              </UBadge>
            </div>
            <p class="text-sm text-toned mb-2">
              Estimate from a Google <span class="whitespace-nowrap"><code>site:</code> search</span>
            </p>
            <p class="text-sm text-muted font-mono truncate mb-2">
              {{ result.url }}
            </p>
            <div v-if="result.indexed && result.matchedTitle" class="mt-3 p-3 rounded-lg bg-default border border-default">
              <p class="text-sm font-medium text-highlighted">
                {{ result.matchedTitle }}
              </p>
              <p class="text-xs text-primary mt-1 truncate font-mono">
                {{ result.matchedUrl }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <ToolsToolInspectionCta :url="result.url" class="mb-6" />

      <!-- Next steps -->
      <div v-if="!result.indexed" class="grid sm:grid-cols-2 gap-4">
        <UiCard variant="default">
          <h3 class="font-semibold text-highlighted mb-1">
            Find out why Google left it out
          </h3>
          <p class="text-sm text-muted mb-3">
            Read what each Search Console reason means and the first fix to try before requesting a recrawl.
          </p>
          <UiButton to="/why-is-my-page-not-indexed" size="sm" purpose="secondary">
            Read the reasons
          </UiButton>
        </UiCard>
        <UiCard variant="default">
          <h3 class="font-semibold text-highlighted mb-1">
            Request indexing in Search Console
          </h3>
          <p class="text-sm text-muted mb-3">
            Google recommends URL Inspection for a few URLs and a sitemap for many. The Indexing API covers job posting and livestream pages only.
          </p>
          <UiButton to="/request-indexing-google-search-console" size="sm" purpose="secondary">
            Read the URL Inspection steps
          </UiButton>
        </UiCard>
      </div>
    </div>

    <ToolsToolFeedback
      v-if="result || error"
      tool-id="google-indexing-checker"
      :context="feedbackContext"
    />

    <ToolsToolFaq :faqs="faqs" />

    <ToolsToolRelatedLinks current-tool-id="google-indexing-checker" :domain="checkedDomain" />
  </ToolsToolPageLayout>
</template>
