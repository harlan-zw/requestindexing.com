import { describe, expect, it } from 'vitest'
import { isBrandTerm, positionFall } from './query-display'

// The cross-site corpus from Nuxt SEO Pro (harlan-zw/nuxtseo.com#3353). The
// same terms and queries must give the same branded list on every site.
const brandTerms = ['nuxt seo', 'h&m', 'hp', 'acme', 'roadrunner', 'яндекс', 'c++']
const corpus = ['nuxtseo module', 'nuxt-seo docs', 'h&m jeans', 'h & m sale', 'hm', 'hp laptop', 'h.p.', 'shpx tools', 'acme corp', 'roadrunner speed', 'desert birds', 'seo for nuxt', 'яндекс карты', 'c++ tutorial', 'c tutorial']
const branded = ['acme corp', 'c++ tutorial', 'h & m sale', 'h&m jeans', 'h.p.', 'hm', 'hp laptop', 'nuxt-seo docs', 'nuxtseo module', 'roadrunner speed', 'яндекс карты']

describe('positionFall', () => {
  it('reports a fall past the threshold', () => {
    expect(positionFall({ position: 9, previousPosition: 4, impressions: 400 })).toEqual({ places: 5, from: 4, to: 9 })
  })

  it('ignores a move smaller than the threshold', () => {
    expect(positionFall({ position: 6, previousPosition: 4, impressions: 400 })).toBeNull()
  })

  it('ignores a query below the impressions floor', () => {
    expect(positionFall({ position: 20, previousPosition: 4, impressions: 12 })).toBeNull()
  })

  it('treats a missing rank as unmeasured, not as rank zero', () => {
    expect(positionFall({ position: 30, previousPosition: 0, impressions: 900 })).toBeNull()
    expect(positionFall({ position: 0, previousPosition: 3, impressions: 900 })).toBeNull()
    expect(positionFall({ position: 30, previousPosition: null, impressions: 900 })).toBeNull()
  })
})

describe('isBrandTerm', () => {
  it('matches the brand across spacing and casing', () => {
    expect(isBrandTerm('Nuxt SEO', ['nuxtseo'])).toBe(true)
    expect(isBrandTerm('nuxtseo pricing', ['nuxt seo'])).toBe(true)
  })

  it('does not match an unrelated query', () => {
    expect(isBrandTerm('nuxt sitemap', ['nuxtseo'])).toBe(false)
  })

  it('is false with no brand terms', () => {
    expect(isBrandTerm('nuxt seo', [])).toBe(false)
  })

  it('tags the same queries as Nuxt SEO Pro', () => {
    expect(corpus.filter(query => isBrandTerm(query, brandTerms)).sort()).toEqual(branded)
  })

  it('keeps the punctuation of a short one-word term', () => {
    expect(isBrandTerm('c tutorial', ['c++'])).toBe(false)
    expect(isBrandTerm('c++ tutorial', ['c++'])).toBe(true)
  })

  it('matches a short multi-word term across any separator', () => {
    expect(isBrandTerm('h & m sale', ['h&m'])).toBe(true)
  })
})
