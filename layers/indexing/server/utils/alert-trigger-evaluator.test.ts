import { describe, expect, it } from 'vitest'
import { NEW_INDEXING_ISSUE_THRESHOLD } from '../../shared/alert-triggers'
import { evaluateIndexingAlertTrigger } from './alert-trigger-evaluator'

describe('evaluateIndexingAlertTrigger', () => {
  describe('indexed-pages-drop', () => {
    it('fires on a relative indexed coverage drop meeting threshold with sufficient baseline', () => {
      const result = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'relative_drop', dropPercent: 0.2, minPreviousIndexed: 10 } },
        { sourceKey: 'site-1', indexedPages: { current: 70, previous: 100 } },
      )
      expect(result.shouldFire).toBe(true)
      expect(result.reason).toContain('30%')
      expect(result.reason).toContain('100')
      expect(result.reason).toContain('70')
      expect(result.eventKey).toBeTruthy()
      expect(result.clearsIncident).toBe(false)
    })

    it('stays quiet when relative drop is below threshold or baseline is below minPreviousIndexed', () => {
      const smallDrop = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'relative_drop', dropPercent: 0.2, minPreviousIndexed: 10 } },
        { sourceKey: 'site-1', indexedPages: { current: 85, previous: 100 } },
      )
      expect(smallDrop.shouldFire).toBe(false)

      const tinySite = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'relative_drop', dropPercent: 0.2, minPreviousIndexed: 10 } },
        { sourceKey: 'site-1', indexedPages: { current: 4, previous: 8 } },
      )
      expect(tinySite.shouldFire).toBe(false)
      expect(tinySite.clearsIncident).toBe(true)
    })

    it('clears an open incident only after hysteresis recovery', () => {
      const stillDegraded = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'relative_drop', dropPercent: 0.2, minPreviousIndexed: 10 } },
        { sourceKey: 'site-1', indexedPages: { current: 86, previous: 100 } },
      )
      expect(stillDegraded.shouldFire).toBe(false)
      expect(stillDegraded.clearsIncident).toBe(false)

      const recovered = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'relative_drop', dropPercent: 0.2, minPreviousIndexed: 10 } },
        { sourceKey: 'site-1', indexedPages: { current: 95, previous: 100 } },
      )
      expect(recovered.shouldFire).toBe(false)
      expect(recovered.clearsIncident).toBe(true)
    })

    it('supports absolute floor comparator', () => {
      const below = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'below', threshold: 100 } },
        { sourceKey: 'site-1', indexedPages: { current: 80, previous: 120 } },
      )
      expect(below.shouldFire).toBe(true)
      expect(below.reason).toContain('80')
      expect(below.reason).toContain('100')

      const above = evaluateIndexingAlertTrigger(
        { presetId: 'indexed-pages-drop', params: { comparator: 'below', threshold: 100 } },
        { sourceKey: 'site-1', indexedPages: { current: 105, previous: 120 } },
      )
      expect(above.shouldFire).toBe(false)
      expect(above.clearsIncident).toBe(true)
    })
  })

  describe('new-indexing-issues', () => {
    it('enforces the >= 5 newly excluded pages noise floor by default', () => {
      expect(NEW_INDEXING_ISSUE_THRESHOLD).toBe(5)

      const belowFloor = evaluateIndexingAlertTrigger(
        { presetId: 'new-indexing-issues', params: {} },
        {
          sourceKey: 'site-1',
          indexingIssues: [
            { type: 'crawled_not_indexed', label: 'Crawled - currently not indexed', count: 50, newCount: 4, severity: 'error' },
          ],
        },
      )
      expect(belowFloor.shouldFire).toBe(false)

      const atFloor = evaluateIndexingAlertTrigger(
        { presetId: 'new-indexing-issues', params: {} },
        {
          sourceKey: 'site-1',
          indexingIssues: [
            { type: 'crawled_not_indexed', label: 'Crawled - currently not indexed', count: 55, newCount: 5, severity: 'error' },
          ],
        },
      )
      expect(atFloor.shouldFire).toBe(true)
      expect(atFloor.newExclusionCount).toBe(5)
      expect(atFloor.headlineIssueType).toBe('crawled_not_indexed')
      expect(atFloor.reason).toContain('5 new pages')
    })

    it('never double-counts umbrella notIndexed alongside specific exclusion reasons', () => {
      const result = evaluateIndexingAlertTrigger(
        { presetId: 'new-indexing-issues', params: { threshold: 5 } },
        {
          sourceKey: 'site-1',
          notIndexed: { label: 'Not indexed', count: 40, newCount: 3, severity: 'error' },
          indexingIssues: [
            { type: 'soft_404', label: 'Soft 404', count: 12, newCount: 3, severity: 'error' },
          ],
        },
      )
      expect(result.shouldFire).toBe(false)
    })

    it('headlines the largest gaining error bucket and notes multiple reasons', () => {
      const result = evaluateIndexingAlertTrigger(
        { presetId: 'new-indexing-issues', params: { threshold: 5 } },
        {
          sourceKey: 'site-1',
          indexingIssues: [
            { type: 'soft_404', label: 'Soft 404', count: 10, newCount: 5, severity: 'error' },
            { type: 'server_error', label: 'Server error (5xx)', count: 25, newCount: 14, severity: 'error' },
          ],
        },
      )
      expect(result.shouldFire).toBe(true)
      expect(result.headlineIssueType).toBe('server_error')
      expect(result.reason).toContain('Server error (5xx)')
      expect(result.finding).toContain('2 exclusion reasons')
    })
  })

  describe('sitemap-drop', () => {
    it('fires on a persisted sitemap URL collapse and stays quiet on a single transient blip', () => {
      const blip = evaluateIndexingAlertTrigger(
        { presetId: 'sitemap-drop', params: {} },
        {
          sourceKey: 'site-1',
          sitemapHistory: [
            { date: '2026-12-20', urlCount: 200 },
            { date: '2026-12-21', urlCount: 200 },
            { date: '2026-12-22', urlCount: 10 },
          ],
        },
      )
      expect(blip.shouldFire).toBe(false)

      const persisted = evaluateIndexingAlertTrigger(
        { presetId: 'sitemap-drop', params: {} },
        {
          sourceKey: 'site-1',
          sitemapHistory: [
            { date: '2026-12-20', urlCount: 200 },
            { date: '2026-12-21', urlCount: 200 },
            { date: '2026-12-22', urlCount: 10 },
            { date: '2026-12-23', urlCount: 10 },
          ],
        },
      )
      expect(persisted.shouldFire).toBe(true)
      expect(persisted.reason).toContain('200')
      expect(persisted.reason).toContain('10')
      expect(persisted.eventKey).toContain('sitemap-drop')
    })

    it('clears incident when sitemap history recovers', () => {
      const recovered = evaluateIndexingAlertTrigger(
        { presetId: 'sitemap-drop', params: {} },
        {
          sourceKey: 'site-1',
          sitemapHistory: [
            { date: '2026-12-20', urlCount: 200 },
            { date: '2026-12-21', urlCount: 198 },
            { date: '2026-12-22', urlCount: 202 },
          ],
        },
      )
      expect(recovered.shouldFire).toBe(false)
      expect(recovered.clearsIncident).toBe(true)
    })
  })

  describe('monthly-recap', () => {
    it('returns ready for cadence evaluation', () => {
      const result = evaluateIndexingAlertTrigger(
        { presetId: 'monthly-recap', params: {} },
        { sourceKey: 'site-1' },
      )
      expect(result.shouldFire).toBe(true)
      expect(result.reason).toContain('monthly indexing summary')
    })
  })
})
