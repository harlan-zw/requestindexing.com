import type { H3Event } from 'h3'
import type { SitemapLiveness } from '../layers/indexing/shared/contracts/sitemap-liveness'
import { getQuery, mockEvent } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import handler from '../layers/indexing/server/api/pro/sites/[id]/sitemap-liveness.get'

const probe = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<SitemapLiveness>>())

vi.mock('#layers/pro-saas/server/utils/handler', () => ({
  defineProApiHandler: (_options: unknown, run: unknown) => run,
}))
vi.mock('#layers/indexing/server/utils/sitemap-liveness', async importOriginal => ({
  ...await importOriginal<typeof import('../layers/indexing/server/utils/sitemap-liveness')>(),
  probeSitemap: probe,
}))

const run = handler as unknown as (context: {
  event: H3Event
  site: { site: { gscdumpSiteUrl: string | null, property?: string } }
}) => Promise<SitemapLiveness | null>

function request(siteUrl: string | null, sitemap?: string) {
  const pending: Promise<unknown>[] = []
  const event = mockEvent(`https://app.example.test/probe${sitemap ? `?sitemap=${encodeURIComponent(sitemap)}` : ''}`)
  event.req.waitUntil = (work) => {
    pending.push(work)
  }
  return {
    pending,
    run: () => run({ event, site: { site: { gscdumpSiteUrl: siteUrl } } }),
    async drain() {
      while (pending.length)
        await Promise.all(pending.splice(0))
    },
  }
}

function result(statusCode = 200): SitemapLiveness {
  return { status: 'reachable', statusCode, durationMs: 10, checkedAt: new Date().toISOString() }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-29T00:00:00Z'))
  vi.stubGlobal('getQuery', getQuery)
  probe.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('sitemap liveness cache', () => {
  it('tracks a stale refresh until the new result reaches the cache', async () => {
    const initial = result()
    probe.mockResolvedValueOnce(initial)
    const first = request('refresh.example.test')
    expect(await first.run()).toEqual(initial)
    expect(first.pending.length).toBeGreaterThan(0)
    await first.drain()

    vi.setSystemTime(Date.now() + 31 * 60 * 1000)
    const refreshed = result(204)
    const refresh = Promise.withResolvers<SitemapLiveness>()
    probe.mockReturnValueOnce(refresh.promise)
    const stale = request('https://refresh.example.test/')
    try {
      expect(await stale.run()).toEqual(initial)
      expect(probe).toHaveBeenCalledTimes(2)
      expect(stale.pending.length).toBeGreaterThan(0)
    }
    finally {
      refresh.resolve(refreshed)
      await stale.drain()
    }

    expect(await request('refresh.example.test').run()).toEqual(refreshed)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('reuses normalized keys across requests and separates Sites and submitted Sitemaps', async () => {
    const value = result()
    probe.mockResolvedValue(value)
    const first = request('keys.example.test', 'https://keys.example.test/one.xml')
    expect(await first.run()).toEqual(value)
    await first.drain()
    expect(await request('sc-domain:keys.example.test', 'https://keys.example.test/one.xml').run()).toEqual(value)
    expect(probe).toHaveBeenCalledTimes(1)

    const otherSitemap = request('keys.example.test', 'https://keys.example.test/two.xml')
    expect(await otherSitemap.run()).toEqual(value)
    await otherSitemap.drain()
    const otherSite = request('other.example.test')
    expect(await otherSite.run()).toEqual(value)
    await otherSite.drain()
    expect(probe).toHaveBeenCalledTimes(3)
    expect(probe).toHaveBeenNthCalledWith(1, 'keys.example.test', {}, 'https://keys.example.test/one.xml')
    expect(probe).toHaveBeenNthCalledWith(2, 'keys.example.test', {}, 'https://keys.example.test/two.xml')
  })
})
