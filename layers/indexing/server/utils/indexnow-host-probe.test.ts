import { describe, expect, it, vi } from 'vitest'
import { probeIndexNowHostHints, resolveIndexNowHostHint } from './indexnow-host-probe'

function htmlResponse(body: string, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  })
}

describe('probeIndexNowHostHints', () => {
  it('detects Wix on custom domains via response headers or generator meta', async () => {
    const wixHeaderFetch = vi.fn(async () => htmlResponse('<html></html>', { 'x-wix-request-id': 'req-123' }))
    expect(await probeIndexNowHostHints('custom-wix.example', { fetch: wixHeaderFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'wix',
    })

    const wixMetaFetch = vi.fn(async () => htmlResponse('<head><meta name="generator" content="Wix.com Website Builder"></head>'))
    expect(await probeIndexNowHostHints('custom-wix.example', { fetch: wixMetaFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'wix',
    })
  })

  it('detects Canva Websites and Blogger on custom domains', async () => {
    const bloggerFetch = vi.fn(async () => htmlResponse('<head><meta content="blogger" name="generator"/></head>'))
    expect(await probeIndexNowHostHints('custom-blog.example', { fetch: bloggerFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'blogger',
    })

    const canvaFetch = vi.fn(async () => htmlResponse('<head><meta name="generator" content="Canva"><link href="https://static.canva.com/site.css"></head>'))
    expect(await probeIndexNowHostHints('custom-canva.example', { fetch: canvaFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'canva',
    })
  })

  it('detects Shopify on custom domains via authoritative response headers only', async () => {
    const shopIdFetch = vi.fn(async () => htmlResponse('<html></html>', { 'x-shopid': '12345678' }))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: shopIdFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'shopify',
    })

    const stageFetch = vi.fn(async () => htmlResponse('<html></html>', { 'X-Shopify-Stage': 'production' }))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: stageFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'shopify',
    })
  })

  it('detects Squarespace on custom domains via authoritative runtime context or generator meta', async () => {
    const contextFetch = vi.fn(async () => htmlResponse('<head><script>Static.SQUARESPACE_CONTEXT = {"websiteId":"abc"};</script></head>'))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: contextFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'squarespace',
    })

    const metaFetch = vi.fn(async () => htmlResponse('<head><meta name="generator" content="Squarespace 7.1"></head>'))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: metaFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'squarespace',
    })

    const reversedMetaFetch = vi.fn(async () => htmlResponse('<head><meta content="Squarespace" name="generator" /></head>'))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: reversedMetaFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'squarespace',
    })
  })

  it('does not falsely match bare HTML prose mentioning Shopify or Squarespace', async () => {
    const shopifyProseFetch = vi.fn(async () => htmlResponse('<html><head><title>Shopify Migration Guide</title></head><body><p>We compared Shopify and Shopify Plus before launching our custom store.</p></body></html>'))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: shopifyProseFetch })).toBeNull()

    const squarespaceProseFetch = vi.fn(async () => htmlResponse('<html><head><meta name="generator" content="Migrated from Squarespace"><title>Squarespace Review</title></head><body><p>How we moved from Squarespace to a static site.</p></body></html>'))
    expect(await probeIndexNowHostHints('studio-example.com', { fetch: squarespaceProseFetch })).toBeNull()
  })

  it.each([
    ['aioseo', '<!-- All in One SEO 4.7.1 - aioseo.com --><link rel="stylesheet" href="/wp-content/themes/demo/style.css">'],
    ['rank-math', '<!-- Search Engine Optimization by Rank Math - https://rankmath.com/ --><script type="application/ld+json" class="rank-math-schema"></script>'],
    ['yoast', '<!-- This site is optimized with the Yoast SEO plugin v23.0 --><script class="yoast-schema-graph"></script>'],
  ] as const)('detects WordPress %s plugin markers', async (plugin, html) => {
    const fetchFn = vi.fn(async () => htmlResponse(`<html><head>${html}</head></html>`))
    expect(await probeIndexNowHostHints('wp-demo.example', { fetch: fetchFn })).toEqual({
      _tag: 'wordpress',
      plugin,
      existingKeyLocation: null,
    })
  })

  it.each([
    ['a generator meta tag', '<meta name="generator" content="WordPress 7.1.5">'],
    ['a generator meta tag with content first', '<meta content="WordPress 7.1.5" name="generator" />'],
    ['theme assets under /wp-content/', '<link rel="stylesheet" href="https://studio-example.de/wp-content/themes/studio/style.css">'],
    ['core scripts under /wp-includes/', '<script src="/wp-includes/js/jquery/jquery.min.js"></script>'],
  ])('detects a WordPress Site with no SEO plugin from %s', async (_label, html) => {
    const fetchFn = vi.fn(async () => htmlResponse(`<html><head><title>Studio</title>${html}</head></html>`))
    expect(await probeIndexNowHostHints('studio-example.de', { fetch: fetchFn })).toEqual({
      _tag: 'wordpress',
      plugin: null,
      existingKeyLocation: null,
    })
  })

  it('names the SEO plugin when a WordPress Site also shows core markers', async () => {
    const html = '<meta name="generator" content="WordPress 7.1.5"><link href="/wp-content/plugins/x.css"><!-- This site is optimized with the Yoast SEO plugin v23.0 -->'
    const fetchFn = vi.fn(async () => htmlResponse(`<html><head>${html}</head></html>`))
    expect(await probeIndexNowHostHints('studio-example.de', { fetch: fetchFn })).toEqual({
      _tag: 'wordpress',
      plugin: 'yoast',
      existingKeyLocation: null,
    })
  })

  it('does not read WordPress from prose or other generators', async () => {
    const html = '<meta name="generator" content="Hugo 0.140"><p>We moved off WordPress and its /wp-content/ folder last year.</p>'
    const fetchFn = vi.fn(async () => htmlResponse(`<html><head>${html}</head></html>`))
    expect(await probeIndexNowHostHints('studio-example.de', { fetch: fetchFn })).toBeNull()
  })

  it('ignores private hosts, plain sites, and network errors', async () => {
    const errFetch = vi.fn(async () => {
      throw new TypeError('network down')
    })
    expect(await probeIndexNowHostHints('127.0.0.1', { fetch: errFetch })).toBeNull()
    expect(errFetch).not.toHaveBeenCalled()
    expect(await probeIndexNowHostHints('plain.example', { fetch: errFetch })).toBeNull()

    const plainFetch = vi.fn(async () => htmlResponse('<html><head><title>Plain</title></head></html>'))
    expect(await probeIndexNowHostHints('plain.example', { fetch: plainFetch })).toBeNull()
  })

  it('refuses redirects to private hosts and follows validated public redirects', async () => {
    const ssrfRedirectFetch = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1/admin' },
    }))
    expect(await probeIndexNowHostHints('redirect-ssrf.example', { fetch: ssrfRedirectFetch })).toBeNull()
    expect(ssrfRedirectFetch).toHaveBeenCalledTimes(1)

    const publicRedirectFetch = vi.fn(async (url: string) => {
      if (url === 'https://apex.example/') {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://www.apex.example/' },
        })
      }
      return htmlResponse('<head><meta name="generator" content="Wix.com Website Builder"></head>')
    })
    expect(await probeIndexNowHostHints('apex.example', { fetch: publicRedirectFetch })).toEqual({
      _tag: 'unsupported',
      platform: 'wix',
    })
    expect(publicRedirectFetch).toHaveBeenCalledTimes(2)
  })

  it('degrades cleanly on publicFetch SSRF or egress errors and blocks internal hosts', async () => {
    const ssrfError = Object.assign(new Error('Blocked private IPv4: 10.0.0.1'), { statusCode: 422 })
    expect(await probeIndexNowHostHints('public.example', { fetch: vi.fn().mockRejectedValue(ssrfError) })).toBeNull()

    const egressError = Object.assign(new Error('Public egress unavailable'), { code: 'PUBLIC_EGRESS_UNAVAILABLE' })
    expect(await probeIndexNowHostHints('public.example', { fetch: vi.fn().mockRejectedValue(egressError) })).toBeNull()

    const unusedFetch = vi.fn()
    expect(await probeIndexNowHostHints('metadata.google.internal', { fetch: unusedFetch })).toBeNull()
    expect(unusedFetch).not.toHaveBeenCalled()
  })
})

describe('resolveIndexNowHostHint', () => {
  const wordpressSitemaps = ['https://studio-example.de/wp-sitemap.xml']

  it('keeps the homepage probe result and never reads sitemaps when the probe answers', async () => {
    const readSitemapPaths = vi.fn(async () => wordpressSitemaps)
    const hint = await resolveIndexNowHostHint({
      probe: async () => ({ _tag: 'wordpress', plugin: 'yoast', existingKeyLocation: null }),
      readSitemapPaths,
    })
    expect(hint).toEqual({ _tag: 'wordpress', plugin: 'yoast', existingKeyLocation: null })
    expect(readSitemapPaths).not.toHaveBeenCalled()
  })

  it('reads WordPress from the Site sitemaps when the homepage blocks the probe', async () => {
    const hint = await resolveIndexNowHostHint({
      probe: async () => null,
      readSitemapPaths: async () => wordpressSitemaps,
    })
    expect(hint).toEqual({ _tag: 'wordpress', plugin: null, existingKeyLocation: null })
  })

  it('returns no hint when the sitemaps are not WordPress sitemaps', async () => {
    const hint = await resolveIndexNowHostHint({
      probe: async () => null,
      readSitemapPaths: async () => ['https://studio-example.de/sitemap.xml'],
    })
    expect(hint).toBeNull()
  })

  it('returns no hint when the sitemap read fails, because the hint is advisory', async () => {
    const hint = await resolveIndexNowHostHint({
      probe: async () => null,
      readSitemapPaths: async () => { throw new Error('gscdump unavailable') },
    })
    expect(hint).toBeNull()
  })

  it('returns no hint when the Site has no sitemap source', async () => {
    const hint = await resolveIndexNowHostHint({ probe: async () => null, readSitemapPaths: null })
    expect(hint).toBeNull()
  })
})
