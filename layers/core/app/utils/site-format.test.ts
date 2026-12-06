import { describe, expect, it } from 'vitest'
import { cleanDomain, siteRosterLabels } from './site-format'

describe('cleanDomain', () => {
  it('strips the sc-domain prefix from a Search Console property', () => {
    expect(cleanDomain('sc-domain:harlanzw.com')).toBe('harlanzw.com')
  })

  it('returns a bare hostname unchanged', () => {
    expect(cleanDomain('harlanzw.com')).toBe('harlanzw.com')
  })

  it('returns an empty string when the domain is null', () => {
    expect(cleanDomain(null)).toBe('')
  })

  it('returns an empty string when the domain is undefined', () => {
    expect(cleanDomain(undefined)).toBe('')
  })
})

describe('siteRosterLabels', () => {
  it('preserves www. when both apex and www. share a stripped label', () => {
    expect(siteRosterLabels([
      { domain: 'alpha.example', property: 'sc-domain:alpha.example' },
      { domain: 'www.alpha.example', property: 'https://www.alpha.example/' },
    ])).toEqual(['alpha.example', 'www.alpha.example'])
  })

  it('disambiguates property-only rows that collide after stripping www.', () => {
    expect(siteRosterLabels([
      { domain: null, property: 'sc-domain:alpha.example' },
      { domain: null, property: 'https://www.alpha.example/' },
    ])).toEqual(['alpha.example', 'www.alpha.example'])
  })

  it('keeps stripping www. when no other Site collides with the stripped label', () => {
    expect(siteRosterLabels([
      { domain: 'www.beta.example', property: 'https://www.beta.example/' },
      { domain: 'gamma.example', property: 'sc-domain:gamma.example' },
    ])).toEqual(['beta.example', 'gamma.example'])
  })

  it('returns an empty string for Sites without a domain or property', () => {
    expect(siteRosterLabels([
      { domain: null, property: null },
      { domain: '', property: '' },
    ])).toEqual(['', ''])
  })
})
