import { describe, expect, it } from 'vitest'
import { buildSitemapRailLabels } from './sitemap-rail-label'

describe('buildSitemapRailLabels', () => {
  it('keeps the short filename when a single host has unique sitemap filenames', () => {
    const labels = buildSitemapRailLabels([
      'https://alpha.example/sitemap.xml',
      'https://alpha.example/posts-sitemap.xml',
    ])
    expect(labels.get('https://alpha.example/sitemap.xml')).toBe('sitemap.xml')
    expect(labels.get('https://alpha.example/posts-sitemap.xml')).toBe('posts-sitemap.xml')
  })

  it('disambiguates colliding filenames on the same host by relative path', () => {
    const labels = buildSitemapRailLabels([
      'https://alpha.example/blog/sitemap.xml',
      'https://alpha.example/docs/sitemap.xml',
    ])
    expect(labels.get('https://alpha.example/blog/sitemap.xml')).toBe('blog/sitemap.xml')
    expect(labels.get('https://alpha.example/docs/sitemap.xml')).toBe('docs/sitemap.xml')
  })

  it('preserves query strings when sitemaps share a pathname', () => {
    const labels = buildSitemapRailLabels([
      'https://alpha.example/sitemap.xml',
      'https://alpha.example/sitemap.xml?purge1',
    ])
    expect(labels.get('https://alpha.example/sitemap.xml')).toBe('sitemap.xml')
    expect(labels.get('https://alpha.example/sitemap.xml?purge1')).toBe('sitemap.xml?purge1')
  })

  it('disambiguates colliding /sitemap.xml entries across subdomains and query strings', () => {
    const paths = [
      'https://alpha.example/sitemap.xml',
      'https://www.alpha.example/sitemap.xml',
      'https://a.alpha.example/sitemap.xml',
      'https://blog.alpha.example/sitemap.xml',
      'https://alpha.example/sitemap.xml?purge1',
    ]
    const labels = buildSitemapRailLabels(paths)
    expect(paths.map(path => labels.get(path))).toEqual([
      'alpha.example/sitemap.xml',
      'www.alpha.example/sitemap.xml',
      'a.alpha.example/sitemap.xml',
      'blog.alpha.example/sitemap.xml',
      'alpha.example/sitemap.xml?purge1',
    ])
  })

  it('keeps protocol when http and https collide on the same host and path', () => {
    const labels = buildSitemapRailLabels([
      'http://alpha.example/sitemap.xml',
      'https://alpha.example/sitemap.xml',
    ])
    expect(labels.get('http://alpha.example/sitemap.xml')).toBe('http://alpha.example/sitemap.xml')
    expect(labels.get('https://alpha.example/sitemap.xml')).toBe('https://alpha.example/sitemap.xml')
  })
})
