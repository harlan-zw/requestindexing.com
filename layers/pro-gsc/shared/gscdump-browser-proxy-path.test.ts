import { describe, expect, it } from 'vitest'
import { fromBrowserGscdumpRoute, toBrowserGscdumpUrl } from './gscdump-browser-proxy-path'

const TRIGGER_SEGMENTS = ['/_gscdump/', '/partner/', '/analytics/', '/diagnostics', '/realtime/']

describe('gscdump browser proxy path mapping', () => {
  it.each([
    [
      '/api/_gscdump/partner/v1/sites/s_1/indexing/diagnostics',
      '/api/pro/gsc/site/v1/sites/s_1/indexing/overview',
      'partner',
      'sites/s_1/indexing/diagnostics',
    ],
    [
      '/api/_gscdump/partner/v1/sites/s_1/indexing?days=28',
      '/api/pro/gsc/site/v1/sites/s_1/indexing?days=28',
      'partner',
      'sites/s_1/indexing',
    ],
    [
      '/api/_gscdump/partner/v1/sites/s_1/sitemaps',
      '/api/pro/gsc/site/v1/sites/s_1/sitemaps',
      'partner',
      'sites/s_1/sitemaps',
    ],
    [
      '/api/_gscdump/partner/v1/sites/s_1/analytics/coverage',
      '/api/pro/gsc/site/v1/sites/s_1/search/coverage',
      'partner',
      'sites/s_1/analytics/coverage',
    ],
    [
      '/api/_gscdump/analytics/v1/sites/s_1/reports',
      '/api/pro/gsc/search/v1/sites/s_1/reports',
      'analytics',
      'sites/s_1/reports',
    ],
    [
      '/api/_gscdump/analytics/v1/sites/s_1/rows',
      '/api/pro/gsc/search/v1/sites/s_1/rows',
      'analytics',
      'sites/s_1/rows',
    ],
    [
      '/api/_gscdump/realtime/v1/tickets',
      '/api/pro/gsc/live/v1/tickets',
      'realtime',
      'tickets',
    ],
  ])('rewrites %s to neutral %s and resolves back', (legacyUrl, expectedBrowserUrl, surface, path) => {
    const browserUrl = toBrowserGscdumpUrl(legacyUrl)
    expect(browserUrl).toBe(expectedBrowserUrl)
    for (const segment of TRIGGER_SEGMENTS)
      expect(browserUrl).not.toContain(segment)

    const withoutQuery = browserUrl.split('?', 1)[0]!
    const match = /^\/api\/pro\/gsc\/([^/]+)\/v1\/(.+)$/.exec(withoutQuery)
    expect(match).not.toBeNull()
    expect(fromBrowserGscdumpRoute(match![1]!, match![2]!)).toEqual({ surface, path })
  })

  it('leaves unrelated URLs unchanged', () => {
    expect(toBrowserGscdumpUrl('/api/pro/sites/s_1')).toBe('/api/pro/sites/s_1')
    expect(toBrowserGscdumpUrl('https://gscdump.com/api/partner/v1/sites/s_1/sitemaps'))
      .toBe('https://gscdump.com/api/partner/v1/sites/s_1/sitemaps')
  })

  it('rejects unknown browser proxy surfaces', () => {
    expect(fromBrowserGscdumpRoute('partner', 'sites/s_1/indexing')).toBeNull()
    expect(fromBrowserGscdumpRoute('analytics', 'sites/s_1/reports')).toBeNull()
    expect(fromBrowserGscdumpRoute('unknown', 'sites/s_1/indexing')).toBeNull()
  })
})
