import { describe, expect, it } from 'vitest'
import { decodeDisplayPath, formatSitemapChangePath } from './url-display'

describe('decodeDisplayPath', () => {
  it('decodes percent-encoded Korean, Myanmar, Arabic, and Cyrillic paths', () => {
    expect(decodeDisplayPath('/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95')).toBe('/애플/안녕')
    expect(decodeDisplayPath('/%e1%80%80%e1%80%99%e1%80%ba%e1%80%b8')).toBe('/ကမ်း')
    expect(decodeDisplayPath('/%d9%85%d8%b1%d8%ad%d8%a8%d8%a7')).toBe('/مرحبا')
    expect(decodeDisplayPath('/%d0%bf%d1%80%d0%b8%d0%b2%d0%b5%d1%82')).toBe('/привет')
  })

  it('keeps plain ASCII paths untouched', () => {
    expect(decodeDisplayPath('/blog/getting-started')).toBe('/blog/getting-started')
    expect(decodeDisplayPath('/')).toBe('/')
  })

  it('preserves malformed percent escapes without throwing and still decodes sibling segments', () => {
    expect(decodeDisplayPath('/broken/%ZZ')).toBe('/broken/%ZZ')
    expect(decodeDisplayPath('/%ec%95%a0%ed%94%8c/%ZZ/end')).toBe('/애플/%ZZ/end')
    expect(decodeDisplayPath('/%E0%A4%A')).toBe('/%E0%A4%A')
  })
})

describe('formatSitemapChangePath', () => {
  it('returns decoded pathname for non-root URLs and keeps root URLs intact', () => {
    expect(formatSitemapChangePath('https://example.com/%ec%95%a0%ed%94%8c')).toBe('/애플')
    expect(formatSitemapChangePath('https://example.com/')).toBe('https://example.com/')
    expect(formatSitemapChangePath('https://example.com/%ZZ')).toBe('/%ZZ')
  })

  it('safely falls back for non-URL strings', () => {
    expect(formatSitemapChangePath('/%ec%95%a0%ed%94%8c')).toBe('/애플')
    expect(formatSitemapChangePath('/%ZZ')).toBe('/%ZZ')
  })
})
