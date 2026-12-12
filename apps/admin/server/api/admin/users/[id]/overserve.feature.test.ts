import type { DatabaseSync } from 'node:sqlite'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migratedDatabase, proDatabase } from '~~/tests/support/migrated-d1'
import { mockRequestEvent } from '../../../../../../../tests/support/mock-request-event'

const TEST_ADMIN_KEY = 'overserve-test-admin-key-987654321'

let sqlite: DatabaseSync

beforeEach(() => {
  sqlite = migratedDatabase()
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('getUserSession', vi.fn(async () => ({})))
  vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ adminApiKey: TEST_ADMIN_KEY })))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('useDrizzle', vi.fn(() => proDatabase(sqlite)))

  const nowMs = Date.now()
  const nowSec = Math.floor(nowMs / 1000)
  const fortyDaysAgoMs = nowMs - 40 * 86_400_000
  const fortyDaysAgoSec = Math.floor(fortyDaysAgoMs / 1000)

  sqlite.exec(`
    INSERT INTO teams (team_id, public_id, name, personal_team)
    VALUES (1, 't_admin', 'Admin', 1), (2, 't_cust', 'Ada Team', 1);

    INSERT INTO users (
      user_id, public_id, name, email, avatar, last_login, sub, current_team_id,
      gscdump_user_id, gscdump_api_key, source, onboarding_completed_at,
      onboarding_answers, onboarding_answers_closed_at, created_at
    )
    VALUES
      (1, 'u_admin', 'Harlan', 'harlan@harlanzw.com', '', ${nowSec}, 'google-sub-admin', 1, NULL, NULL, NULL, NULL, NULL, NULL, '2026-11-01 00:00:00'),
      (2, 'u_cust', 'Ada', 'ada@example.test', 'https://example.test/a.png', ${nowSec}, 'google-sub-secret-2', 2, 'u_engine_2', 'gsd_partner_secret_do_not_leak', 'utm:docs', ${nowSec}, '{"role":"business-owner","intents":["why-not"]}', ${nowSec}, '2026-11-02 00:00:00');

    UPDATE teams SET owner_id = 1 WHERE team_id = 1;
    UPDATE teams SET owner_id = 2 WHERE team_id = 2;

    INSERT INTO user_identities (user_id, provider, provider_user_id, email, email_verified, display_name)
    VALUES (2, 'google', 'g-2', 'ada@example.test', 1, 'Ada');

    INSERT INTO stripe_billing_accounts (id, user_id, customer_id, subscription_id, stripe_status, stripe_collection_method, stripe_collection_paused, reconciled_at)
    VALUES ('bill_1', 2, 'cus_secret_123', 'sub_secret_456', 'active', 'charge_automatically', 0, ${nowMs});

    INSERT INTO google_oauth_clients (google_oauth_client_id, label, client_id, client_secret)
    VALUES (1, 'default', 'client-1', 'oauth-client-secret-do-not-leak');

    INSERT INTO google_accounts (google_account_id, user_id, type, payload, tokens, google_oauth_client_id)
    VALUES (1, 2, 'auth', '{"email":"ada@example.test"}', '{"access_token":"ya29.oauth-access-secret","refresh_token":"1//oauth-refresh-secret"}', 1);

    INSERT INTO sessions (session_id, user_id, ip_address, user_agent, payload, last_activity)
    VALUES (1, 2, '127.0.0.1', 'TestAgent', '{"sessionToken":"session-secret-do-not-leak"}', ${nowSec});

    INSERT INTO sites (id, public_id, team_id, property, active, domain, owner_id, gscdump_site_id, gscdump_site_url, gscdump_sync_status, is_synced, last_synced, created_at)
    VALUES ('site-uuid-1', 's_ada00001', 2, 'sc-domain:example.test', 1, 'example.test', 2, 'gsc_site_1', 'https://example.test', 'synced', 1, ${nowSec}, '2026-11-03 00:00:00');

    INSERT INTO drip_emails (user_id, email, sequence, step_index, status, next_send_at, last_sent_at, created_at)
    VALUES (2, 'ada@example.test', 'onboarded', 1, 'active', ${nowSec + 86_400}, ${nowSec - 3600}, ${nowSec - 86_400});

    INSERT INTO notifications (public_id, user_id, kind, title, body, payload, created_at)
    VALUES
      ('n_recent', 2, 'allowance_80', 'Near allowance', '80% used', '{"meter":"sites","apiKey":"notif-secret-do-not-leak"}', ${nowSec - 3600}),
      ('n_old', 2, 'allowance_80', 'Old notification', 'Expired window', NULL, ${fortyDaysAgoSec});

    INSERT INTO notification_optouts (recipient_key, channel, category, optout_at, source)
    VALUES ('ada@example.test', 'email', 'lifecycle', ${nowSec - 600}, 'unsubscribe-link');

    INSERT INTO feedback (path, thumb, comment, metadata, user_id, created_at, status)
    VALUES
      ('/pro/dashboard', 'down', 'Sitemap check timed out', '{"source":"drawer","token":"feedback-secret-do-not-leak"}', 2, ${nowSec - 1800}, 'new'),
      ('/pro/dashboard', 'up', 'Old feedback', NULL, 2, ${fortyDaysAgoSec}, 'closed');

    INSERT INTO failed_jobs (id, queue, job_type, batch_id, user_id, site_id, payload, exception, attempts, max_attempts, failed_at)
    VALUES
      ('job_recent', 'default', 'sync.site', NULL, 2, 'site-uuid-1', '{"refreshToken":"job-secret-do-not-leak"}', 'Upstream timeout with Bearer inline-bearer-secret and gsd_user_inline123', 3, 3, ${nowSec - 1200}),
      ('job_old', 'default', 'sync.site', NULL, 2, 'site-uuid-1', '{}', 'Old failure', 3, 3, ${fortyDaysAgoSec});

    INSERT INTO runtime_errors (created_at, level, name, description, error, ctx, request_id, user_id, path)
    VALUES
      (${nowMs - 900_000}, 'error', 'gsc.sync_failed', 'Sync failed', '{"message":"502"}', '{"siteId":"site-uuid-1","authorization":"Bearer err-secret-do-not-leak"}', 'req_1', 2, '/api/pro/gsc-lifecycle'),
      (${fortyDaysAgoMs}, 'warn', 'old.error', 'Too old', NULL, NULL, 'req_old', 2, '/api/pro/usage');
  `)

  // Seed 55 pro_events to verify the 50-event cap and secret stripping.
  const insertEvent = sqlite.prepare('INSERT INTO pro_events (user_id, type, payload, created_at) VALUES (?, ?, ?, ?)')
  for (let i = 1; i <= 55; i++) {
    insertEvent.run(
      2,
      i === 55 ? 'site_evidence_viewed' : `event_${i}`,
      JSON.stringify({ step: i, accessToken: 'event-secret-do-not-leak' }),
      nowMs - (60 - i) * 1000,
    )
  }
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

async function fetchOverserve(id = '2', headers: Record<string, string> = {}) {
  const handler = (await import('./overserve.get')).default
  const request = new IncomingMessage(new Socket())
  request.method = 'GET'
  request.url = `/api/admin/users/${id}/overserve`
  request.headers = { host: 'requestindexing.com', ...headers }
  const event = mockRequestEvent(request)
  event.context.params = { id }
  return handler(event)
}

describe('gET /api/admin/users/[id]/overserve', () => {
  it('returns 401 when unauthenticated and when API key is invalid', async () => {
    await expect(fetchOverserve('2')).rejects.toMatchObject({ statusCode: 401 })
    await expect(fetchOverserve('2', { 'x-admin-api-key': 'wrong-key' })).rejects.toMatchObject({ statusCode: 401 })
    expect(useDrizzle).not.toHaveBeenCalled()
  })

  it('returns 403 for non-admin sessions and active read-only admin views', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 2, email: 'ada@example.test' } })))
    await expect(fetchOverserve('2')).rejects.toMatchObject({ statusCode: 403 })

    vi.stubGlobal('getUserSession', vi.fn(async () => ({
      user: { id: 2, email: 'ada@example.test' },
      secure: { adminView: { actor: 'admin-api-key', targetUserId: 2, expiresAt: Date.now() + 60_000 } },
    })))
    await expect(fetchOverserve('2', { 'x-admin-api-key': TEST_ADMIN_KEY })).rejects.toMatchObject({ statusCode: 403 })
    expect(useDrizzle).not.toHaveBeenCalled()
  })

  it('returns 400 for invalid user ids and 404 for unknown users', async () => {
    await expect(fetchOverserve('not-a-number', { 'x-admin-api-key': TEST_ADMIN_KEY })).rejects.toMatchObject({ statusCode: 400 })
    await expect(fetchOverserve('999', { 'x-admin-api-key': TEST_ADMIN_KEY })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns the full read-only dossier via x-admin-api-key without leaking any secrets', async () => {
    const result = await fetchOverserve('2', { 'x-admin-api-key': TEST_ADMIN_KEY })

    expect(result.user).toMatchObject({
      id: 2,
      publicId: 'u_cust',
      email: 'ada@example.test',
      name: 'Ada',
      source: 'utm:docs',
      gscdumpUserId: 'u_engine_2',
      gscdumpConnected: true,
      onboardingAnswers: { role: 'business-owner', intents: ['why-not'] },
      plan: 'paid',
      subscription: {
        status: 'active',
        collectionMethod: 'charge_automatically',
        collectionPaused: false,
      },
    })
    expect(result.user.createdAt).toBe('2026-11-02T00:00:00.000Z')
    expect(result.user.onboardingCompletedAt).toBeTruthy()

    expect(result.sites).toHaveLength(1)
    expect(result.sites[0]).toMatchObject({
      id: 'site-uuid-1',
      publicId: 's_ada00001',
      domain: 'example.test',
      url: 'https://example.test',
      gscdumpSiteId: 'gsc_site_1',
      active: true,
    })

    expect(result.recentEvents).toHaveLength(50)
    expect(result.recentEvents[0]?.type).toBe('site_evidence_viewed')
    expect(result.recentEvents[0]?.payload).toEqual({ step: 55 })

    expect(result.outbound.dripEmails).toHaveLength(1)
    expect(result.outbound.dripEmails[0]).toMatchObject({
      sequence: 'onboarded',
      stepIndex: 1,
      status: 'active',
    })
    expect(result.outbound.notifications).toHaveLength(1)
    expect(result.outbound.notifications[0]?.publicId).toBe('n_recent')
    expect(result.outbound.optouts).toEqual([
      expect.objectContaining({
        channel: 'email',
        category: 'lifecycle',
        source: 'unsubscribe-link',
      }),
    ])

    expect(result.friction.feedback).toHaveLength(1)
    expect(result.friction.feedback[0]).toMatchObject({
      path: '/pro/dashboard',
      thumb: 'down',
      comment: 'Sitemap check timed out',
      status: 'new',
    })
    expect(result.friction.failedJobs).toHaveLength(1)
    expect(result.friction.failedJobs[0]).toMatchObject({
      id: 'job_recent',
      jobType: 'sync.site',
      exception: 'Upstream timeout with Bearer [redacted] and [redacted]',
      attempts: 3,
      maxAttempts: 3,
    })
    expect(result.friction.runtimeErrors).toHaveLength(1)
    expect(result.friction.runtimeErrors[0]).toMatchObject({
      level: 'error',
      name: 'gsc.sync_failed',
      path: '/api/pro/gsc-lifecycle',
    })

    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain('gsd_partner_secret_do_not_leak')
    expect(serialized).not.toContain('google-sub-secret-2')
    expect(serialized).not.toContain('cus_secret_123')
    expect(serialized).not.toContain('sub_secret_456')
    expect(serialized).not.toContain('oauth-client-secret-do-not-leak')
    expect(serialized).not.toContain('ya29.oauth-access-secret')
    expect(serialized).not.toContain('1//oauth-refresh-secret')
    expect(serialized).not.toContain('session-secret-do-not-leak')
    expect(serialized).not.toContain('notif-secret-do-not-leak')
    expect(serialized).not.toContain('feedback-secret-do-not-leak')
    expect(serialized).not.toContain('job-secret-do-not-leak')
    expect(serialized).not.toContain('err-secret-do-not-leak')
    expect(serialized).not.toContain('event-secret-do-not-leak')
    expect(serialized).not.toContain('inline-bearer-secret')
    expect(serialized).not.toContain('gsd_user_inline123')
  })

  it('also allows an authenticated admin browser session', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 1, email: 'harlan@harlanzw.com' }, secure: { accountPublicId: 'u_admin' } })))
    const result = await fetchOverserve('2')
    expect(result.user.id).toBe(2)
  })
})
