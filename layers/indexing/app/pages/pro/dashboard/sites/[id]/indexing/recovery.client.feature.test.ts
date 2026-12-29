import type { MockInstance } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import RecoveryPage from './recovery.vue'

const diagnostics = ref({ summary: { totalUrls: 0, indexed: 0, indexedPercent: 0 }, issues: [] as { type: string, count: number }[], meta: { inspectedCount: 0 } })
const status = ref('success')
const error = ref(null)
const hold = ref<string | null>(null)
const gscData = ref<{ isComplete?: boolean, syncStatus?: string, oldestDate?: string, newestDate?: string, permissionLost?: boolean } | null>(null)
const indexedUrls = ref({ urls: [] as Record<string, unknown>[], pagination: { total: 0, hasMore: false } })
const trafficData = ref<{ rows: Record<string, unknown>[], totalCount: number } | null>({ rows: [], totalCount: 0 })
const trafficError = ref<unknown>(null)

vi.mock('#layers/indexing/app/internal/components/indexing/IndexingRejectionClusters.vue', () => ({ default: defineComponent({ render: () => h('div') }) }))
vi.mock('#layers/pro-gsc/app/components/pro/ProSiteSourceHealthBanner.vue', () => ({ default: defineComponent({ render: () => null }) }))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProGscdumpIndexingDiagnostics: () => ({ data: diagnostics, status, error, refresh: vi.fn() }),
  useProGscdumpIndexingUrls: (_siteId: unknown, params?: { status?: string }) => ({
    data: params?.status === 'indexed' ? indexedUrls : ref({ urls: [] }),
    status: ref('success'),
    error: ref(null),
    refresh: vi.fn(),
  }),
  useProGscdumpData: () => ({ data: trafficData, pending: ref(false), status: ref('success'), error: trafficError, refresh: vi.fn() }),
}))
vi.mock('#components', () => ({
  NuxtLink: defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) }),
  UiAlert: defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.action?.()]) }),
  UiButton: defineComponent({ setup: (_, { slots }) => () => h('button', slots.default?.()) }),
  UiCard: defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.header?.(), slots.default?.()]) }),
  UiHelpLabel: defineComponent({ props: ['text'], setup: props => () => h('span', props.text) }),
  UiSkeleton: defineComponent({ render: () => h('div', 'loading') }),
}))
Object.assign(globalThis, {
  definePageMeta: () => {},
  useSite: () => ({ siteId: ref('s_app'), site: ref({ id: 's_app', gscdumpSiteId: 's_engine' }), gscdumpSiteId: ref('s_engine'), hold, gscData, gscStatusError: ref(false), isLifecycleSettled: ref(true), refreshGscStatus: vi.fn() }),
})
const apps: ReturnType<typeof createApp>[] = []
function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(RecoveryPage)
  for (const name of ['ProPageStates', 'ProPageZone', 'UiEmptyState', 'UiAlert', 'UiSkeleton', 'UiStat']) {
    app.component(name, defineComponent({
      props: ['title', 'description'],
      setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.default?.()]),
    }))
  }
  app.component('UiCard', defineComponent({
    props: ['title', 'description'],
    setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.header?.(), slots.default?.()]),
  }))
  app.component('UiHelpLabel', defineComponent({
    props: ['text', 'tooltip'],
    setup: props => () => h('span', props.text),
  }))
  app.component('ConnectSearchConsoleButton', defineComponent({ render: () => null }))
  app.component('UiButton', defineComponent({ setup: (_, { slots }) => () => h('button', slots.default?.()) }))
  app.mount(host)
  apps.push(app)
  return host
}
let warnings: MockInstance<typeof console.warn>
beforeEach(() => {
  warnings = vi.spyOn(console, 'warn')
})
afterEach(() => {
  const renderWarnings = warnings.mock.calls.map(([message]) => String(message)).filter(message => /Failed to resolve component|no <Suspense> boundary/.test(message))
  warnings.mockRestore()
  expect(renderWarnings).toEqual([])
})

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  document.body.innerHTML = ''
  diagnostics.value = { summary: { totalUrls: 0, indexed: 0, indexedPercent: 0 }, issues: [], meta: { inspectedCount: 0 } }
  indexedUrls.value = { urls: [], pagination: { total: 0, hasMore: false } }
  trafficData.value = { rows: [], totalCount: 0 }
  trafficError.value = null
  hold.value = null
  gscData.value = null
  status.value = 'success'
})
describe('recovery evidence', () => {
  it('does not claim a clean Site when no URLs have been inspected', () => {
    const host = mount()
    expect(host.textContent).toContain('No URL Inspection results yet')
    expect(host.textContent).not.toContain('Google is not refusing pages')
  })
  it('short-circuits Held Sites without rendering an endless loading skeleton', () => {
    hold.value = 'size_limit'
    status.value = 'idle'
    const host = mount()
    expect(host.textContent).not.toContain('loading')
    expect(host.textContent).not.toContain('No URL Inspection results yet')
  })
  it('limits the empty diagnosis to the inspected URLs', async () => {
    const host = mount()
    diagnostics.value = { summary: { totalUrls: 2, indexed: 2, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 2 } }
    await nextTick()
    expect(host.textContent).toContain('No refusal reasons in the inspected URLs')
  })
  it('renders Dormant pages for indexed URLs with zero clicks and impressions when traffic coverage is verified', async () => {
    gscData.value = { isComplete: true, syncStatus: 'synced', oldestDate: '2026-01-01' }
    diagnostics.value = { summary: { totalUrls: 3, indexed: 3, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 3 } }
    indexedUrls.value = {
      urls: [
        { url: 'https://example.com/', verdict: 'PASS', lastCrawlTime: '2026-12-20T00:00:00.000Z' },
        { url: 'https://example.com/old/a', verdict: 'PASS', lastCrawlTime: '2026-09-01T00:00:00.000Z' },
        { url: 'https://example.com/old/b', verdict: 'PASS', lastCrawlTime: '2026-09-02T00:00:00.000Z' },
      ],
      pagination: { total: 3, hasMore: false },
    }
    trafficData.value = { rows: [], totalCount: 0 }
    const host = mount()
    await nextTick()
    expect(host.textContent).toContain('Dormant pages')
    expect(host.textContent).toContain('2 of 2 checked indexed pages had zero clicks and zero impressions.')
    expect(host.textContent).toContain('/old/a')
    expect(host.textContent).toContain('/old/b')
  })
  it('does not mark pages dormant when Search Console history does not cover the 90-day window', async () => {
    gscData.value = { isComplete: false, syncStatus: 'synced', oldestDate: '2026-12-20' }
    diagnostics.value = { summary: { totalUrls: 2, indexed: 2, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 2 } }
    indexedUrls.value = {
      urls: [
        { url: 'https://example.com/old/a', verdict: 'PASS', lastCrawlTime: '2026-09-01T00:00:00.000Z' },
      ],
      pagination: { total: 1, hasMore: false },
    }
    trafficData.value = { rows: [], totalCount: 0 }
    const host = mount()
    await nextTick()
    expect(host.textContent).toContain('Search Console page traffic is not available for this window yet.')
    expect(host.textContent).not.toContain('had zero clicks and zero impressions.')
  })
  it('does not mark pages dormant when Search Console history is failed, stale, or permission-lost', async () => {
    diagnostics.value = { summary: { totalUrls: 2, indexed: 2, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 2 } }
    indexedUrls.value = {
      urls: [
        { url: 'https://example.com/old/a', verdict: 'PASS', lastCrawlTime: '2026-09-01T00:00:00.000Z' },
      ],
      pagination: { total: 1, hasMore: false },
    }
    trafficData.value = { rows: [{ page: 'https://example.com/active', clicks: 5, impressions: 50 }], totalCount: 1 }

    // Failed backfill with old oldestDate must never pass as complete or claim "Too many ranked pages".
    gscData.value = { isComplete: false, syncStatus: 'error', oldestDate: '2025-01-01', newestDate: '2026-12-28' }
    const host = mount()
    await nextTick()
    expect(host.textContent).toContain('Search Console page traffic is not available for this window yet.')
    expect(host.textContent).not.toContain('Too many ranked pages')
    expect(host.textContent).not.toContain('had zero clicks and zero impressions.')

    // Permission-lost history with isComplete: true must be rejected.
    gscData.value = { isComplete: true, syncStatus: 'synced', permissionLost: true, oldestDate: '2025-01-01', newestDate: '2026-12-28' }
    await nextTick()
    expect(host.textContent).toContain('Search Console page traffic is not available for this window yet.')
    expect(host.textContent).not.toContain('had zero clicks and zero impressions.')

    // Stale history whose newestDate lags far behind the window end must also be rejected.
    gscData.value = { isComplete: true, syncStatus: 'synced', permissionLost: false, oldestDate: '2025-01-01', newestDate: '2026-06-01' }
    await nextTick()
    expect(host.textContent).toContain('Search Console page traffic is not available for this window yet.')
    expect(host.textContent).not.toContain('had zero clicks and zero impressions.')
  })
  it('treats coverage-incomplete provisioning errors as unavailable rather than a retry error', async () => {
    gscData.value = { isComplete: false, syncStatus: 'syncing', oldestDate: '2026-12-25' }
    diagnostics.value = { summary: { totalUrls: 2, indexed: 2, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 2 } }
    indexedUrls.value = {
      urls: [{ url: 'https://example.com/old/a', verdict: 'PASS', lastCrawlTime: '2026-09-01T00:00:00.000Z' }],
      pagination: { total: 1, hasMore: false },
    }
    trafficData.value = null
    trafficError.value = { code: 'PROVISIONING', reason: 'coverage-incomplete', message: 'Still syncing', retry: false }
    const host = mount()
    await nextTick()
    expect(host.textContent).not.toContain('Dormant pages could not load')
    expect(host.textContent).toContain('Search Console page traffic is not available for this window yet.')
  })
})
