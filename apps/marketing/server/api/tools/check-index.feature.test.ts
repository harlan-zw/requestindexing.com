import { createError } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeToolUrlCacheKey } from '~~/layers/core/server/app/services/tool-cache'

vi.hoisted(() => {
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
})

const mocks = vi.hoisted(() => ({
  checkUrlIndexed: vi.fn(),
  checkUrlsIndexed: vi.fn(),
  checkBudget: vi.fn(async () => ({ blocked: false })),
  checkRateLimit: vi.fn(async () => undefined),
  body: {} as unknown,
  storage: new Map<string, unknown>(),
}))

vi.mock('~~/layers/core/server/app/services/dataforseo', () => ({
  checkUrlIndexed: mocks.checkUrlIndexed,
  checkUrlsIndexed: mocks.checkUrlsIndexed,
  dataForSeoCallContext: () => ({ tool: 'check-index' }),
}))
vi.mock('~~/layers/core/server/app/services/dataforseo-spend', () => ({
  checkDataForSeoBudget: mocks.checkBudget,
}))
vi.mock('#layers/pro-saas/server/utils/rate-limit', () => ({
  checkFreeToolRateLimit: mocks.checkRateLimit,
}))
vi.mock('../../utils/define-tool-handler', () => ({
  classifyToolFailure: () => 'unknown',
  createBudgetExhaustedError: (message: string) => createError({ statusCode: 503, message }),
  recordFreeToolWideEvent: vi.fn(),
}))

const { default: checkIndex } = await import('./check-index.post')
const { default: bulkCheck } = await import('./bulk-check.post')

const fakeEvent = {} as never

beforeEach(() => {
  mocks.storage.clear()
  mocks.checkUrlIndexed.mockReset()
  mocks.checkUrlsIndexed.mockReset()
  mocks.checkBudget.mockReset().mockResolvedValue({ blocked: false })
  mocks.checkRateLimit.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readBody', async () => mocks.body)
  vi.stubGlobal('useStorage', () => ({
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: unknown) => {
      mocks.storage.set(key, value)
    },
  }))
})

describe('shared index checker validation and cache safety', () => {
  it.each([
    'https://alice:secret@clinic-example.org/page',
    'https://alice@clinic-example.org/page',
    'HTTPS://alice:secret@clinic-example.org/page',
    'ftp://alice:secret@clinic-example.org/page',
    'file:///etc/passwd',
    'https://clinic-example.org/discussion topic',
    'javascript:alert(1)',
  ])('rejects %j in both check-index and bulk-check before reading or writing cache', async (badUrl) => {
    mocks.body = { url: badUrl }
    await expect((checkIndex as (event: unknown) => Promise<unknown>)(fakeEvent)).rejects.toMatchObject({ statusCode: 400 })

    mocks.body = { urls: [badUrl] }
    await expect((bulkCheck as (event: unknown) => Promise<unknown>)(fakeEvent)).rejects.toMatchObject({ statusCode: 400 })

    expect(mocks.checkUrlIndexed).not.toHaveBeenCalled()
    expect(mocks.checkUrlsIndexed).not.toHaveBeenCalled()
    expect(mocks.storage.size).toBe(0)
  })

  it('accepts uppercase HTTPS scheme and normalizes it in both check-index and bulk-check', async () => {
    mocks.checkUrlIndexed.mockImplementation(async (url: string) => ({
      url,
      indexed: true,
      matchedUrl: url,
      matchedTitle: 'Clinic Page',
      totalSiteResults: 1,
    }))
    mocks.body = { url: 'HTTPS://clinic-example.org/page' }

    const single = await (checkIndex as (event: unknown) => Promise<{ url: string }>)(fakeEvent)
    expect(mocks.checkUrlIndexed).toHaveBeenCalledWith('https://clinic-example.org/page', expect.anything())
    expect(single.url).toBe('https://clinic-example.org/page')

    mocks.storage.clear()
    mocks.checkUrlsIndexed.mockImplementation(async (urls: string[]) => urls.map(url => ({
      _tag: 'Checked' as const,
      url,
      indexed: true,
      matchedUrl: url,
      matchedTitle: 'Clinic Page',
      totalSiteResults: 1,
    })))
    mocks.body = { urls: ['HTTPS://clinic-example.org/page'] }

    const bulk = await (bulkCheck as (event: unknown) => Promise<{ results: Array<{ url: string }> }>)(fakeEvent)
    expect(mocks.checkUrlsIndexed).toHaveBeenCalledWith(['https://clinic-example.org/page'], expect.anything())
    expect(bulk.results[0]?.url).toBe('https://clinic-example.org/page')
  })

  it('strips fragments before checking and caching in check-index and bulk-check', async () => {
    mocks.checkUrlIndexed.mockImplementation(async (url: string) => ({
      url,
      indexed: true,
      matchedUrl: url,
      matchedTitle: 'Clinic Page',
      totalSiteResults: 1,
    }))
    mocks.body = { url: 'https://clinic-example.org/page#private-token' }

    const single = await (checkIndex as (event: unknown) => Promise<{ url: string }>)(fakeEvent)

    expect(mocks.checkUrlIndexed).toHaveBeenCalledWith('https://clinic-example.org/page', expect.anything())
    expect(single.url).toBe('https://clinic-example.org/page')
    expect(JSON.stringify([...mocks.storage.values()])).not.toContain('private-token')

    mocks.storage.clear()
    mocks.checkUrlsIndexed.mockImplementation(async (urls: string[]) => urls.map(url => ({
      _tag: 'Checked' as const,
      url,
      indexed: true,
      matchedUrl: url,
      matchedTitle: 'Clinic Page',
      totalSiteResults: 1,
    })))
    mocks.body = { urls: ['https://clinic-example.org/page#another-token'] }

    const bulk = await (bulkCheck as (event: unknown) => Promise<{ results: Array<{ url: string }> }>)(fakeEvent)

    expect(mocks.checkUrlsIndexed).toHaveBeenCalledWith(['https://clinic-example.org/page'], expect.anything())
    expect(bulk.results[0]?.url).toBe('https://clinic-example.org/page')
    expect(JSON.stringify([...mocks.storage.values()])).not.toContain('another-token')
  })

  it('replaces any legacy cached raw url field with the caller normalized url on cache hit', async () => {
    const key = normalizeToolUrlCacheKey('https://clinic-example.org/page')
    mocks.storage.set(key, {
      url: 'https://alice:leaked-secret@clinic-example.org/page#fragment',
      indexed: true,
      matchedUrl: 'https://clinic-example.org/page',
      matchedTitle: 'Clinic Page',
      totalSiteResults: 1,
      checkedAt: '2026-12-01T00:00:00.000Z',
    })

    mocks.body = { url: 'https://clinic-example.org/page' }
    const single = await (checkIndex as (event: unknown) => Promise<{ url: string, cached: boolean }>)(fakeEvent)
    expect(single).toMatchObject({ url: 'https://clinic-example.org/page', cached: true })
    expect(JSON.stringify(single)).not.toContain('leaked-secret')

    mocks.body = { urls: ['https://clinic-example.org/page'] }
    const bulk = await (bulkCheck as (event: unknown) => Promise<{ results: Array<{ url: string }> }>)(fakeEvent)
    expect(bulk.results[0]).toMatchObject({ url: 'https://clinic-example.org/page' })
    expect(JSON.stringify(bulk)).not.toContain('leaked-secret')
  })
})
