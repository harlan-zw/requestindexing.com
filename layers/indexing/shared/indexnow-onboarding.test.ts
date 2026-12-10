import { describe, expect, it } from 'vitest'
import {
  buildIndexNowChatBuilderPrompt,
  describeWordPressIndexNowNotice,
  detectUnsupportedIndexNowHost,
  detectWordPressSitemaps,
  INDEXNOW_SETUP_METHODS,
  INDEXNOW_WORDPRESS_STEPS,
  indexNowChangedUrlSample,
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

  it('does not flag custom domains or bare platform apexes', () => {
    expect(detectUnsupportedIndexNowHost('alpha.example')).toBeNull()
    expect(detectUnsupportedIndexNowHost('wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('my-wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('blogspot.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('canva.site')).toBeNull()
    expect(detectUnsupportedIndexNowHost('wixsite.com')).toBeNull()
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
  })

  it('falls back to the coding agent for any other host, or no host yet', () => {
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: null })).toBe('agent')
    expect(resolveIndexNowSetupMethod({ host: 'studio-example.de', hint: { _tag: 'unsupported', platform: 'wix' } })).toBe('agent')
    expect(resolveIndexNowSetupMethod({ host: null, hint: null })).toBe('agent')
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
