import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1, GenerativeAiReportQueryV1 } from '@gscdump/contracts/v1'
import type { CompareMode } from '@gscdump/sdk/period'
import type { ViewState } from '@nuxtseo/design-system/app/shared/view-state'
import type { PropType } from 'vue'
import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, onMounted, shallowRef } from 'vue'
import GenerativeAiPage from '../../pages/pro/dashboard/sites/[id]/search-console/generative-ai.vue'
import ProGscGenerativeAiReport from './ProGscGenerativeAiReport.vue'

const mock = vi.hoisted(() => ({ getSiteGenerativeAiReport: vi.fn() }))
const refreshers = new Map<string, () => Promise<void>>()

vi.mock('nuxt/app', () => ({}))
vi.mock('#layers/pro-gsc/app/composables/useProGscFilters', () => ({
  useProGscFilters: () => ({
    period: shallowRef('custom:2026-11-17:2026-11-21'),
    compareMode: shallowRef('none'),
    searchType: shallowRef('web'),
    country: shallowRef(''),
    device: shallowRef(''),
  }),
}))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (_key: unknown, siteId: () => string | undefined, read: (
    id: string,
    client: { getSiteGenerativeAiReport: (input: { query: GenerativeAiReportQueryV1 }) => Promise<GenerativeAiReportDataV1> },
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
        data.value = await read(id, {
          getSiteGenerativeAiReport: (input) => {
            refreshers.set(input.query.dimension ?? 'total', refresh)
            return mock.getSiteGenerativeAiReport(input)
          },
        }, new AbortController().signal)
        status.value = 'success'
      }
      catch (cause) {
        data.value = null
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

function mount(searchType: GscSearchType = 'web', aiPage?: string, country = '', device = '', compareMode: CompareMode = 'none') {
  vi.stubGlobal('useRoute', () => ({ query: { aiPage }, hash: '' }))
  return render(createApp(ProGscGenerativeAiReport, {
    siteId: 's_local',
    siteHost: 'example.test',
    gscdumpSiteId: 's_engine',
    period: 'custom:2026-11-17:2026-11-21',
    compareMode,
    searchType,
    country,
    device,
  }))
}

function render(componentApp: ReturnType<typeof createApp>) {
  app = componentApp
  for (const component of ['ProPageZone', 'UiDataToolbar', 'UiWidgetState', 'UiMetricsRow', 'UiActiveFilters', 'UiButton', 'UiMetricToggle', 'UiChartSkeleton', 'UiChartBrushOverlay', 'UiTable', 'UiAlert', 'UiFilterMenu', 'NuxtLink'])
    app.component(component, pass)
  for (const component of ['UiSectionHeader', 'UiEmptyState'])
    app.component(component, defineComponent({ props: { title: String }, setup: props => () => h('h2', props.title) }))
  app.component('UiDataList', defineComponent({
    props: { state: Object as PropType<ViewState<readonly unknown[]>> },
    emits: ['retry'],
    setup: (props, { emit, slots }) => () => h('div', [
      props.state?._tag === 'data' ? props.state.data.flatMap(item => slots.default?.({ item }) ?? []) : [],
      props.state?._tag === 'data' && props.state.refreshError
        ? h('button', { onClick: () => emit('retry') }, 'Retry breakdown')
        : null,
    ]),
  }))
  app.component('UiDisclosure', defineComponent({
    props: { label: String, open: Boolean },
    emits: ['update:open'],
    setup: (props, { emit, slots }) => () => h('div', [
      h('button', { onClick: () => emit('update:open', !props.open) }, props.label),
      props.open && slots.default?.(),
    ]),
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
  refreshers.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('compares the preceding finalized days with the same Page, Country, and Device filters', async () => {
  const page = 'https://example.test/guide'
  mount('web', page, 'aus', 'MOBILE', 'previous')
  await vi.waitFor(() => {
    expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ startDate: '2026-11-12', endDate: '2026-11-16', dimension: 'date', page, country: 'aus', device: 'MOBILE' }),
    }))
    expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledWith(expect.objectContaining({
      query: expect.objectContaining({ startDate: '2026-11-12', endDate: '2026-11-16', limit: 1, page, country: 'aus', device: 'MOBILE' }),
    }))
  })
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
  const host = mount('discover', page, 'aus', 'MOBILE')

  await vi.waitFor(() => expect(host.textContent).toContain('Australia'))

  const queries = mock.getSiteGenerativeAiReport.mock.calls.map(([{ query }]) => query)
  expect(queries.map(query => query.dimension ?? 'total').sort()).toEqual(['country', 'date', 'total'])
  expect(queries.every(query => query.page === page && query.searchType === 'discover')).toBe(true)
  expect(queries.every(query => query.country === 'aus' && query.device === undefined)).toBe(true)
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

it('sends Country and Device filters to every Web report read', async () => {
  const host = mount('web', undefined, 'usa,gbr', 'MOBILE')
  await vi.waitFor(() => expect(host.textContent).toContain('Australia'))

  const queries = mock.getSiteGenerativeAiReport.mock.calls.map(([{ query }]) => query)
  expect(queries.map(query => query.dimension ?? 'total').sort()).toEqual(['country', 'date', 'device', 'page', 'total'])
  for (const query of queries)
    expect(query).toMatchObject({ country: 'gbr,usa', device: 'MOBILE' })
})

it('lets a reader clear an oversized Country filter from a shared URL', () => {
  const code = (index: number) => `a${String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26)}`
  const country = Array.from({ length: 257 }, (_, index) => code(index)).join(',')
  const host = mount('web', undefined, country)

  expect(host.textContent).toContain('Choose fewer countries')
  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
})

it('keeps the open Country table through a transient refresh failure and retry', async () => {
  const host = mount()
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label)!
  await vi.waitFor(() => expect(button('All countries')).toBeDefined())
  button('All countries').click()
  const table = () => host.querySelector('[label="Generative AI performance by country"]')
  await vi.waitFor(() => expect(table()).not.toBeNull())
  const openTable = table()
  const retry = Promise.withResolvers<void>()
  mock.getSiteGenerativeAiReport.mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { status: 503 }))
  await refreshers.get('country')!()
  await vi.waitFor(() => expect(button('Retry breakdown')).toBeDefined())
  expect(table()).toBe(openTable)

  mock.getSiteGenerativeAiReport.mockImplementationOnce(async ({ query }) => {
    await retry.promise
    const result = report(query)
    return { ...result, rows: result.rows.map(row => ({ ...row, keys: ['gbr'] })) }
  })
  button('Retry breakdown').click()
  await vi.waitFor(() => expect(button('Retry breakdown')).toBeUndefined())
  expect(table()).toBe(openTable)
  retry.resolve()
  await vi.waitFor(() => expect(host.textContent).toContain('United Kingdom'))

  mock.getSiteGenerativeAiReport.mockRejectedValueOnce(Object.assign(new Error('Access denied'), { status: 403 }))
  await refreshers.get('country')!()
  await vi.waitFor(() => expect(table()).toBeNull())
})

it('drops the loaded breakdowns when the chart loses access to the Site', async () => {
  const host = mount()
  await vi.waitFor(() => expect(host.textContent).toContain('Australia'))

  const cause = new GscdumpV1Error({
    code: 'invalid_request',
    message: 'Report scope refused',
    status: 409,
    retryable: false,
    details: { reason: 'gsc_site_host_mismatch' },
  })
  mock.getSiteGenerativeAiReport.mockRejectedValueOnce(Object.assign(new Error('Report scope refused', { cause }), { statusCode: 409 }))
  await refreshers.get('date')!()

  expect(host.textContent).not.toContain('Australia')
  expect(host.textContent).not.toContain('Mobile')
})
