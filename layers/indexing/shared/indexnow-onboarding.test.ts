import { describe, expect, it } from 'vitest'
import { detectUnsupportedIndexNowHost, indexNowChangedUrlSample } from './indexnow-onboarding'

describe('detectUnsupportedIndexNowHost', () => {
  it('detects Blogger blogspot hosts', () => {
    expect(detectUnsupportedIndexNowHost('demo.blogspot.com')?.title).toContain('Blogger')
    expect(detectUnsupportedIndexNowHost('demo.blogspot.co.uk')?.title).toContain('Blogger')
  })

  it('detects hosted WordPress.com subdomains', () => {
    expect(detectUnsupportedIndexNowHost('demo.wordpress.com')).toEqual({
      title: 'WordPress.com hosts cannot serve root key files',
      detail: 'Hosted WordPress.com subdomains (wordpress.com) do not allow serving a plain-text file at the site root, so IndexNow verification cannot pass on this host.',
    })
    expect(detectUnsupportedIndexNowHost('sub.demo.wordpress.com')?.title).toContain('WordPress.com')
    expect(detectUnsupportedIndexNowHost('DEMO.WORDPRESS.COM.')?.title).toContain('WordPress.com')
  })

  it('does not flag custom domains or bare platform apexes', () => {
    expect(detectUnsupportedIndexNowHost('alpha.example')).toBeNull()
    expect(detectUnsupportedIndexNowHost('wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('my-wordpress.com')).toBeNull()
    expect(detectUnsupportedIndexNowHost('blogspot.com')).toBeNull()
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
