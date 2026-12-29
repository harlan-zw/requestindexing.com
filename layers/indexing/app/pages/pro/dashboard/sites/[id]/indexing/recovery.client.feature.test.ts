import type { MockInstance } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import RecoveryPage from './recovery.vue'

const diagnostics = ref({ summary: { totalUrls: 0, indexed: 0, indexedPercent: 0 }, issues: [] as { type: string, count: number }[], meta: { inspectedCount: 0 } })
const status = ref('success')
const error = ref(null)
const indexedUrls = ref({ urls: [] as Record<string, unknown>[], pagination: { total: 0, hasMore: false } })
const trafficData = ref<{ rows: Record<string, unknown>[], totalCount: number } | null>({ rows: [], totalCount: 0 })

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
  useProGscdumpData: () => ({ data: trafficData, pending: ref(false), error: ref(null), refresh: vi.fn() }),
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
  useSite: () => ({ siteId: ref('s_app'), site: ref({ id: 's_app', gscdumpSiteId: 's_engine' }), gscdumpSiteId: ref('s_engine'), hold: ref(null), gscData: ref(null), gscStatusError: ref(false), isLifecycleSettled: ref(true), refreshGscStatus: vi.fn() }),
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
  status.value = 'success'
})
describe('recovery evidence', () => {
  it('does not claim a clean Site when no URLs have been inspected', () => {
    const host = mount()
    expect(host.textContent).toContain('No URL Inspection results yet')
    expect(host.textContent).not.toContain('Google is not refusing pages')
  })
  it('limits the empty diagnosis to the inspected URLs', async () => {
    const host = mount()
    diagnostics.value = { summary: { totalUrls: 2, indexed: 2, indexedPercent: 100 }, issues: [], meta: { inspectedCount: 2 } }
    await nextTick()
    expect(host.textContent).toContain('No refusal reasons in the inspected URLs')
  })
  it('renders Dormant pages for indexed URLs with zero clicks and impressions', async () => {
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
})
