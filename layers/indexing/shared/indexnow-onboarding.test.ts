import { describe, expect, it } from 'vitest'
import {
  buildIndexNowAgentPrompt,
  buildIndexNowChatBuilderPrompt,
  describeIndexNowKeyFilePlacement,
  describeIndexNowVerificationFailure,
  describeWordPressIndexNowNotice,
  detectUnsupportedIndexNowHost,
  detectWordPressSitemaps,
  INDEXNOW_SETUP_METHODS,
  INDEXNOW_WORDPRESS_STEPS,
  indexNowChangedUrlSample,
  indexNowPublicKeyFilePath,
  isChatBuilderHost,
  resolveIndexNowSetupMethod,
  unsupportedHostNoticeForPlatform,
} from './indexnow-onboarding'

describe('detectUnsupportedIndexNowHost', () => {
  it('detects Blogger blogspot hosts', () => {
    expect(detectUnsupportedIndexNowHost('demo.blogspot.com')?.title).toContain('Blogger')
    expect(detectUnsupportedIndexNowHost('demo.blogspot.co.uk')?.title).toContain('Blogger')
  })

  it('detects hosted WordPress.com subdomains', () => {
    expect(detectUnsupportedIndexNowHost('demo.wordpress.com')).toMatchObject({
      platform: 'wordpress-com',
      title: 'WordPress.com hosts cannot serve root key files',
      detail: 'Hosted WordPress.com subdomains (wordpress.com) do not allow serving a plain-text file at the site root, so IndexNow verification cannot pass on this host.',
    })
    expect(detectUnsupportedIndexNowHost('sub.demo.wordpress.com')?.title).toContain('WordPress.com')
    expect(detectUnsupportedIndexNowHost('DEMO.WORDPRESS.COM.')?.title).toContain('WordPress.com')
  })

  it('detects Canva Websites and Wix hosts with platform-specific guidance', () => {
    const canva = detectUnsupportedIndexNowHost('demo.my.canva.site')
    expect(canva?.platform).toBe('canva')
    expect(canva?.title).toContain('Canva')
    expect(canva?.guidance).toContain('Bing Webmaster Tools')

    const wix = detectUnsupportedIndexNowHost('demo.wixsite.com')
    expect(wix?.platform).toBe('wix')
    expect(wix?.title).toContain('Wix')
    expect(wix?.guidance).toContain('Wix')
    expect(detectUnsupportedIndexNowHost('demo.wixstudio.com')?.platform).toBe('wix')
    expect(detectUnsupportedIndexNowHost('demo.wixstudio.io')?.platform).toBe('wix')

    expect(unsupportedHostNoticeForPlatform('wix').guidance).toContain('Wix')
    expect(unsupportedHostNoticeForPlatform('canva').guidance).toContain('Bing Webmaster Tools')
  })

  it('detects Squarespace and Shopify subdomains with platform-specific notices', () => {
    const squarespace = detectUnsupportedIndexNowHost('site-example.squarespace.com')
    expect(squarespace).toMatchObject({
      platform: 'squarespace',
      title: 'Squarespace hosts cannot serve root key files',
    })
    expect(squarespace?.guidance).toContain('Bing Webmaster Tools')
    expect(detectUnsupportedIndexNowHost('SITE-EXAMPLE.SQUARESPACE.COM.')?.platform).toBe('squarespace')
    expect(unsupportedHostNoticeForPlatform('squarespace').title).toContain('Squarespace')

    const shopify = detectUnsupportedIndexNowHost('shop-example.myshopify.com')
    expect(shopify).toMatchObject({
      platform: 'shopify',
      title: 'Shopify hosts cannot serve root key files',
    })
    expect(shopify?.guidance).toContain('Bing Webmaster Tools')
    expect(detectUnsupportedIndexNowHost('SHOP-EXAMPLE.MYSHOPIFY.COM.')?.platform).toBe('shopify')
    expect(unsupportedHostNoticeForPlatform('shopify').title).toContain('Shopify')
  })

  it('does not flag custom domains or bare platform apexes', () => {
    expect(detectUnsupportedIndexNowHost('alpha.example')).toBeNull()
    expect(detectUnsupportedIndexNowHost('wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('my-wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('blogspot.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('canva.site')).toBeNull()
    expect(detectUnsupportedIndexNowHost('wixsite.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('squarespace.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('my-squarespace.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('myshopify.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('my-shopify.com')).toBeNull()
  })
})

describe('describeIndexNowVerificationFailure', () => {
  it('explains key-file-blocked failures with firewall/WAF guidance and observed HTTP status', () => {
    const failure = describeIndexNowVerificationFailure(
      'key-file-blocked',
      'studio-example.com',
      { httpStatus: 403, redirectTo: null, contentType: 'text/html' },
    )
    expect(failure).toEqual({
      title: 'Verification request blocked',
      detail: 'Your firewall or host (such as Cloudflare WAF) blocked verification. Allow public GET requests to this key file URL, then verify again.',
      observed: 'HTTP 403 (text/html)',
      suggestedHost: null,
    })
  })
})

describe('chat builder IndexNow setup', () => {
  it.each([
    ['demo-app.lovable.app', true],
    ['demo-app.bolt.host', true],
    ['demo-app.v0.dev', true],
    ['example.com', false],
    ['lovable.app', false],
  ] as const)('identifies %s as chat builder=%s', (host, expected) => {
    expect(isChatBuilderHost(host)).toBe(expected)
  })

  it('builds a one-paste prompt for Lovable, Bolt, and v0 without curl commands', () => {
    const prompt = buildIndexNowChatBuilderPrompt({
      host: 'demo-app.lovable.app',
      address: 'https://demo-app.lovable.app/abc12345.txt',
      filename: 'abc12345.txt',
      key: 'abc12345',
    })

    expect(prompt).toContain('public/abc12345.txt')
    expect(prompt).toContain('abc12345')
    expect(prompt).toContain('https://demo-app.lovable.app/abc12345.txt')
    expect(prompt.toLowerCase()).not.toContain('curl')
  })

  it('preserves custom key file subdirectories and falls back to route help on query strings', () => {
    const nested = buildIndexNowChatBuilderPrompt({
      host: 'demo-app.lovable.app',
      address: 'https://demo-app.lovable.app/sub/dir/abc12345.txt',
      filename: 'abc12345.txt',
      key: 'abc12345',
    })
    expect(nested).toContain('public/sub/dir/abc12345.txt')
    expect(nested).not.toContain('public/abc12345.txt')
    expect(nested.toLowerCase()).not.toContain('curl')

    const withQuery = buildIndexNowChatBuilderPrompt({
      host: 'demo-app.lovable.app',
      address: 'https://demo-app.lovable.app/sub/abc12345.txt?v=1',
      filename: 'abc12345.txt',
      key: 'abc12345',
    })
    expect(withQuery).toContain('/sub/abc12345.txt?v=1')
    expect(withQuery).not.toContain('public/')
  })
})

describe('describeWordPressIndexNowNotice', () => {
  it.each([
    ['aioseo', 'All in One SEO'],
    ['rank-math', 'Rank Math'],
    ['yoast', 'Yoast SEO'],
  ] as const)('describes pre-existing %s IndexNow management concisely', (plugin, name) => {
    const notice = describeWordPressIndexNowNotice({ _tag: 'wordpress', plugin, existingKeyLocation: null })
    expect(notice?.title).toContain(name)
    expect(notice?.detail).toContain('existing')
  })

  it('adds no note for a WordPress Site with no SEO plugin', () => {
    expect(describeWordPressIndexNowNotice({ _tag: 'wordpress', plugin: null, existingKeyLocation: null })).toBeNull()
  })

  it('surfaces a detected existing key URL when present', () => {
    const notice = describeWordPressIndexNowNotice({
      _tag: 'wordpress',
      plugin: 'rank-math',
      existingKeyLocation: 'https://wp-demo.example/rankmathkey1234.txt',
    })
    expect(notice?.detail).toContain('https://wp-demo.example/rankmathkey1234.txt')
  })
})

describe('indexNowChangedUrlSample', () => {
  it('decodes percent-encoded UTF-8 paths for display while preserving raw URLs and malformed escapes', () => {
    const sample = indexNowChangedUrlSample({
      added: [
        { url: 'https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95', sitemap: 'https://example.com/sitemap.xml', firstSeenAt: 4000 },
        { url: 'https://example.com/%e1%80%80%e1%80%99%e1%80%ba%e1%80%b8?q=%d9%85%d8%b1%d8%ad%d8%a8%d8%a7', sitemap: 'https://example.com/sitemap.xml', firstSeenAt: 3000 },
      ],
      removed: [
        { url: 'https://example.com/%d0%bf%d1%80%d0%b8%d0%b2%d0%b5%d1%82/%ZZ', sitemap: 'https://example.com/sitemap.xml', removedAt: 2000 },
      ],
      updated: [],
      completeness: { _tag: 'complete', scannedUrls: 3 },
      generation: null,
    }, { limit: 3 })

    expect(sample?.items).toEqual([
      {
        url: 'https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95',
        path: '/애플/안녕',
        kind: 'added',
        timestamp: 4000,
      },
      {
        url: 'https://example.com/%e1%80%80%e1%80%99%e1%80%ba%e1%80%b8?q=%d9%85%d8%b1%d8%ad%d8%a8%d8%a7',
        path: '/ကမ်း?q=مرحبا',
        kind: 'added',
        timestamp: 3000,
      },
      {
        url: 'https://example.com/%d0%bf%d1%80%d0%b8%d0%b2%d0%b5%d1%82/%ZZ',
        path: '/привет/%ZZ',
        kind: 'removed',
        timestamp: 2000,
      },
    ])
  })
})

describe('resolveIndexNowSetupMethod', () => {
  it('preselects WordPress when the host probe finds a WordPress plugin', () => {
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: { _tag: 'wordpress', plugin: 'rank-math', existingKeyLocation: null } })).toBe('wordpress')
  })

  it('preselects WordPress when the host probe finds WordPress with no SEO plugin', () => {
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: { _tag: 'wordpress', plugin: null, existingKeyLocation: null } })).toBe('wordpress')
  })

  it('preselects the chat builder for Lovable, Bolt, and v0 hosts', () => {
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.lovable.app', hint: null })).toBe('chat-builder')
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.bolt.host', hint: null })).toBe('chat-builder')
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.v0.dev', hint: null })).toBe('chat-builder')
  })

  it('falls back to manual file setup for any other host, or no host yet', () => {
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: null })).toBe('manual')
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: { _tag: 'unsupported', platform: 'wix' } })).toBe('manual')
    expect(resolveIndexNowSetupMethod({ host: null, hint: null })).toBe('manual')
  })
})

describe('the IndexNow platform choices', () => {
  it('offer every platform a site owner can pick, WordPress included', () => {
    expect(INDEXNOW_SETUP_METHODS.map(method => method.label)).toEqual(['Coding agent', 'Lovable / Bolt / v0', 'WordPress', 'Add file yourself'])
  })

  it('walk a WordPress owner through a plugin key, with no file upload', () => {
    const steps = INDEXNOW_WORDPRESS_STEPS.join(' ')
    expect(steps).toContain('official IndexNow plugin')
    expect(steps).toContain('Rank Math')
    expect(steps).toContain('Save key')
    expect(steps).not.toMatch(/\bpush|\bping|auto-submit|automatic indexing|guaranteed/i)
  })
})

describe('detectWordPressSitemaps', () => {
  it('reads WordPress core sitemaps as WordPress', () => {
    expect(detectWordPressSitemaps(['https://studio-example.de/wp-sitemap.xml'])).toBe(true)
    expect(detectWordPressSitemaps(['https://studio-example.de/wp-sitemap-posts-post-1.xml'])).toBe(true)
  })

  it('reads the post and page sitemap pair that WordPress SEO plugins write as WordPress', () => {
    expect(detectWordPressSitemaps([
      'https://studio-example.de/sitemap_index.xml',
      'https://studio-example.de/post-sitemap.xml',
      'https://studio-example.de/page-sitemap.xml',
    ])).toBe(true)
  })

  it('reads a sitemap served from wp-content as WordPress', () => {
    expect(detectWordPressSitemaps(['https://studio-example.de/wp-content/uploads/sitemap.xml'])).toBe(true)
  })

  it('does not read a lone post sitemap or a generic sitemap as WordPress', () => {
    expect(detectWordPressSitemaps(['https://studio-example.de/post-sitemap.xml'])).toBe(false)
    expect(detectWordPressSitemaps(['https://studio-example.de/sitemap.xml', 'https://studio-example.de/sitemap-0.xml'])).toBe(false)
    expect(detectWordPressSitemaps([])).toBe(false)
  })

  it('matches file names only, never a path segment that merely contains the words', () => {
    expect(detectWordPressSitemaps(['https://studio-example.de/blog/wp-sitemap-guide/sitemap.xml'])).toBe(false)
  })
})

describe('key file placement', () => {
  const key = '9c9beaa2165807883384a7eb885460e2'

  it.each([
    ['a root location', `https://studio-example.de/${key}.txt`, `public/${key}.txt`],
    ['a subdirectory', `https://studio-example.de/keys/${key}.txt`, `public/keys/${key}.txt`],
    ['a file name that is not the key', 'https://studio-example.de/keys/indexnow.txt', 'public/keys/indexnow.txt'],
    ['a query string', `https://studio-example.de/keys/${key}.txt?v=2`, null],
    ['an encoded path separator', 'https://studio-example.de/keys/a%2Fb.txt', null],
    ['a trailing slash', 'https://studio-example.de/keys/', null],
    ['an empty folder name', 'https://studio-example.de/keys//key.txt', null],
  ])('maps %s to its public file path', (_, address, path) => {
    expect(indexNowPublicKeyFilePath(address)).toBe(path)
  })

  it('names a root key file in the public folder, shortened', () => {
    expect(describeIndexNowKeyFilePlacement({ address: `https://studio-example.de/${key}.txt`, publicPath: `public/${key}.txt` })).toEqual({
      _tag: 'File',
      shortPath: 'public/9c9beaa2….txt',
      publish: 'Publish the file at your site root so HTTPS returns only the key.',
    })
  })

  it('keeps the folders of a key file in a subdirectory', () => {
    expect(describeIndexNowKeyFilePlacement({ address: `https://studio-example.de/keys/${key}.txt`, publicPath: `public/keys/${key}.txt` })).toEqual({
      _tag: 'File',
      shortPath: 'public/keys/9c9beaa2….txt',
      publish: 'Publish the file in that folder so HTTPS returns only the key.',
    })
    expect(describeIndexNowKeyFilePlacement({ address: 'https://studio-example.de/keys/indexnow.txt', publicPath: 'public/keys/indexnow.txt' })).toMatchObject({ shortPath: 'public/keys/indexnow.txt' })
  })

  it('asks for a route when no static file can serve the location', () => {
    expect(describeIndexNowKeyFilePlacement({ address: `https://studio-example.de/keys/${key}.txt?v=2`, publicPath: null })).toEqual({
      _tag: 'Route',
      detail: `Add a route that serves the key as plain text at /keys/${key}.txt?v=2.`,
      publish: 'Serve this exact key as UTF-8 plain text at that URL.',
    })
  })

  it('gives the coding agent the same public path, or a route', () => {
    const nested = buildIndexNowAgentPrompt({ host: 'studio-example.de', address: `https://studio-example.de/keys/${key}.txt`, filename: `${key}.txt`, key })
    expect(nested).toContain(`save it at public/keys/${key}.txt`)
    const withQuery = buildIndexNowAgentPrompt({ host: 'studio-example.de', address: `https://studio-example.de/keys/${key}.txt?v=2`, filename: `${key}.txt`, key })
    expect(withQuery).toContain(`Add a route that serves this key as UTF-8 plain text (Content-Type: text/plain; charset=utf-8) at /keys/${key}.txt?v=2.`)
    expect(withQuery).not.toContain('public/')
  })
})
