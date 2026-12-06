import type { SitemapLiveness } from '#layers/indexing/shared/contracts/sitemap-liveness'
import { describe, expect, it } from 'vitest'
import {
  resolveSitemapIssueEvidence,
  resolveSitemapReachabilityFact,
  resolveSitemapVerdict,
} from './sitemap-detail'

const live200: SitemapLiveness = {
  status: 'reachable',
  statusCode: 200,
  durationMs: 110,
  checkedAt: '2026-12-01T00:00:00.000Z',
  url: 'https://www.example.com/sitemap.xml',
}

describe('resolveSitemapReachabilityFact', () => {
  it('never shows green Reachable HTTP 200 when lastError is present on an in-host sitemap', () => {
    const fact = resolveSitemapReachabilityFact({
      selected: {
        path: 'https://www.example.com/sitemap.xml',
        urlCount: 0,
        errors: 0,
        warnings: 0,
        lastError: 'HTTP 404',
        isPending: false,
      },
      liveness: live200,
      livenessPending: false,
      livenessUnavailable: false,
      siteHost: 'www.example.com',
    })
    expect(fact).toEqual({
      label: 'Reachability',
      value: 'HTTP 200 now (last fetch failed)',
      status: 'warning',
    })
  })

  it('shows Not checked (different host) for an off-host sitemap instead of the in-host probe result', () => {
    const fact = resolveSitemapReachabilityFact({
      selected: {
        path: 'https://example.com/sitemap.xml',
        urlCount: 0,
        errors: 0,
        warnings: 0,
        lastError: 'HTTP 404',
        isPending: false,
      },
      liveness: live200,
      livenessPending: false,
      livenessUnavailable: false,
      siteHost: 'www.example.com',
    })
    expect(fact).toEqual({
      label: 'Reachability',
      value: 'Not checked (different host)',
      status: 'neutral',
    })
  })

  it('shows green Reachable HTTP 200 when in-host sitemap has no lastError', () => {
    const fact = resolveSitemapReachabilityFact({
      selected: {
        path: 'https://www.example.com/sitemap.xml',
        urlCount: 120,
        errors: 0,
        warnings: 0,
        lastError: null,
        isPending: false,
      },
      liveness: live200,
      livenessPending: false,
      livenessUnavailable: false,
      siteHost: 'www.example.com',
    })
    expect(fact).toEqual({
      label: 'Reachability',
      value: 'Reachable · HTTP 200',
      status: 'success',
    })
  })
})

describe('resolveSitemapVerdict', () => {
  it('explains the mismatch cleanly when lastError is set and live probe returned HTTP 200', () => {
    const verdict = resolveSitemapVerdict({
      selected: {
        path: 'https://www.example.com/sitemap.xml',
        urlCount: 0,
        errors: 0,
        warnings: 0,
        lastError: 'HTTP 404',
        isPending: false,
      },
      liveness: live200,
      siteHost: 'www.example.com',
      formattedLastDownloaded: '1 Jun 2024',
    })
    expect(verdict).toBe('Last sitemap fetch failed (HTTP 404). A live check returned HTTP 200; waiting for the next sync to confirm.')
  })

  it('ignores the in-host probe when building a verdict for an off-host sitemap', () => {
    const verdict = resolveSitemapVerdict({
      selected: {
        path: 'https://example.com/sitemap.xml',
        urlCount: 0,
        errors: 0,
        warnings: 0,
        lastError: 'HTTP 404',
        isPending: false,
      },
      liveness: live200,
      siteHost: 'www.example.com',
      formattedLastDownloaded: '1 Jun 2024',
    })
    expect(verdict).toBe('The last sitemap fetch failed: HTTP 404')
  })
})

describe('resolveSitemapIssueEvidence', () => {
  it('returns null when errors and warnings are both zero', () => {
    expect(resolveSitemapIssueEvidence({ errors: 0, warnings: 0 })).toBeNull()
    expect(resolveSitemapIssueEvidence(null)).toBeNull()
  })

  it('returns Search Console issue disclaimer only when errors or warnings are positive', () => {
    expect(resolveSitemapIssueEvidence({ errors: 1, warnings: 0 })).toContain('Google reports this count.')
    expect(resolveSitemapIssueEvidence({ errors: 0, warnings: 2 })).toContain('Google reports this count.')
  })
})
