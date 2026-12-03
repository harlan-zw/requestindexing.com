import { describe, expect, it } from 'vitest'
import { defaultHostSwitchReportWindow, normalizeApexWwwSiblingTarget } from './site-host-switch-policy'

describe('normalizeApexWwwSiblingTarget', () => {
  it('accepts apex to www and www to apex switches', () => {
    expect(normalizeApexWwwSiblingTarget('example.com', 'www.example.com')).toEqual({
      _tag: 'Ok',
      fromHost: 'example.com',
      toHost: 'www.example.com',
    })
    expect(normalizeApexWwwSiblingTarget('https://www.example.com/', 'example.com')).toEqual({
      _tag: 'Ok',
      fromHost: 'www.example.com',
      toHost: 'example.com',
    })
  })

  it('rejects same host, unrelated domains, and arbitrary subdomains', () => {
    expect(normalizeApexWwwSiblingTarget('example.com', 'example.com')).toEqual({ _tag: 'Err', reason: 'same-host' })
    expect(normalizeApexWwwSiblingTarget('example.com', 'blog.example.com')).toEqual({ _tag: 'Err', reason: 'not-apex-www-sibling' })
    expect(normalizeApexWwwSiblingTarget('example.com', 'other.com')).toEqual({ _tag: 'Err', reason: 'not-apex-www-sibling' })
    expect(normalizeApexWwwSiblingTarget('', 'www.example.com')).toEqual({ _tag: 'Err', reason: 'invalid-host' })
  })
})

describe('defaultHostSwitchReportWindow', () => {
  it('returns an inclusive 28-day window ending 3 days before now', () => {
    expect(defaultHostSwitchReportWindow(new Date('2026-12-03T12:00:00Z'))).toEqual({
      startDate: '2026-11-03',
      endDate: '2026-11-30',
    })
  })
})
