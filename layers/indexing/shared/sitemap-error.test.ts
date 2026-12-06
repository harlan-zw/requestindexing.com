import { describe, expect, it } from 'vitest'
import { detectCrossHostSitemapTarget, formatSitemapError } from './sitemap-error'

describe('formatSitemapError', () => {
  it('strips transport prefixes and : <none> placeholders and translates origin and parser codes', () => {
    expect(formatSitemapError('http: HTTP 526: <none>')).toBe('Invalid or expired SSL certificate (HTTP 526)')
    expect(formatSitemapError('load: document:html')).toBe('Returned an HTML page instead of an XML sitemap')
    expect(formatSitemapError('http: HTTP 522: <none>:')).toBe('Connection timed out (HTTP 522)')
    expect(formatSitemapError('load: document:malformed')).toBe('Malformed XML sitemap')
    expect(formatSitemapError('http: HTTP 404: <none>')).toBe('HTTP 404')
    expect(formatSitemapError('   ')).toBeNull()
    expect(formatSitemapError(null)).toBeNull()
  })
})

describe('detectCrossHostSitemapTarget', () => {
  it('detects when active zero-URL sitemaps all belong to a single external host', () => {
    expect(detectCrossHostSitemapTarget({
      siteHost: 'old.example',
      sitemapStatus: 'ready',
      sitemaps: [
        { path: 'https://new.example/sitemap.xml', isIndex: false, urlCount: 0, lastError: null },
      ],
    })).toEqual({
      siteHost: 'old.example',
      targetHost: 'new.example',
      description: 'These sitemaps belong to new.example instead of old.example. If old.example redirects or moved to new.example, track indexing on new.example instead.',
    })
  })

  it('returns null when in-host URLs exist, sync failed, or hosts match', () => {
    expect(detectCrossHostSitemapTarget({
      siteHost: 'alpha.example',
      sitemapStatus: 'ready',
      sitemaps: [{ path: 'https://alpha.example/sitemap.xml', isIndex: false, urlCount: 0 }],
    })).toBeNull()

    expect(detectCrossHostSitemapTarget({
      siteHost: 'old.example',
      sitemapStatus: 'ready',
      sitemaps: [{ path: 'https://new.example/sitemap.xml', isIndex: false, urlCount: 12 }],
    })).toBeNull()

    expect(detectCrossHostSitemapTarget({
      siteHost: 'old.example',
      sitemapStatus: 'failed',
      sitemaps: [{ path: 'https://new.example/sitemap.xml', isIndex: false, urlCount: 0 }],
    })).toBeNull()
  })
})
