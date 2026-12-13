import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1, GenerativeAiReportQueryV1 } from '@gscdump/contracts/v1'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, onMounted, shallowRef } from 'vue'
import GenerativeAiPage from '../../pages/pro/dashboard/sites/[id]/search-console/generative-ai.vue'
import ProGscGenerativeAiReport from './ProGscGenerativeAiReport.vue'

const mock = vi.hoisted(() => ({ getSiteGenerativeAiReport: vi.fn() }))

vi.mock('nuxt/app', () => ({}))
vi.mock('#layers/pro-gsc/app/composables/useProGscFilters', () => ({
  useProGscFilters: () => ({
    period: shallowRef('custom:2026-11-17:2026-11-21'),
    searchType: shallowRef('web'),
  }),
}))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (_key: unknown, siteId: () => string | undefined, read: (
    id: string,
    client: typeof mock,
    signal: AbortSignal,
  ) => Promise<GenerativeAiReportDataV1>) => {
    const data = shallowRef<GenerativeAiReportDataV1 | null>(null)
    const error = shallowRef<unknown>(null)
    const status = shallowRef('idle')
    async function refresh() {
      const id = siteId()
      if (!id)
        return
      status.value = 'pending'
      error.value = null
      try {
        data.value = await read(id, mock, new AbortController().signal)
        status.value = 'success'
      }
      catch (cause) {
        error.value = cause
        status.value = 'error'
      }
    }
    onMounted(refresh)
    return { data, status, error, refresh }
  },
}))
vi.mock('./ProDateRangePicker.vue', () => ({ default: defineComponent({ render: () => null }) }))
vi.mock('./SearchTypePicker.vue', () => ({ default: defineComponent({ render: () => null }) }))
vi.mock('./ProGraphGsc.vue', () => ({
  default: defineComponent({
    props: { loading: Boolean, failure: Object, onRetry: Function },
    setup: props => () => h('div', { 'data-testid': 'trend' }, [
      props.loading ? 'Loading trend' : 'Daily trend',
      props.failure ? h('button', { onClick: props.onRetry as () => void }, 'Retry chart') : null,
    ]),
  }),
}))

const fixtures = {
  date: ['2026-11-17', '2026-11-18'],
  page: ['https://example.test/guide'],
  country: ['aus'],
  device: ['MOBILE'],
}

function report(query: GenerativeAiReportQueryV1): GenerativeAiReportDataV1 {
  const groups = query.dimension ? fixtures[query.dimension] : [undefined]
  return {
    source: 'google',
    startDate: query.startDate,
    endDate: query.endDate,
    searchType: query.searchType ?? 'web',
    dimension: query.dimension,
    rows: groups.map(key => ({ keys: key ? [key] : [], clicks: 2, impressions: 20, ctr: 0.1 })),
  }
}

let app: ReturnType<typeof createApp> | undefined
const pass = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) })

function mount(searchType: GscSearchType = 'web', aiPage?: string) {
  vi.stubGlobal('useRoute', () => ({ query: { aiPage }, hash: '' }))
  return render(createApp(ProGscGenerativeAiReport, {
    siteId: 's_local',
    siteHost: 'example.test',
    gscdumpSiteId: 's_engine',
    period: 'custom:2026-11-17:2026-11-21',
    searchType,
  }))
}

function render(componentApp: ReturnType<typeof createApp>) {
  app = componentApp
  for (const component of ['ProPageZone', 'UiDataToolbar', 'UiWidgetState', 'UiMetricsRow', 'UiDisclosure', 'UiActiveFilters', 'UiButton', 'UiMetricToggle', 'UiChartSkeleton', 'UiTable', 'UiAlert', 'NuxtLink'])
    app.component(component, pass)
  for (const component of ['UiSectionHeader', 'UiEmptyState'])
    app.component(component, defineComponent({ props: { title: String }, setup: props => () => h('h2', props.title) }))
  app.component('UiDataList', defineComponent({
    props: { items: Array },
    setup: (props, { slots }) => () => h('div', props.items?.map(item => slots.default?.({ item }))),
  }))
  const host = document.createElement('div')
  app.mount(host)
  return host
}

beforeEach(() => {
  vi.setSystemTime(new Date('2026-12-12T18:00:00Z'))
  mock.getSiteGenerativeAiReport.mockReset()
  mock.getSiteGenerativeAiReport.mockImplementation(async ({ query }) => report(query))
})

afterEach(() => {
  app?.unmount()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('keeps each breakdown visible during a chart failure and retry', async () => {
  let dateAttempts = 0
  const retry = Promise.withResolvers<void>()
  mock.getSiteGenerativeAiReport.mockImplementation(async ({ query }) => {
    if (query.dimension === 'date') {
      if (++dateAttempts === 1)
        throw new Error('Chart unavailable')
      await retry.promise
    }
    return report(query)
  })
  const host = mount()
  const content = () => host.textContent ?? ''

  await vi.waitFor(() => {
    expect(content()).toContain('Retry chart')
    for (const value of ['/guide', 'Australia', 'Mobile'])
      expect(content()).toContain(value)
  })
  expect(content().indexOf('Daily trend')).toBeLessThan(content().indexOf('Pages'))
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(content()).toContain('Loading trend'))
  for (const value of ['/guide', 'Australia', 'Mobile'])
    expect(content()).toContain(value)
  retry.resolve()
  await vi.waitFor(() => expect(content()).toContain('Daily trend'))
  expect(mock.getSiteGenerativeAiReport.mock.calls.map(([{ query }]) => query.dimension ?? 'total').sort())
    .toEqual(['country', 'date', 'date', 'device', 'page', 'total'])
})

it('uses the exact Page URL for an eligible Discover drilldown', async () => {
  const page = 'https://example.test/guide%2Fpart?source=test'
  const host = mount('discover', page)

  await vi.waitFor(() => expect(host.textContent).toContain('Australia'))

  const queries = mock.getSiteGenerativeAiReport.mock.calls.map(([{ query }]) => query)
  expect(queries.map(query => query.dimension ?? 'total').sort()).toEqual(['country', 'date', 'total'])
  expect(queries.every(query => query.page === page && query.searchType === 'discover')).toBe(true)
  expect(host.textContent).not.toContain('Devices')
  expect(host.textContent).not.toContain('Pages')
})

it('does not issue a report when the Page filter points to a different host', () => {
  const host = mount('web', 'https://other.test/guide')

  expect(host.textContent).toContain('Choose a Page on this Site')
  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
})

it('loads the selected Page for an imported Domain property', async () => {
  const property = 'sc-domain:example.test'
  const page = 'https://example.test/guide'
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => ({ query: { aiPage: page }, hash: '' }))
  vi.stubGlobal('useSite', () => ({
    site: shallowRef({ url: property, domain: null, property, gscdumpSiteUrl: null }),
    siteId: shallowRef('s_local'),
    siteStatus: shallowRef('success'),
    gscdumpSiteId: shallowRef('s_engine'),
    isNotConnected: shallowRef(false),
  }))
  const host = render(createApp(GenerativeAiPage))

  await vi.waitFor(() => expect(host.textContent).toContain('Australia'))
  const queries = mock.getSiteGenerativeAiReport.mock.calls.map(([{ query }]) => query)
  expect(queries.map(query => query.dimension ?? 'total').sort()).toEqual(['country', 'date', 'device', 'total'])
  expect(queries.every(query => query.page === page)).toBe(true)
})
