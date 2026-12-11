import type { GenerativeAiReportDataV1 } from '@gscdump/contracts/v1'
import { beforeEach, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h, onServerPrefetch, shallowRef } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ProGscGenerativeAiEvidence from './ProGscGenerativeAiEvidence.vue'

const mock = vi.hoisted(() => ({ getSiteGenerativeAiReport: vi.fn() }))

vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (_key: unknown, siteId: () => string | undefined, read: (
    siteId: string,
    client: typeof mock,
    signal: AbortSignal,
  ) => Promise<GenerativeAiReportDataV1>) => {
    const id = siteId()
    const data = shallowRef<GenerativeAiReportDataV1 | null>(null)
    const status = shallowRef('pending')
    if (id) {
      // gscdump is the transport boundary. Resolve before rendering the view.
      onServerPrefetch(async () => {
        data.value = await read(id, mock, new AbortController().signal)
        status.value = 'success'
      })
    }
    return { data, status, error: shallowRef(null), refresh: vi.fn() }
  },
}))
vi.mock('./ProGscReadError.vue', () => ({ default: defineComponent({ render: () => null }) }))

const report: GenerativeAiReportDataV1 = {
  source: 'google',
  searchType: 'webMultimodal',
  startDate: '2026-05-18',
  endDate: '2026-06-01',
  rows: [{ keys: [], clicks: 0, impressions: 42, ctr: 0 }],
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
  app.component('UiCard', defineComponent({ setup: (_, { slots }) => () => h('section', [slots.actions?.(), slots.default?.()]) }))
  app.component('UiButton', defineComponent({ props: { to: String }, setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) }))
  app.component('UiStat', defineComponent({ props: { title: String, value: [String, Number] }, setup: props => () => h('span', `${props.title}: ${props.value}`) }))
  app.component('UiSkeleton', defineComponent({ render: () => null }))
  return renderToString(app)
}

beforeEach(() => {
  mock.getSiteGenerativeAiReport.mockReset()
  mock.getSiteGenerativeAiReport.mockResolvedValue(report)
})

it('reads the exact URL and the selected search type, starting when Google has data', async () => {
  const html = await render()

  expect(mock.getSiteGenerativeAiReport).toHaveBeenCalledExactlyOnceWith({
    params: { siteId: 's_engine' },
    query: { page: pageUrl, searchType: 'webMultimodal', startDate: '2026-05-18', endDate: '2026-06-01' },
  }, { signal: expect.any(AbortSignal) })
  expect(html).toContain('Impressions: 42')
  expect(html).toContain('Clicks: 0')
  expect(html).toContain('/pro/dashboard/sites/s_local/indexing/urls?search=')
})

it('explains an empty report without inventing counts', async () => {
  mock.getSiteGenerativeAiReport.mockResolvedValue({ ...report, rows: [] })

  const html = await render()

  expect(html).toContain('Google returned no generative AI data for this page')
  expect(html).not.toContain('Impressions: 0')
})

it('skips the report when the date range predates the data', async () => {
  const html = await render({ period: 'custom:2026-05-01:2026-05-10' })

  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
  expect(html).toContain('Google provides generative AI data from')
})

it.each(['custom:2026-05-01:2026-06-01', 'custom:2026-05-01:2026-05-10'] as const)('does not forward a page URL with credentials in %s', async (period) => {
  const html = await render({ pageUrl: 'https://viewer:placeholder@example.test/guide', period })

  expect(mock.getSiteGenerativeAiReport).not.toHaveBeenCalled()
  expect(html).not.toContain('Check indexing status')
})
