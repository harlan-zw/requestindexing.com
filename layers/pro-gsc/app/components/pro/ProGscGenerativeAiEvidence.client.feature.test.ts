import type { GscSearchType } from '@gscdump/contracts'
import type { GenerativeAiReportDataV1 } from '@gscdump/contracts/v1'
import type { Period } from '@gscdump/sdk/period'
import type { App, WatchSource } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, createSSRApp, defineComponent, h, onMounted, onServerPrefetch, shallowRef, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ProGscGenerativeAiEvidence from './ProGscGenerativeAiEvidence.vue'

const mock = vi.hoisted(() => ({ getSiteGenerativeAiReport: vi.fn() }))

vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (key: WatchSource<string>, siteId: () => string | undefined, read: (
    siteId: string,
    client: typeof mock,
    signal: AbortSignal,
  ) => Promise<GenerativeAiReportDataV1>) => {
    const data = shallowRef<GenerativeAiReportDataV1 | null>(null)
    const status = shallowRef('pending')
    async function load() {
      const id = siteId()
      if (id) {
        data.value = await read(id, mock, new AbortController().signal)
        status.value = 'success'
      }
    }
    onServerPrefetch(load)
    onMounted(() => watch(key, load, { immediate: true }))
    return { data, status, error: shallowRef(null), refresh: vi.fn() }
  },
}))
vi.mock('./ProGscReadError.vue', () => ({ default: defineComponent({ render: () => null }) }))
vi.mock('./ProGraphGsc.vue', () => ({
  default: defineComponent({
    props: { reportingDays: String },
    setup: props => () => h('div', { 'aria-label': 'Search Console trend', 'data-reporting-days': props.reportingDays }),
  }),
}))

const report: GenerativeAiReportDataV1 = {
  source: 'google',
  searchType: 'webMultimodal',
  startDate: '2026-05-18',
  endDate: '2026-06-01',
  dimension: 'date',
  rows: [
    { keys: ['2026-05-18'], clicks: 1, impressions: 2, ctr: 0.5 },
    { keys: ['2026-06-01'], clicks: 0, impressions: 40, ctr: 0 },
  ],
}
const pageUrl = 'https://example.test/Guide%2FPart?source=example%3Ffoo'

function render(overrides: Partial<InstanceType<typeof ProGscGenerativeAiEvidence>['$props']> = {}) {
  const app = createSSRApp(ProGscGenerativeAiEvidence, {
    siteId: 's_local',
    gscdumpSiteId: 's_engine',
    pageUrl,
    period: 'custom:2026-05-01:2026-06-01',
    searchType: 'webMultimodal',
    stableData: true,
    ...overrides,
  })
  registerUi(app)
  return renderToString(app)
}

function registerUi(app: App) {
  app.component('UiCard', defineComponent({ setup: (_, { slots }) => () => h('section', [slots.actions?.(), slots.default?.()]) }))
  app.component('UiButton', defineComponent({ props: { to: String }, setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) }))
  app.component('UiStat', defineComponent({ props: { title: String, value: [String, Number] }, setup: props => () => h('span', `${props.title}: ${props.value}`) }))
  app.component('UiChartSkeleton', defineComponent({ render: () => null }))
  app.component('UiEmptyState', defineComponent({ props: { title: String }, setup: props => () => h('p', props.title) }))
}

beforeEach(() => {
  vi.setSystemTime(new Date('2026-06-20T18:00:00Z'))
  mock.getSiteGenerativeAiReport.mockReset()
  mock.getSiteGenerativeAiReport.mockResolvedValue(report)
})

afterEach(() => vi.useRealTimers())

it('plots the exact URL from the first supported date and weights CTR across the daily rows', async () => {
  const html = await render()

  expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledExactlyOnceWith({
    params: { siteId: 's_engine' },
    query: { page: pageUrl, searchType: 'webMultimodal', dimension: 'date', limit: 500, startDate: '2026-05-18', endDate: '2026-06-01' },
  }, { signal: expect.any(AbortSignal) })
  expect(html).toContain('Impressions: 42')
  expect(html).toContain('Clicks: 1')
  expect(html).toContain('CTR: 2.4%')
  expect(html).toContain('aria-label="Search Console trend"')
  expect(html).toContain('data-reporting-days="gsc-finalized"')
  expect(html).toContain('/pro/dashboard/sites/s_local/indexing/urls?search=')
})

it('explains an empty report without inventing counts', async () => {
  mock.getSiteGenerativeAiReport.mockResolvedValue({ ...report, rows: [] })

  const html = await render()

  expect(html).toContain('No generative AI data for this page')
  expect(html).not.toContain('Impressions: 0')
  expect(html).not.toContain('aria-label="Search Console trend"')
})

it('shows the observation date when Google returns a single day in a wider range', async () => {
  mock.getSiteGenerativeAiReport.mockResolvedValue({
    ...report,
    rows: [{ keys: ['2026-05-20'], clicks: 1, impressions: 5, ctr: 0.2 }],
  })

  const html = await render()

  expect(html).toContain('May 20, 2026')
  expect(html).not.toContain('aria-label="Search Console trend"')
})

it('skips the report when the date range predates the data', async () => {
  const html = await render({ period: 'custom:2026-05-01:2026-05-10' })

  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
  expect(html).toContain('Google provides generative AI data from')
})

it('keeps provisional days out of the AI trend when the page shows estimates', async () => {
  await render({ period: 'custom:2026-06-01:2026-06-20', stableData: false })

  expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledWith({
    params: { siteId: 's_engine' },
    query: expect.objectContaining({ startDate: '2026-06-01', endDate: '2026-06-17' }),
  }, { signal: expect.any(AbortSignal) })
})

it('does not request an AI report for a range with only provisional days', async () => {
  const html = await render({ period: 'custom:2026-06-18:2026-06-20', stableData: false })

  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
  expect(html).toContain('Choose an earlier date range to see finalized data.')
})

it.each(['period', 'search type'] as const)('uses the new stable cutoff when the %s changes after a day rolls over', async (filter) => {
  const period = shallowRef<Period>('custom:2026-06-01:2026-06-20')
  const searchType = shallowRef<GscSearchType>('web')
  const app = createApp({ setup: () => () => h(ProGscGenerativeAiEvidence, {
    siteId: 's_local',
    gscdumpSiteId: 's_engine',
    pageUrl,
    searchType: searchType.value,
    stableData: false,
    period: period.value,
  }) })
  registerUi(app)
  app.mount(document.createElement('div'))
  try {
    expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledTimes(1)
    vi.setSystemTime(new Date('2026-06-21T18:00:00Z'))
    if (filter === 'period')
      period.value = 'custom:2026-06-02:2026-06-21'
    else
      searchType.value = 'webMultimodal'

    await vi.waitFor(() => expect(mock.getSiteGenerativeAiReport).toHaveBeenLastCalledWith({
      params: { siteId: 's_engine' },
      query: expect.objectContaining({ searchType: searchType.value, endDate: '2026-06-18' }),
    }, { signal: expect.any(AbortSignal) }))
  }
  finally {
    app.unmount()
  }
})

it.each(['custom:2026-05-01:2026-06-01', 'custom:2026-05-01:2026-05-10'] as const)('does not forward a page URL with credentials in %s', async (period) => {
  const html = await render({ pageUrl: 'https://viewer:placeholder@example.test/guide', period })

  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
  expect(html).not.toContain('Check indexing status')
})
