import type { BingDataV1, BingSiteStateV1 } from '@gscdump/contracts/v1/http'
import type {
  FleetBingCrawlData,
  FleetBingCrawlPayload,
  FleetBingDimensionPayload,
  FleetBingSiteInput,
  FleetBingTrafficPayload,
} from './fleet-bing'
import { describe, expect, it } from 'vitest'
import {
  aggregateFleetBingDailySeries,
  aggregateFleetBingIndexingRollup,
  aggregateFleetBingRollup,
  bingCoversComparisonWindows,
  bingSyncCoversWindow,
  bingWindowHasSharedCoverage,
  buildFleetBingIndexingSiteRows,
  buildFleetBingScopeTooltip,
  buildFleetBingSiteRows,
  isFleetBingIndexingPath,
  isFleetBingPath,
  isFleetBingPerformancePath,
  mergeFleetBingPageRows,
  mergeFleetBingQueryRows,
  resolveFleetBingAnchorDate,
  resolveFleetBingDateRange,
  resolveFleetBingFetchWindows,
  resolveFleetBingSetupAction,
  sliceBingTrafficWindow,
  sortFleetBingIndexingSiteRows,
  sortFleetBingSiteRows,
  summarizeFleetBingDimensionStatus,
} from './fleet-bing'

function makeSite(id: string, hostname: string): FleetBingSiteInput {
  return { id, gscdumpSiteId: `s_${id}`, label: hostname, hostname }
}

function makeCollectingState(sitemapTag: 'submitted' | 'missing' | 'unknown' = 'submitted'): BingSiteStateV1 {
  return {
    _tag: 'collecting',
    remoteSiteUrl: 'https://example.com/',
    lastEvidenceAt: '2026-12-10T00:00:00Z',
    sitemap: sitemapTag === 'submitted'
      ? {
          _tag: 'submitted',
          checkedAt: '2026-12-10T00:00:00Z',
          sitemapCount: 1,
          urlCount: 120,
          lastCrawledAt: '2026-12-10T00:00:00Z',
          sitemaps: [{
            url: 'https://example.com/sitemap.xml',
            status: 'indexed',
            submittedAt: '2026-12-01T00:00:00Z',
            lastCrawledAt: '2026-12-10T00:00:00Z',
            urlCount: 120,
          }],
        }
      : sitemapTag === 'missing'
        ? { _tag: 'missing', checkedAt: '2026-12-10T00:00:00Z', lastSubmittedAt: null }
        : { _tag: 'unknown' },
  }
}

function makeTrafficPayload(
  rows: { date: string, clicks: number, impressions: number }[],
  coverage: { start: string, end: string } = { start: '2026-11-01', end: '2026-12-10' },
  syncTag: 'ready' | 'unavailable' = 'ready',
): FleetBingTrafficPayload {
  const sync: BingDataV1['sync'] = syncTag === 'ready'
    ? { _tag: 'ready', observedAt: '2026-12-10T00:00:00Z', providerStartDate: coverage.start, providerEndDate: coverage.end }
    : { _tag: 'unavailable', observedAt: '2026-12-10T00:00:00Z', lastAttemptAt: '2026-12-10T02:00:00Z', reason: 'rate-limited', providerStartDate: coverage.start, providerEndDate: coverage.end }
  return { status: 'ready', sync, rows, error: null }
}

function makeCrawlRow(date: string, overrides: Partial<FleetBingCrawlData['rows'][number]> = {}): FleetBingCrawlData['rows'][number] {
  return {
    date,
    crawledPages: 120,
    inIndex: 400,
    inLinks: 900,
    crawlErrors: 2,
    blockedByRobotsTxt: 5,
    containsMalware: 0,
    code2xx: 110,
    code301: 4,
    code302: 1,
    code4xx: 2,
    code5xx: 0,
    allOtherCodes: 0,
    connectionTimeout: 0,
    dnsFailures: 0,
    ...overrides,
  }
}

function makeCrawlPayload(rows: FleetBingCrawlData['rows'][number][], syncTag: 'ready' | 'unavailable' = 'ready'): FleetBingCrawlPayload {
  return {
    status: 'ready',
    data: {
      searchEngine: 'bing',
      siteUrl: 'https://example.com/',
      dataset: 'crawl',
      semantics: 'crawl-statistics',
      sync: syncTag === 'ready'
        ? { _tag: 'ready', observedAt: '2026-12-10T00:00:00Z', providerStartDate: rows[0]?.date ?? null, providerEndDate: rows.at(-1)?.date ?? null }
        : { _tag: 'unavailable', observedAt: '2026-12-10T00:00:00Z', lastAttemptAt: '2026-12-10T02:00:00Z', reason: 'delayed', providerStartDate: rows[0]?.date ?? null, providerEndDate: rows.at(-1)?.date ?? null },
      rows,
      pagination: { total: rows.length, limit: 366, offset: 0, hasMore: false },
    },
    error: null,
  }
}

describe('fleet-bing', () => {
  it('classifies Request Indexing Bing fleet routes', () => {
    expect(isFleetBingPerformancePath('/pro/dashboard/webmaster-tools/overview')).toBe(true)
    expect(isFleetBingPerformancePath('/pro/dashboard/webmaster-tools/queries')).toBe(true)
    expect(isFleetBingPerformancePath('/pro/dashboard/webmaster-tools/pages')).toBe(true)
    expect(isFleetBingPerformancePath('/pro/dashboard/webmaster-tools/indexing')).toBe(false)
    expect(isFleetBingIndexingPath('/pro/dashboard/webmaster-tools/indexing')).toBe(true)
    expect(isFleetBingPath('/pro/dashboard/webmaster-tools/indexing')).toBe(true)
    expect(isFleetBingPath('/pro/dashboard/search-console/overview')).toBe(false)
  })

  it('guards traffic window coverage, split YoY windows, and settled cohort anchor resolution', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const b = makeSite('site_b', 'beta.example.com')
    const sites = [a, b]
    const collectingIds = new Set(['site_a', 'site_b'])

    const fullSync = makeTrafficPayload([], { start: '2025-11-01', end: '2026-12-10' }).sync
    expect(bingSyncCoversWindow(fullSync, '2026-11-13', '2026-12-10')).toBe(true)
    expect(bingCoversComparisonWindows(fullSync, { start: '2026-11-13', end: '2026-12-10' }, { start: '2025-11-13', end: '2025-12-10' }, [
      { startDate: '2025-11-13', endDate: '2025-12-10' },
      { startDate: '2025-12-11', endDate: '2026-12-10' },
    ])).toBe(true)

    const split = resolveFleetBingFetchWindows(
      { start: '2026-11-13', end: '2026-12-10' },
      { start: '2025-11-13', end: '2025-12-10' },
      { startDate: '2025-12-11', endDate: '2026-12-10' },
    )
    expect(split).toHaveLength(2)

    const inFlight = new Map<string, FleetBingTrafficPayload>([
      ['site_a', makeTrafficPayload([], { start: '2025-01-01', end: '2026-12-10' })],
      ['site_b', { status: 'loading', sync: null, rows: [], error: null }],
    ])
    expect(resolveFleetBingAnchorDate(sites, collectingIds, inFlight)).toBeNull()

    const settled = new Map<string, FleetBingTrafficPayload>([
      ['site_a', makeTrafficPayload([], { start: '2025-01-01', end: '2026-12-10' })],
      ['site_b', makeTrafficPayload([], { start: '2025-01-01', end: '2026-12-09' })],
    ])
    expect(resolveFleetBingAnchorDate(sites, collectingIds, settled)).toBe('2026-12-09')

    // Anchoring preserves rolling windows AND calendar preset boundaries (`last-month`, `this-month`).
    const apr14 = new Date('2026-04-14T12:00:00Z')
    const rolling = resolveFleetBingDateRange('28d', '2026-04-12', apr14)
    expect(rolling.start).toBe('2026-03-16')
    expect(rolling.end).toBe('2026-04-12')
    const lastMonth = resolveFleetBingDateRange('last-month', '2026-04-12', apr14)
    expect(lastMonth.start).toBe('2026-03-01')
    expect(lastMonth.end).toBe('2026-03-31')
    const thisMonth = resolveFleetBingDateRange('this-month', '2026-04-12', apr14)
    expect(thisMonth.start).toBe('2026-04-01')
    expect(thisMonth.end).toBe('2026-04-12')
  })

  it('aggregates traffic honestly across ready, awaiting, and unlinked Sites', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const b = makeSite('site_b', 'beta.example.com')
    const c = makeSite('site_c', 'gamma.example.com')
    const bingStates = new Map<string, BingSiteStateV1>([
      ['site_a', makeCollectingState()],
      ['site_b', makeCollectingState()],
      ['site_c', { _tag: 'verification-required', remoteSiteUrl: 'https://gamma.example.com/', verification: { _tag: 'cname', name: 'k', value: 'verify.bing.com' } }],
    ])
    const payloads = new Map<string, FleetBingTrafficPayload>([
      ['site_a', makeTrafficPayload([
        { date: '2026-12-01', clicks: 100, impressions: 1000 },
        { date: '2026-12-02', clicks: 150, impressions: 1500 },
      ])],
      ['site_b', { status: 'ready', sync: { _tag: 'missing' }, rows: [], error: null }],
    ])

    const rollup = aggregateFleetBingRollup([a, b, c], new Set(['site_a', 'site_b']), payloads, {
      window: { start: '2026-12-01', end: '2026-12-02' },
      compareWindow: null,
    })
    expect(rollup.current?.clicks).toBe(250)
    expect(rollup.awaitingCount).toBe(1)
    expect(rollup.unlinkedCount).toBe(1)

    const daily = aggregateFleetBingDailySeries([a, b, c], new Set(['site_a', 'site_b']), payloads, {
      start: '2026-12-01',
      end: '2026-12-02',
    })
    expect(daily).toHaveLength(2)
    expect(sliceBingTrafficWindow(payloads.get('site_a')!.rows, '2026-12-01', '2026-12-02').totals.clicks).toBe(250)

    const rows = sortFleetBingSiteRows(
      buildFleetBingSiteRows([c, b, a], bingStates, payloads, {
        window: { start: '2026-12-01', end: '2026-12-02' },
        compareWindow: null,
        fleetTotals: rollup.current,
        nowDate: '2026-12-10',
      }),
      'clicks',
      'desc',
    )
    expect(rows.map(r => r.status)).toEqual(['ready', 'awaiting', 'unlinked'])
    expect(rows[2]!.setup?.to).toBe('/pro/dashboard/sites/site_c/webmaster-tools/crawl')
    expect(resolveFleetBingSetupAction(c, { _tag: 'linkable', reason: 'not-linked' })?.verb).toBe('Link Site')
    expect(resolveFleetBingSetupAction(c, { _tag: 'linkable', reason: 'not-linked' })?.to).toBe('/pro/dashboard/integrations#bing')
    expect(resolveFleetBingSetupAction(c, { _tag: 'reauthorization-required', remoteSiteUrl: 'https://gamma.example.com/' })?.verb).toBe('Reconnect Bing')
    expect(buildFleetBingScopeTooltip({ readyCount: 1, collectingCount: 2, totalCount: 3 })).toContain('1 of 2 linked Sites (3 total)')

    // Failed comparison window fetch preserves current traffic and marks comparison unavailable.
    const partialComparePayloads = new Map<string, FleetBingTrafficPayload>([
      ['site_a', {
        ...makeTrafficPayload([
          { date: '2026-12-01', clicks: 100, impressions: 1000 },
          { date: '2026-12-02', clicks: 150, impressions: 1500 },
        ], { start: '2025-11-01', end: '2026-12-10' }),
        fetchedWindows: [{ startDate: '2026-12-01', endDate: '2026-12-02' }],
        comparisonFailed: true,
      }],
    ])
    const compareRollup = aggregateFleetBingRollup([a], new Set(['site_a']), partialComparePayloads, {
      window: { start: '2026-12-01', end: '2026-12-02' },
      compareWindow: { start: '2025-12-01', end: '2025-12-02' },
      fetchedWindow: [
        { startDate: '2026-12-01', endDate: '2026-12-02' },
        { startDate: '2025-12-01', endDate: '2025-12-02' },
      ],
    })
    expect(compareRollup.current?.clicks).toBe(250)
    expect(compareRollup.previous).toBeNull()
    expect(compareRollup.canCompare).toBe(false)
    expect(compareRollup.comparisonFailedCount).toBe(1)
  })

  it('merges Bing queries and pages with Request Indexing Site links', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const queryPayloads = new Map<string, FleetBingDimensionPayload>([
      ['site_a', {
        status: 'ready',
        sync: { _tag: 'ready', observedAt: '2026-12-10T00:00:00Z', providerStartDate: '2026-11-01', providerEndDate: '2026-12-10' },
        rows: [{ keyword: 'nuxt seo', clicks: 40, impressions: 500, averageImpressionPosition: 2.5 }],
        error: null,
      }],
    ])
    const pagePayloads = new Map<string, FleetBingDimensionPayload>([
      ['site_a', {
        status: 'ready',
        sync: { _tag: 'ready', observedAt: '2026-12-10T00:00:00Z', providerStartDate: '2026-11-01', providerEndDate: '2026-12-10' },
        rows: [{ page: 'https://alpha.example.com/docs/intro', clicks: 30, impressions: 400, averageImpressionPosition: 2.0 }],
        error: null,
      }],
    ])
    expect(mergeFleetBingQueryRows([a], queryPayloads)[0]!.sitePath).toBe('/pro/dashboard/sites/site_a/webmaster-tools')
    expect(mergeFleetBingPageRows([a], pagePayloads)[0]!.displayPath).toBe('/docs/intro')
    expect(resolveFleetBingAnchorDate([a], new Set(['site_a']), queryPayloads)).toBe('2026-12-10')
  })

  it('aggregates Bing indexing on common dates and keeps Site shares within 0-100%', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const b = makeSite('site_b', 'beta.example.com')
    const bingStates = new Map<string, BingSiteStateV1>([
      ['site_a', makeCollectingState('submitted')],
      ['site_b', makeCollectingState('missing')],
    ])
    const payloads = new Map<string, FleetBingCrawlPayload>([
      ['site_a', makeCrawlPayload([
        makeCrawlRow('2026-12-01', { inIndex: 100, crawledPages: 50, crawlErrors: 1 }),
        makeCrawlRow('2026-12-08', { inIndex: 140, crawledPages: 60, crawlErrors: 2 }),
      ])],
      ['site_b', makeCrawlPayload([
        makeCrawlRow('2026-12-01', { inIndex: 60, crawledPages: 20, crawlErrors: 4 }),
        makeCrawlRow('2026-12-08', { inIndex: 60, crawledPages: 30, crawlErrors: 5 }),
      ])],
    ])

    const rollup = aggregateFleetBingIndexingRollup([a, b], bingStates, payloads)
    expect(rollup.latestDate).toBe('2026-12-08')
    expect(rollup.totals?.inIndex).toBe(200)
    expect(rollup.totals?.inIndexChange7d).toBe(40)
    expect(rollup.totals?.crawlWindowDays).toBe(1)

    const rows = sortFleetBingIndexingSiteRows(
      buildFleetBingIndexingSiteRows([b, a], bingStates, payloads, {
        fleetInIndex: rollup.totals?.inIndex ?? null,
        nowDate: '2026-12-10',
      }),
      'inIndex',
      'desc',
    )
    expect(rows.map(r => r.site.id)).toEqual(['site_a', 'site_b'])
    expect(rows[0]!.inIndexSharePct).toBe(70)
    expect(rows[0]!.crawlWindowDays).toBe(1)
    expect(rows[1]!.inIndexSharePct).toBe(30)
  })

  it('tracks Sites awaiting their first Bing snapshot on Queries and Pages', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const b = makeSite('site_b', 'beta.example.com')
    const payloads = new Map<string, FleetBingDimensionPayload>([
      ['site_a', {
        status: 'ready',
        error: null,
        rows: [{ keyword: 'nuxt seo', clicks: 12, impressions: 120, averageImpressionPosition: 2.1 }],
        sync: { _tag: 'ready', observedAt: '2026-12-10T00:00:00Z', providerStartDate: '2026-11-01', providerEndDate: '2026-12-09' },
      }],
      ['site_b', {
        status: 'ready',
        error: null,
        rows: [],
        sync: { _tag: 'missing' },
      }],
    ])

    const mixed = summarizeFleetBingDimensionStatus([a, b], [a, b], payloads)
    expect(mixed.readySites).toBe(1)
    expect(mixed.awaitingSites).toBe(1)
    expect(mixed.partial).toBe(true)
    expect(mixed.allFailed).toBe(false)

    const allAwaiting = summarizeFleetBingDimensionStatus([b], [b], payloads)
    expect(allAwaiting.readySites).toBe(0)
    expect(allAwaiting.awaitingSites).toBe(1)
    expect(allAwaiting.allFailed).toBe(false)
  })

  it('resolves calendar presets against the current date while anchoring rolling presets to Bing', () => {
    const dec1 = new Date('2026-12-01T12:00:00Z')
    // Bing lags at Nov 29 on Dec 1: last-month must stay November, not shift to October.
    const lastMonth = resolveFleetBingDateRange('last-month', '2026-11-29', dec1)
    expect(lastMonth.start).toBe('2026-11-01')
    expect(lastMonth.end).toBe('2026-11-30')

    const thisMonth = resolveFleetBingDateRange('this-month', '2026-11-29', dec1)
    expect(thisMonth.start).toBe('2026-12-01')

    const rolling = resolveFleetBingDateRange('28d', '2026-11-29', dec1)
    expect(rolling.end).toBe('2026-11-29')
    expect(rolling.days).toBe(28)
  })

  it('omits totals instead of reporting zero when Bing coverage does not overlap the selected window', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const bingStates = new Map<string, BingSiteStateV1>([
      ['site_a', makeCollectingState()],
    ])
    const payloads = new Map<string, FleetBingTrafficPayload>([
      ['site_a', {
        status: 'ready',
        sync: {
          _tag: 'ready',
          observedAt: '2026-12-01T00:00:00Z',
          providerStartDate: '2026-11-01',
          providerEndDate: '2026-11-29',
        },
        rows: [{ date: '2026-11-29', clicks: 50, impressions: 500 }],
        fetchedWindows: [{ startDate: '2026-11-01', endDate: '2026-12-01' }],
        error: null,
      }],
    ])

    const rollup = aggregateFleetBingRollup([a], new Set(['site_a']), payloads, {
      window: { start: '2026-12-01', end: '2026-12-05' },
      compareWindow: null,
    })
    expect(rollup.current).toBeNull()
    expect(rollup.partialCoverage).toBe(true)

    const rows = buildFleetBingSiteRows([a], bingStates, payloads, {
      window: { start: '2026-12-01', end: '2026-12-05' },
      compareWindow: null,
      fleetTotals: rollup.current,
    })
    expect(rows[0]!.status).toBe('ready')
    expect(rows[0]!.current).toBeNull()
    expect(rows[0]!.clicksSharePct).toBeNull()
  })

  it('treats completed empty Bing syncs as ready and rejects disjoint provider/fetch coverage', () => {
    const a = makeSite('site_a', 'alpha.example.com')
    const b = makeSite('site_b', 'beta.example.com')
    const bingStates = new Map<string, BingSiteStateV1>([
      ['site_a', makeCollectingState()],
      ['site_b', makeCollectingState()],
    ])
    const emptySync = {
      _tag: 'ready' as const,
      observedAt: '2026-12-10T00:00:00Z',
      providerStartDate: null,
      providerEndDate: null,
    }
    const neverSynced = {
      _tag: 'unavailable' as const,
      observedAt: null,
      lastAttemptAt: '2026-12-10T00:00:00Z',
      reason: 'rate-limited',
      providerStartDate: null,
      providerEndDate: null,
    }

    const dimPayloads = new Map<string, FleetBingDimensionPayload>([
      ['site_a', { status: 'ready', sync: emptySync, rows: [], error: null }],
      ['site_b', { status: 'ready', sync: neverSynced, rows: [], error: null }],
    ])
    const dimStatus = summarizeFleetBingDimensionStatus([a, b], [a, b], dimPayloads)
    expect(dimStatus.readySites).toBe(1)
    expect(dimStatus.awaitingSites).toBe(1)

    const disjointSync = {
      _tag: 'ready' as const,
      observedAt: '2026-12-01T00:00:00Z',
      providerStartDate: '2026-11-01',
      providerEndDate: '2026-11-10',
    }
    expect(bingWindowHasSharedCoverage(
      disjointSync,
      [{ startDate: '2026-11-20', endDate: '2026-11-30' }],
      { start: '2026-11-01', end: '2026-11-30' },
    )).toBe(false)

    const trafficPayloads = new Map<string, FleetBingTrafficPayload>([
      ['site_a', {
        status: 'ready',
        sync: disjointSync,
        rows: [],
        fetchedWindows: [{ startDate: '2026-11-20', endDate: '2026-11-30' }],
        error: null,
      }],
    ])
    const rollup = aggregateFleetBingRollup([a], new Set(['site_a']), trafficPayloads, {
      window: { start: '2026-11-01', end: '2026-11-30' },
      compareWindow: null,
    })
    expect(rollup.readyCount).toBe(1)
    expect(rollup.current).toBeNull()
    const rows = buildFleetBingSiteRows([a], bingStates, trafficPayloads, {
      window: { start: '2026-11-01', end: '2026-11-30' },
      compareWindow: null,
      fleetTotals: rollup.current,
    })
    expect(rows[0]!.status).toBe('ready')
    expect(rows[0]!.current).toBeNull()
  })
})
