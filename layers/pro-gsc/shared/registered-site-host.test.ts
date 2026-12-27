import { describe, expect, it } from 'vitest'
import { normalizeGscPropertyUrl, registeredHost, registeredSiteHostMatches, savedRegisteredSiteHost } from './registered-site-host'

describe('registeredHost', () => {
  it('normalizes punycode and Unicode IDN equivalents to the same ASCII hostname', () => {
    const expected = 'xn--bckerei-test-gcb.example'
    expect(registeredHost('xn--bckerei-test-gcb.example')).toBe(expected)
    expect(registeredHost('XN--BCKEREI-TEST-GCB.EXAMPLE')).toBe(expected)
    expect(registeredHost('bäckerei-test.example')).toBe(expected)
    expect(registeredHost('BÄCKEREI-TEST.EXAMPLE')).toBe(expected)
    expect(registeredHost('sc-domain:xn--bckerei-test-gcb.example')).toBe(expected)
    expect(registeredHost('SC-DOMAIN:xn--bckerei-test-gcb.example')).toBe(expected)
    expect(registeredHost('sc-domain:bäckerei-test.example')).toBe(expected)
    expect(registeredHost('https://xn--bckerei-test-gcb.example./')).toBe(expected)
    expect(registeredHost('https://bäckerei-test.example./')).toBe(expected)
    expect(registeredHost('  https://b%C3%A4ckerei-test.example/  ')).toBe(expected)
  })

  it('rejects empty inputs and URLs with credentials', () => {
    expect(registeredHost('')).toBeNull()
    expect(registeredHost('   ')).toBeNull()
    expect(registeredHost('https://user:pass@alpha.example/')).toBeNull()
  })
})

describe('registeredSiteHostMatches', () => {
  it('matches punycode and Unicode IDN pairs while rejecting distinct hosts and apex vs www', () => {
    expect(registeredSiteHostMatches('https://bäckerei-test.example/', 'sc-domain:xn--bckerei-test-gcb.example')).toBe(true)
    expect(registeredSiteHostMatches('https://xn--bckerei-test-gcb.example./', 'SC-DOMAIN:bäckerei-test.example')).toBe(true)
    expect(registeredSiteHostMatches('https://www.xn--bckerei-test-gcb.example/', 'xn--bckerei-test-gcb.example')).toBe(false)
    expect(registeredSiteHostMatches('https://other.example/', 'xn--bckerei-test-gcb.example')).toBe(false)
  })
})

describe('normalizeGscPropertyUrl', () => {
  it('normalizes Unicode IDN domain and URL-prefix properties to ASCII punycode', () => {
    expect(normalizeGscPropertyUrl('sc-domain:bäckerei-test.example')).toBe('sc-domain:xn--bckerei-test-gcb.example')
    expect(normalizeGscPropertyUrl('SC-DOMAIN:xn--bckerei-test-gcb.example.')).toBe('sc-domain:xn--bckerei-test-gcb.example')
    expect(normalizeGscPropertyUrl('https://bäckerei-test.example/blog/')).toBe('https://xn--bckerei-test-gcb.example/blog/')
    expect(normalizeGscPropertyUrl('bäckerei-test.example')).toBe('https://xn--bckerei-test-gcb.example/')
  })
})

describe('savedRegisteredSiteHost', () => {
  it('prefers domain over cached gscdumpSiteUrl and property', () => {
    expect(savedRegisteredSiteHost({ domain: 'www.example.com', property: 'sc-domain:example.com', gscdumpSiteUrl: 'other.test' })).toBe('www.example.com')
  })

  it('uses cached gscdumpSiteUrl for an imported Site only when it stays within property scope', () => {
    expect(savedRegisteredSiteHost({ domain: null, property: 'sc-domain:example.com', gscdumpSiteUrl: 'www.example.com' })).toBe('www.example.com')
    expect(savedRegisteredSiteHost({ domain: null, property: 'sc-domain:bäckerei-test.example', gscdumpSiteUrl: 'www.xn--bckerei-test-gcb.example' })).toBe('www.xn--bckerei-test-gcb.example')
    expect(savedRegisteredSiteHost({ domain: null, property: 'sc-domain:example.com', gscdumpSiteUrl: 'notexample.com' })).toBe('example.com')
    expect(savedRegisteredSiteHost({ domain: null, property: 'sc-domain:example.com', gscdumpSiteUrl: 'other.test' })).toBe('example.com')
    expect(savedRegisteredSiteHost({ domain: null, property: 'https://example.com/', gscdumpSiteUrl: 'www.example.com' })).toBe('example.com')
    expect(savedRegisteredSiteHost({ domain: null, property: '', gscdumpSiteUrl: 'other.test' })).toBeNull()
  })
})
