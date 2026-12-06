import { describe, expect, it } from 'vitest'
import { isSitemapOnSiteHost, selectDefaultSitemapPath } from './sitemap-default'

describe('isSitemapOnSiteHost', () => {
  it('matches exact hosts ignoring case, protocol, trailing dot, and sc-domain prefix', () => {
    expect(isSitemapOnSiteHost('https://www.example.com/sitemap.xml', 'www.example.com')).toBe(true)
    expect(isSitemapOnSiteHost('https://WWW.EXAMPLE.COM./sitemap.xml', 'https://www.example.com/')).toBe(true)
    expect(isSitemapOnSiteHost('https://example.com/sitemap.xml', 'sc-domain:example.com')).toBe(true)
    expect(isSitemapOnSiteHost('https://example.com/sitemap.xml', 'www.example.com')).toBe(false)
    expect(isSitemapOnSiteHost('https://other.example/sitemap.xml', 'www.example.com')).toBe(false)
  })

  it('treats unknown site host or relative sitemap path as on-host', () => {
    expect(isSitemapOnSiteHost('https://example.com/sitemap.xml', null)).toBe(true)
    expect(isSitemapOnSiteHost('/sitemap.xml', 'www.example.com')).toBe(true)
  })
})

describe('selectDefaultSitemapPath', () => {
  it('strictly prefers live in-host sitemaps ahead of off-host errored apex sitemaps', () => {
    expect(selectDefaultSitemapPath([
      { path: 'https://example.com/sitemap.xml', isIndex: false, urlCount: 0, errors: 1, lastError: 'HTTP 404' },
      { path: 'https://www.example.com/sitemap-0.xml', isIndex: false, urlCount: 250, errors: 0, warnings: 0, lastError: null },
      { path: 'https://www.example.com/sitemap-index.xml', isIndex: true, urlCount: 250, errors: 0, warnings: 0, lastError: null },
    ], { siteHost: 'www.example.com' })).toBe('https://www.example.com/sitemap-index.xml')
  })

  it('preserves in-host error priority over healthy in-host sitemaps', () => {
    expect(selectDefaultSitemapPath([
      { path: 'https://www.example.com/sitemap-index.xml', isIndex: true, urlCount: 250, errors: 0, warnings: 0, lastError: null },
      { path: 'https://www.example.com/sitemap-broken.xml', isIndex: false, urlCount: 0, errors: 0, warnings: 0, lastError: 'HTTP 500' },
      { path: 'https://example.com/sitemap.xml', isIndex: false, urlCount: 0, errors: 5, lastError: 'HTTP 404' },
    ], { siteHost: 'www.example.com' })).toBe('https://www.example.com/sitemap-broken.xml')
  })

  it('prefers populated primary sitemaps over secondary media or empty in-host sitemaps', () => {
    expect(selectDefaultSitemapPath([
      { path: 'https://www.example.com/sitemap-index.xml', isIndex: true, urlCount: 0, errors: 0, warnings: 0 },
      { path: 'https://www.example.com/image-sitemap-1.xml', isIndex: false, urlCount: 500, errors: 0, warnings: 0 },
      { path: 'https://www.example.com/posts-sitemap.xml', isIndex: false, urlCount: 40, errors: 0, warnings: 0 },
    ], { siteHost: 'www.example.com' })).toBe('https://www.example.com/posts-sitemap.xml')
  })

  it('ranks dropped feeds after live sitemaps even when the dropped feed is in-host', () => {
    expect(selectDefaultSitemapPath([
      { path: 'https://www.example.com/old-sitemap.xml', isIndex: false, urlCount: 0, lastError: 'HTTP 404', feed: { _tag: 'dropped' } },
      { path: 'https://example.com/sitemap.xml', isIndex: false, urlCount: 20, lastError: null, feed: { _tag: 'counted' } },
    ], { siteHost: 'www.example.com' })).toBe('https://example.com/sitemap.xml')
  })

  it('returns null for an empty list', () => {
    expect(selectDefaultSitemapPath([], { siteHost: 'www.example.com' })).toBeNull()
  })
})
