import { describe, expect, it } from 'vitest'
import {
  decideGscConnectionLostEpisode,
  GSC_CONNECTION_LOST_COOLDOWN_MS,
  GSC_CONNECTION_LOST_THRESHOLD_MS,
  gscConnectionLostEmail,
  resolveSiteAuthFailedLabel,
  siteAuthFailedDedupeKey,
  siteAuthFailedEmail,
} from './gsc-connection-lost'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function at(offsetMs: number): Date {
  return new Date(Date.UTC(2026, 10, 1, 0, 0, 0) + offsetMs)
}

describe('decideGscConnectionLostEpisode', () => {
  it.each(['reauth_required', 'refresh_missing'] as const)('starts an episode on first %s without notifying yet', (accountStatus) => {
    const now = at(0)

    expect(decideGscConnectionLostEpisode({
      accountStatus,
      failingSince: null,
      lastNotifiedAt: null,
      now,
    })).toEqual({ _tag: 'started', failingSince: now })
  })

  it('stays quiet while the episode is below the 24-hour threshold', () => {
    const failingSince = at(0)
    const now = at(GSC_CONNECTION_LOST_THRESHOLD_MS - 1)

    expect(decideGscConnectionLostEpisode({
      accountStatus: 'reauth_required',
      failingSince,
      lastNotifiedAt: null,
      now,
    })).toEqual({ _tag: 'noop' })
  })

  it.each(['reauth_required', 'refresh_missing'] as const)('notifies once %s reaches the 24-hour threshold', (accountStatus) => {
    const failingSince = at(0)
    const now = at(GSC_CONNECTION_LOST_THRESHOLD_MS)

    expect(decideGscConnectionLostEpisode({
      accountStatus,
      failingSince,
      lastNotifiedAt: null,
      now,
    })).toEqual({ _tag: 'notify', reason: accountStatus, failingSince })
  })

  it('notifies immediately when failingSince is already past 24 hours', () => {
    const failingSince = at(-5 * DAY_MS)
    const now = at(0)

    expect(decideGscConnectionLostEpisode({
      accountStatus: 'reauth_required',
      failingSince,
      lastNotifiedAt: null,
      now,
    })).toEqual({ _tag: 'notify', reason: 'reauth_required', failingSince })
  })

  it('does not notify twice for the same unrecovered episode, even after 30 days', () => {
    const failingSince = at(0)
    const lastNotifiedAt = at(DAY_MS)
    const now = at(40 * DAY_MS)

    expect(decideGscConnectionLostEpisode({
      accountStatus: 'reauth_required',
      failingSince,
      lastNotifiedAt,
      now,
    })).toEqual({ _tag: 'noop' })
  })

  it('enforces the 30-day cooldown across separate episodes', () => {
    const lastNotifiedAt = at(0)
    const failingSince = at(10 * DAY_MS)

    expect(decideGscConnectionLostEpisode({
      accountStatus: 'reauth_required',
      failingSince,
      lastNotifiedAt,
      now: at(GSC_CONNECTION_LOST_COOLDOWN_MS - 1),
    })).toEqual({ _tag: 'noop' })

    expect(decideGscConnectionLostEpisode({
      accountStatus: 'reauth_required',
      failingSince,
      lastNotifiedAt,
      now: at(GSC_CONNECTION_LOST_COOLDOWN_MS),
    })).toEqual({ _tag: 'notify', reason: 'reauth_required', failingSince })
  })

  it('marks recovery when a failing account returns to ready', () => {
    expect(decideGscConnectionLostEpisode({
      accountStatus: 'ready',
      failingSince: at(-2 * DAY_MS),
      lastNotifiedAt: at(-DAY_MS),
      now: at(0),
    })).toEqual({ _tag: 'recovered' })
  })

  it('returns noop when a healthy account has no open failure episode', () => {
    expect(decideGscConnectionLostEpisode({
      accountStatus: 'ready',
      failingSince: null,
      lastNotifiedAt: at(-DAY_MS),
      now: at(0),
    })).toEqual({ _tag: 'noop' })
  })

  it.each(['disconnected', 'oauth_received', 'scope_missing', 'db_provisioning'] as const)('returns noop for non-reauth status %s', (accountStatus) => {
    expect(decideGscConnectionLostEpisode({
      accountStatus,
      failingSince: at(-2 * DAY_MS),
      lastNotifiedAt: null,
      now: at(0),
    })).toEqual({ _tag: 'noop' })
  })
})

describe('gscConnectionLostEmail', () => {
  it('builds a clear reconnect email with the integrations URL', () => {
    const email = gscConnectionLostEmail({
      reason: 'reauth_required',
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
    })

    expect(email.subject).toBe('Reconnect Google Search Console in Request Indexing')
    expect(email.textBody).toContain('Google stopped accepting your Search Console connection.')
    expect(email.textBody).toContain('https://requestindexing.com/pro/dashboard/integrations')
  })

  it('names the missing refresh token when refresh_missing triggered the episode', () => {
    const email = gscConnectionLostEmail({
      reason: 'refresh_missing',
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
    })

    expect(email.textBody).toContain('refresh token')
    expect(email.textBody).toContain('https://requestindexing.com/pro/dashboard/integrations')
  })
})

describe('siteAuthFailedEmail and helpers', () => {
  it.each(['property_unverified', 'permission_lost'] as const)('guides readers from Integrations to the Site check for %s', (loss) => {
    const email = siteAuthFailedEmail({
      siteLabel: 'alpha.example',
      loss,
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
    })

    expect(email.textBody).toContain('On Integrations, select Manage Sites. Open the affected Site and select Check again.')
    expect(email.textBody).not.toContain('Then check again.')
  })

  it('keeps the generic property notice when the cause is unknown', () => {
    const email = siteAuthFailedEmail({
      siteLabel: 'alpha.example',
      loss: null,
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
    })

    expect(email.subject).toBe('Search Console access lost for alpha.example')
    expect(email.textBody).not.toContain('Manage Sites')
    expect(email.textBody).toContain('alpha.example')
    expect(email.textBody).toContain('https://requestindexing.com/pro/dashboard/integrations')
  })

  it('builds a stable per-user and per-site dedupe key', () => {
    expect(siteAuthFailedDedupeKey(42, 's_alpha')).toBe('site-auth-failed:42:s_alpha')
  })

  it('picks the clearest available label for a property', () => {
    expect(resolveSiteAuthFailedLabel({ domain: 'alpha.example', property: 'sc-domain:alpha.example' })).toBe('alpha.example')
    expect(resolveSiteAuthFailedLabel({ gscdumpSiteUrl: 'https://beta.example/' })).toBe('https://beta.example/')
    expect(resolveSiteAuthFailedLabel({ property: 'sc-domain:gamma.example' })).toBe('sc-domain:gamma.example')
    expect(resolveSiteAuthFailedLabel({ eventSiteUrl: 'https://delta.example/' })).toBe('https://delta.example/')
    expect(resolveSiteAuthFailedLabel({})).toBe('your Site')
  })
})
