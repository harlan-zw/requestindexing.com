import { afterEach, expect, it, vi } from 'vitest'
import siteReport from '../apps/marketing/server/api/tools/site-report.post'
import { getDomainOverview } from '../layers/core/server/app/services/dataforseo'

vi.hoisted(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
})
vi.mock('../layers/core/server/app/services/dataforseo', () => ({
  getDomainOverview: vi.fn(),
  dataForSeoCallContext: () => ({ tool: 'site-report' }),
}))
vi.mock('../layers/core/server/app/services/dataforseo-spend', () => ({
  checkDataForSeoBudget: async () => ({ blocked: false }),
}))
vi.mock('../layers/pro-saas/server/utils/rate-limit', () => ({ checkFreeToolRateLimit: vi.fn() }))
vi.mock('../apps/marketing/server/utils/define-tool-handler', () => ({ recordFreeToolWideEvent: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const domain = 'example.com'
const overview = { domain, estimatedIndexedPages: 0, organicTraffic: 101, organicKeywords: 11, topPages: [] }

function run(cached: unknown = null) {
  vi.stubGlobal('readBody', async () => ({ domain }))
  vi.stubGlobal('useStorage', () => ({ getItem: async () => cached, setItem: async () => {} }))
  return siteReport({} as never)
}

it.each([
  [0, 101, 11, 50],
  [0, null, null, 50],
  [5, 100, 10, 70],
  [5, 101, 10, 85],
  [5, 101, 11, 100],
] as const)('scores %i indexed pages, %s traffic and %s keywords', async (estimatedIndexedPages, organicTraffic, organicKeywords, healthScore) => {
  vi.mocked(getDomainOverview).mockResolvedValue({ ...overview, estimatedIndexedPages, organicTraffic, organicKeywords })
  expect(await run()).toMatchObject({ healthScore, cached: false })
})

it('corrects an old cached score without another provider call', async () => {
  const saved = { domain, overview, checkedAt: '2026-12-01T00:00:00Z', healthScore: 80, recommendations: [] }
  expect(await run(saved)).toMatchObject({ healthScore: 50, checkedAt: saved.checkedAt, cached: true })
  expect(getDomainOverview).not.toHaveBeenCalled()
})
