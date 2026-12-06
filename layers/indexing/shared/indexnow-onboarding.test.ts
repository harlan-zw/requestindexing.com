import { describe, expect, it } from 'vitest'
import { detectUnsupportedIndexNowHost } from './indexnow-onboarding'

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
