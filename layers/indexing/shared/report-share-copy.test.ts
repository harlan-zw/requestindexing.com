import type { IndexingDigestPayload } from './digest-types'
import { describe, expect, it } from 'vitest'
import { reportShareCopy } from './report-share-copy'

function makePayload(overrides: Partial<IndexingDigestPayload> = {}): IndexingDigestPayload {
  return {
    version: 1,
    period: '2026-11',
    periodLabel: 'November 2026',
    windowDays: 30,
    generatedAt: '2026-12-04T17:00:00.000Z',
    scopeLabel: 'example.com',
    totals: {
      measured: true,
      sitesCount: 1,
      measuredSitesCount: 1,
      totalInspected: 200,
      totalIndexed: 160,
      indexedPercent: 80,
      indexedDelta: 12,
      newlyIndexedCount: 18,
      deindexedCount: 6,
      submissionsGoogleAccepted: 4,
      submissionsIndexNowAccepted: 25,
      sitemapUrls: 210,
      sitemapErrors: 0,
    },
    sites: [
      {
        siteId: 'site-1',
        sitePublicId: 's_abc12345',
        domain: 'example.com',
        measured: true,
        inspectedCount: 200,
        indexedCount: 160,
        indexedPercent: 80,
        indexedDelta: 12,
        newlyIndexed: [],
        newlyIndexedTotal: 18,
        deindexed: [],
        deindexedTotal: 6,
        topIssues: [],
        submissions: { googleAccepted: 4, googleTotal: 4, indexNowAccepted: 25, indexNowTotal: 25, automaticSending: true },
        sitemaps: { count: 1, totalUrls: 210, errors: 0, warnings: 0, collapsed: false },
      },
    ],
    ...overrides,
  }
}

describe('reportShareCopy', () => {
  it('summarizes observed indexed coverage and transitions for a measured Site', () => {
    const copy = reportShareCopy(makePayload())
    expect(copy.indexedPercent).toBe(80)
    expect(copy.ogDescription).toBe('Indexing summary for example.com: 160 of 200 inspected URLs indexed (80%) (+18 newly indexed, 6 de-indexed).')
    expect(copy.shareText).toContain('November 2026')
    expect(copy.shareText).toContain('example.com')
    expect(copy.shareText).not.toMatch(/clicks/i)
  })

  it('omits coverage percentages when the digest is unmeasured', () => {
    const payload = makePayload({
      totals: {
        measured: false,
        sitesCount: 1,
        measuredSitesCount: 0,
        totalInspected: 0,
        totalIndexed: 0,
        indexedPercent: null,
        indexedDelta: null,
        newlyIndexedCount: 0,
        deindexedCount: 0,
        submissionsGoogleAccepted: 0,
        submissionsIndexNowAccepted: 0,
        sitemapUrls: 0,
        sitemapErrors: 0,
      },
      sites: [
        {
          siteId: 'site-1',
          sitePublicId: 's_abc12345',
          domain: 'example.com',
          measured: false,
          inspectedCount: 0,
          indexedCount: 0,
          indexedPercent: null,
          indexedDelta: null,
          newlyIndexed: [],
          newlyIndexedTotal: 0,
          deindexed: [],
          deindexedTotal: 0,
          topIssues: [],
          submissions: { googleAccepted: 0, googleTotal: 0, indexNowAccepted: 0, indexNowTotal: 0, automaticSending: null },
          sitemaps: { count: 0, totalUrls: 0, errors: 0, warnings: 0, collapsed: false },
        },
      ],
    })
    const copy = reportShareCopy(payload)
    expect(copy.indexedPercent).toBeNull()
    expect(copy.ogDescription).toBe('Indexing summary for example.com (November 2026).')
  })
})
