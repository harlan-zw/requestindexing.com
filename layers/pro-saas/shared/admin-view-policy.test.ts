import { describe, expect, it } from 'vitest'
import {
  ADMIN_VIEW_LIFETIME_MS,
  isAdminViewRequestAllowed,
  parseAdminView,
} from './admin-view-policy'

describe('parseAdminView', () => {
  const now = 1_700_000_000_000

  it('accepts a valid unexpired operator view matching the session user id', () => {
    const view = {
      actorEmail: 'harlan@harlanzw.com',
      targetUserId: 42,
      expiresAt: now + ADMIN_VIEW_LIFETIME_MS,
    }
    expect(parseAdminView(view, 42, now)).toEqual({ _tag: 'Ok', view })
  })

  it('accepts a valid unexpired API-key-minted operator view matching the session user id', () => {
    const view = {
      actor: 'admin-api-key' as const,
      targetUserId: 42,
      expiresAt: now + ADMIN_VIEW_LIFETIME_MS,
    }
    expect(parseAdminView(view, 42, now)).toEqual({ _tag: 'Ok', view })
  })

  it('rejects expired, mismatched, or malformed admin view payloads', () => {
    const base = { actorEmail: 'harlan@harlanzw.com', targetUserId: 42, expiresAt: now + 1000 }
    expect(parseAdminView({ ...base, expiresAt: now }, 42, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView(base, 99, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView({ ...base, actorEmail: 'not-an-email' }, 42, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView({ actor: 'other-actor', targetUserId: 42, expiresAt: now + 1000 }, 42, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView(null, 42, now)).toEqual({ _tag: 'Err' })
  })
})

describe('isAdminViewRequestAllowed', () => {
  it.each([
    ['GET', '/pro/dashboard'],
    ['GET', '/pro/dashboard/url-inspection'],
    ['GET', '/pro/dashboard/sites/s_123/indexing'],
    ['GET', '/pro/dashboard/sites/s_123/indexing/urls'],
    ['GET', '/pro/dashboard/sites/s_123/indexing/sitemaps'],
    ['GET', '/pro/dashboard/sites/s_123/indexing/submissions'],
    ['GET', '/pro/dashboard/sites/s_123/indexing/watched'],
    ['GET', '/pro/dashboard/sites/s_123/search-console'],
    ['GET', '/pro/dashboard/sites/s_123/search-console/queries'],
    ['GET', '/pro/dashboard/sites/s_123/webmaster-tools'],
    ['GET', '/pro/dashboard/sites/s_123/webmaster-tools/crawl'],
    ['GET', '/pro/dashboard/developers'],
    ['GET', '/pro/dashboard/usage'],
    ['GET', '/pro/dashboard/sites/s_123/settings'],
    ['GET', '/api/_auth/session'],
    ['GET', '/api/favicon'],
    ['GET', '/api/favicon?domain=alpha.example'],
    ['GET', '/api/sites/list'],
    ['GET', '/api/pro/sites/s_123'],
    ['GET', '/api/pro/sites/s_123/indexing/cohorts'],
    ['GET', '/api/pro/sites/s_123/indexing/cohorts/urls'],
    ['GET', '/api/pro/sites/s_123/indexing/investigations'],
    ['GET', '/api/pro/sites/s_123/sitemap-liveness'],
    ['GET', '/api/pro/sites/s_123/indexnow-host-hints'],
    ['GET', '/api/sites/s_123/onboarding/page'],
    ['GET', '/api/pro/developer/api-keys'],
    ['GET', '/api/pro/usage'],
    ['GET', '/api/pro/gsc-verification'],
    ['GET', '/api/pro/public/demo/data'],
    ['GET', '/api/pro/public/demo/dates'],
    ['GET', '/api/_gscdump/partner/v1/sites/site_1/indexing'],
    ['GET', '/api/_gscdump/partner/v1/sites/site_1/bing/data'],
    ['GET', '/api/_gscdump/partner/v1/sites/site_1/indexing/bing/evidence'],
    ['POST', '/api/_gscdump/analytics/v1/sites/site_1/rows'],
    ['POST', '/api/_gscdump/analytics/v1/sites/site_1/reports'],
    ['POST', '/api/_gscdump/analytics/v1/sites/site_1/reports/detail'],
    ['GET', '/api/pro/gsc/site/v1/sites/site_1/indexing'],
    ['GET', '/api/pro/gsc/site/v1/sites/site_1/indexing/overview'],
    ['POST', '/api/pro/gsc/search/v1/sites/site_1/rows'],
    ['POST', '/api/pro/gsc/search/v1/sites/site_1/reports'],
    ['POST', '/api/pro/gsc/search/v1/sites/site_1/reports/detail'],
    ['DELETE', '/api/_auth/session'],
    ['GET', '/auth/logout?redirect=%2Fadmin%2Fusers'],
  ])('allows %s %s during a walkthrough', (method, path) => {
    expect(isAdminViewRequestAllowed(method, path)).toBe(true)
  })

  it.each([
    ['GET', '/admin/users'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/admin/users/2/overserve'],
    ['POST', '/api/admin/users/2/view'],
    ['POST', '/api/pro/developer/api-keys'],
    ['DELETE', '/api/pro/developer/api-keys/ak_123'],
    ['POST', '/api/_gscdump/partner/v1/sites/site_1/indexing/inspect'],
    ['POST', '/api/_gscdump/partner/v1/sites/site_1/indexing/indexnow/submissions'],
    ['PATCH', '/api/_gscdump/partner/v1/sites/site_1/indexing/indexnow/automatic-sending'],
    ['POST', '/api/pro/gsc/site/v1/sites/site_1/indexing/inspect'],
    ['POST', '/api/pro/gsc/site/v1/sites/site_1/indexing/indexnow/submissions'],
    ['PATCH', '/api/pro/gsc/site/v1/sites/site_1/indexing/indexnow/automatic-sending'],
    ['POST', '/api/pro/gsc/live/v1/tickets'],
    ['POST', '/api/pro/sites/s_123/indexnow-host-hints'],
    ['DELETE', '/api/sites/s_123'],
    ['POST', '/api/pro/sites'],
    ['POST', '/api/sites/s_123/onboarding/first-report-view'],
    ['PUT', '/api/pro/teams/current'],
  ])('refuses %s %s', (method, path) => {
    expect(isAdminViewRequestAllowed(method, path)).toBe(false)
  })
})
