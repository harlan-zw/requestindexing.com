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

  it('rejects expired, mismatched, or malformed admin view payloads', () => {
    const base = { actorEmail: 'harlan@harlanzw.com', targetUserId: 42, expiresAt: now + 1000 }
    expect(parseAdminView({ ...base, expiresAt: now }, 42, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView(base, 99, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView({ ...base, actorEmail: 'not-an-email' }, 42, now)).toEqual({ _tag: 'Err' })
    expect(parseAdminView(null, 42, now)).toEqual({ _tag: 'Err' })
  })
})

describe('isAdminViewRequestAllowed', () => {
  it('allows reviewed dashboard pages, read APIs, analytics queries, and session exit', () => {
    expect(isAdminViewRequestAllowed('GET', '/pro/dashboard')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/pro/dashboard/sites/s_123/indexing/urls')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/api/_auth/session')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/api/sites/list')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/api/pro/sites/s_123/indexing/cohorts')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/api/_gscdump/partner/v1/sites/site_1/indexing')).toBe(true)
    expect(isAdminViewRequestAllowed('POST', '/api/_gscdump/analytics/v1/sites/site_1/rows')).toBe(true)
    expect(isAdminViewRequestAllowed('POST', '/api/_gscdump/analytics/v1/sites/site_1/reports')).toBe(true)
    expect(isAdminViewRequestAllowed('POST', '/api/_gscdump/analytics/v1/sites/site_1/reports/detail')).toBe(true)
    expect(isAdminViewRequestAllowed('DELETE', '/api/_auth/session')).toBe(true)
    expect(isAdminViewRequestAllowed('GET', '/auth/logout?redirect=%2Fadmin%2Fusers')).toBe(true)
  })

  it('refuses admin routes, mutations, and unreviewed endpoints', () => {
    expect(isAdminViewRequestAllowed('GET', '/admin/users')).toBe(false)
    expect(isAdminViewRequestAllowed('GET', '/api/admin/users')).toBe(false)
    expect(isAdminViewRequestAllowed('POST', '/api/admin/users/2/view')).toBe(false)
    expect(isAdminViewRequestAllowed('POST', '/api/_gscdump/partner/v1/sites/site_1/indexing/inspect')).toBe(false)
    expect(isAdminViewRequestAllowed('POST', '/api/_gscdump/partner/v1/sites/site_1/indexing/indexnow/submissions')).toBe(false)
    expect(isAdminViewRequestAllowed('PATCH', '/api/_gscdump/partner/v1/sites/site_1/indexing/indexnow/automatic-sending')).toBe(false)
    expect(isAdminViewRequestAllowed('DELETE', '/api/sites/s_123')).toBe(false)
    expect(isAdminViewRequestAllowed('POST', '/api/pro/sites')).toBe(false)
    expect(isAdminViewRequestAllowed('POST', '/api/sites/s_123/onboarding/first-report-view')).toBe(false)
    expect(isAdminViewRequestAllowed('PUT', '/api/pro/teams/current')).toBe(false)
  })
})
