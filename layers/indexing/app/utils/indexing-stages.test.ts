import { describe, expect, it } from 'vitest'
import { describeUnavailableInspectionStages, resolveInspectionStages } from './indexing-stages'

describe('resolveInspectionStages', () => {
  it('uses site-wide diagnostics stages when present, even when >500 URLs exist and urlsResponse is partial', () => {
    const stages = resolveInspectionStages({
      diagnostics: {
        stages: { inspected: 1997, crawled: 1850, indexable: 1700, indexed: 1200 },
      },
      urlsResponse: {
        urls: [{ verdict: 'PASS' }],
        pagination: { total: 1997, hasMore: true },
      },
      inspectedCount: 1997,
    })

    expect(stages).toEqual({
      _tag: 'available',
      inspected: 1997,
      crawled: 1850,
      indexable: 1700,
      indexed: 1200,
    })
  })

  it('falls back to counting loaded rows when diagnostics stages are absent and all rows fit in one page', () => {
    const stages = resolveInspectionStages({
      diagnostics: {},
      urlsResponse: {
        urls: [
          { verdict: 'PASS', pageFetchState: 'SUCCESSFUL', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED', lastCrawlTime: '2026-12-01T00:00:00Z' },
          { verdict: 'NEUTRAL', pageFetchState: 'SUCCESSFUL', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED', lastCrawlTime: '2026-12-01T00:00:00Z' },
          { verdict: 'NEUTRAL', pageFetchState: 'SOFT_404', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED', lastCrawlTime: '2026-12-01T00:00:00Z' },
          { verdict: 'NEUTRAL', pageFetchState: 'PAGE_FETCH_STATE_UNSPECIFIED', indexingState: null, robotsTxtState: null, lastCrawlTime: null },
        ],
        pagination: { total: 4, hasMore: false },
      },
      inspectedCount: 4,
    })

    expect(stages).toEqual({
      _tag: 'available',
      inspected: 4,
      crawled: 3,
      indexable: 2,
      indexed: 1,
    })
  })

  it('returns unavailable partial_rows when diagnostics stages are missing and rows are truncated', () => {
    const stages = resolveInspectionStages({
      diagnostics: {},
      urlsResponse: {
        urls: Array.from({ length: 500 }, () => ({ verdict: 'PASS' })),
        pagination: { total: 1997, hasMore: true },
      },
      inspectedCount: 1997,
    })

    expect(stages).toEqual({ _tag: 'unavailable', reason: 'partial_rows' })
  })
})

describe('describeUnavailableInspectionStages', () => {
  it('returns plain-English copy without developer row-loading jargon', () => {
    const partial = describeUnavailableInspectionStages({
      reason: 'partial_rows',
      urlsStatus: 'success',
      urlsError: null,
    })
    expect(partial).toBe('Stage breakdown is waiting for a site-wide summary.')
    expect(partial).not.toMatch(/rows|loaded/i)

    expect(describeUnavailableInspectionStages({
      reason: 'scope_mismatch',
      urlsStatus: 'success',
      urlsError: null,
    })).toBe('Stage breakdown is updating to match the latest summary.')

    expect(describeUnavailableInspectionStages({
      reason: 'partial_rows',
      urlsStatus: 'pending',
      urlsError: null,
    })).toBe('Building the stage breakdown from URL Inspection results.')

    expect(describeUnavailableInspectionStages({
      reason: 'partial_rows',
      urlsStatus: 'error',
      urlsError: new Error('network'),
    })).toBe('The stage breakdown could not load. Refresh the page to try again.')
  })
})
