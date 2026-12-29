import { describe, expect, it } from 'vitest'
import { classifyDormantPages } from './dormant-pages'
import { clusterRejectedUrls, normalizeUrlForTrafficJoin } from './indexing-rejection-clusters'

const WINDOW = { startDate: '2026-09-30', endDate: '2026-12-28', days: 90 }

describe('clusterRejectedUrls with Search Console traffic join', () => {
  const rejectedRows = [
    { url: 'https://example.com/tag/vue', issueType: 'crawled_not_indexed' },
    { url: 'https://example.com/tag/nuxt/', issueType: 'discovered_not_indexed' },
    { url: 'https://example.com/tag/seo', issueType: 'crawled_not_indexed' },
    { url: 'https://example.com/blog/guide-a', issueType: 'crawled_not_indexed' },
    { url: 'https://example.com/blog/guide-b', issueType: 'crawled_not_indexed' },
  ]

  it('normalizes trailing slashes and host casing for traffic joins', () => {
    expect(normalizeUrlForTrafficJoin('https://EXAMPLE.com/blog/post/')).toBe('example.com/blog/post')
    expect(normalizeUrlForTrafficJoin('https://example.com/')).toBe('example.com/')
    expect(normalizeUrlForTrafficJoin('https://example.com/search?q=nuxt')).toBe('example.com/search?q=nuxt')
    expect(normalizeUrlForTrafficJoin('not-a-url')).toBeNull()
  })

  it('joins complete traffic, flags zero-traffic clusters as prunable, and sorts traffic-bearing clusters first', () => {
    const report = clusterRejectedUrls(rejectedRows, {
      traffic: {
        _tag: 'complete',
        windowDays: 90,
        totalPages: 2,
        rows: [
          { page: 'https://example.com/blog/guide-a/', clicks: 12, impressions: 340 },
          { page: 'https://example.com/blog/guide-b', clicks: 3, impressions: 80 },
        ],
      },
    })

    expect(report.trafficState).toBe('complete')
    expect(report.trafficWindowDays).toBe(90)
    expect(report.clusters.map(c => c.pathPattern)).toEqual(['/blog/*', '/tag/*'])

    const [blog, tag] = report.clusters
    expect(blog).toMatchObject({
      pathPattern: '/blog/*',
      count: 2,
      clicks: 15,
      impressions: 420,
      prunable: false,
    })
    expect(tag).toMatchObject({
      pathPattern: '/tag/*',
      count: 3,
      clicks: 0,
      impressions: 0,
      prunable: true,
      issueBreakdown: { crawledNotIndexed: 2, discoveredNotIndexed: 1, soft404: 0 },
    })
  })

  it('never sets prunable when Search Console traffic is partial or unavailable', () => {
    const partial = clusterRejectedUrls(rejectedRows, {
      traffic: {
        _tag: 'partial',
        windowDays: 90,
        totalPages: 5000,
        rows: [{ page: 'https://example.com/blog/guide-a', clicks: 5, impressions: 100 }],
      },
    })
    expect(partial.trafficState).toBe('partial')
    expect(partial.clusters.every(cluster => cluster.prunable === false)).toBe(true)
    expect(partial.clusters.find(c => c.pathPattern === '/blog/*')).toMatchObject({ clicks: 5, impressions: 100 })
    expect(partial.clusters.find(c => c.pathPattern === '/tag/*')).toMatchObject({ clicks: 0, impressions: 0, prunable: false })

    const unavailable = clusterRejectedUrls(rejectedRows)
    expect(unavailable.trafficState).toBe('unavailable')
    expect(unavailable.clusters.map(c => c.pathPattern)).toEqual(['/tag/*', '/blog/*'])
    expect(unavailable.clusters.every(cluster => cluster.clicks === null && cluster.impressions === null && cluster.prunable === false)).toBe(true)
  })
})

describe('classifyDormantPages', () => {
  const indexedUrls = [
    { url: 'https://example.com/', verdict: 'PASS', lastCrawlTime: '2026-12-20T00:00:00.000Z' },
    { url: 'https://example.com/blog/active', verdict: 'PASS', lastCrawlTime: '2026-12-21T00:00:00.000Z' },
    { url: 'https://example.com/archive/old-1', verdict: 'PASS', lastCrawlTime: '2026-08-01T00:00:00.000Z' },
    { url: 'https://example.com/archive/old-2', verdict: 'PASS', lastCrawlTime: '2026-10-15T00:00:00.000Z' },
    { url: 'https://example.com/docs/orphan', verdict: 'PASS', lastCrawlTime: null },
    { url: 'https://example.com/excluded', verdict: 'NEUTRAL', lastCrawlTime: '2026-12-01T00:00:00.000Z' },
  ]

  it('flags indexed PASS pages with zero clicks and zero impressions while exempting homepage and non-PASS rows', () => {
    const report = classifyDormantPages({
      indexedUrls,
      indexedTotal: 12,
      window: WINDOW,
      traffic: {
        _tag: 'complete',
        windowDays: 90,
        totalPages: 1,
        rows: [
          { page: 'https://example.com/blog/active/', clicks: 0, impressions: 14 },
        ],
      },
    })

    expect(report._tag).toBe('ready')
    if (report._tag === 'ready') {
      expect(report.totalDormant).toBe(3)
      expect(report.activeCount).toBe(1)
      expect(report.totalJudged).toBe(4)
      expect(report.homepageExcludedCount).toBe(1)
      expect(report.sampleTruncated).toBe(true)
      expect(report.indexedTotal).toBe(12)
      // Oldest crawl first, null crawl time last.
      expect(report.rows.map(row => row.pathname)).toEqual([
        '/archive/old-1',
        '/archive/old-2',
        '/docs/orphan',
      ])
      expect(report.families).toEqual([
        { pathPattern: '/archive/*', dormantCount: 2, indexedCount: 2 },
      ])
    }
  })

  it('refuses to classify dormant pages when traffic read was truncated', () => {
    const report = classifyDormantPages({
      indexedUrls,
      window: WINDOW,
      traffic: {
        _tag: 'partial',
        windowDays: 90,
        totalPages: 4000,
        rows: [{ page: 'https://example.com/blog/active', clicks: 20, impressions: 500 }],
      },
    })

    expect(report).toEqual({
      _tag: 'refused',
      reason: 'partial_traffic',
      loadedPages: 1,
      totalPages: 4000,
    })
  })

  it('returns unavailable instead of row-cap refusal when partial traffic is due to incomplete history coverage', () => {
    expect(classifyDormantPages({
      indexedUrls,
      window: WINDOW,
      traffic: {
        _tag: 'partial',
        reason: 'coverage_incomplete',
        windowDays: 90,
        totalPages: 1,
        rows: [{ page: 'https://example.com/blog/active', clicks: 20, impressions: 500 }],
      },
    })).toEqual({ _tag: 'unavailable', reason: 'traffic_unavailable' })
  })

  it('returns unavailable when traffic is unavailable or no PASS URLs exist', () => {
    expect(classifyDormantPages({
      indexedUrls,
      window: WINDOW,
      traffic: { _tag: 'unavailable' },
    })).toEqual({ _tag: 'unavailable', reason: 'traffic_unavailable' })

    expect(classifyDormantPages({
      indexedUrls: [{ url: 'https://example.com/not-indexed', verdict: 'NEUTRAL' }],
      window: WINDOW,
      traffic: { _tag: 'complete', windowDays: 90, totalPages: 0, rows: [] },
    })).toEqual({ _tag: 'unavailable', reason: 'no_indexed_urls' })
  })

  it('reports zero judged pages when only the homepage is indexed', () => {
    const report = classifyDormantPages({
      indexedUrls: [{ url: 'https://example.com/', verdict: 'PASS', lastCrawlTime: '2026-12-20T00:00:00.000Z' }],
      window: WINDOW,
      traffic: { _tag: 'complete', windowDays: 90, totalPages: 0, rows: [] },
    })
    expect(report).toMatchObject({
      _tag: 'ready',
      totalDormant: 0,
      totalJudged: 0,
      homepageExcludedCount: 1,
      rows: [],
    })
  })
})
