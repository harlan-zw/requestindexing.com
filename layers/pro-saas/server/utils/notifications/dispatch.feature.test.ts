import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'
import { checkWebhookUrl } from '../../../shared/webhook-url'
import { optOut } from '../email-optouts'
import { ChannelError } from './channel-errors'
import { dispatchNotification } from './dispatch'

const SECRET = '0123456789abcdef0123456789abcdef'

describe('notification dispatch foundation', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof d1Database>

  beforeEach(() => {
    sqlite = migratedSqlite()
    db = d1Database(sqlite)
    seedUser(sqlite, 1, 'owner@example.com')
  })

  it('holds deliveries when rollout gate is off and redirects email in shadow mode', async () => {
    const sentEmails: Array<{ to: string, subject: string, headers?: Record<string, string> }> = []
    const now = new Date('2026-12-29T10:00:00Z')

    const offResult = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'ep-off',
      to: 'owner@example.com',
      subject: 'Coverage drop',
      textBody: 'Indexed pages dropped.',
    }, {
      db,
      now,
      rollout: { flags: { alerts: 'off', reports: 'off', lifecycle: 'off' } },
      adapters: {
        email: async (input) => {
          sentEmails.push(input)
          return {}
        },
      },
    })

    expect(offResult).toMatchObject({ status: 'skipped', reason: 'rollout', detail: 'rollout-alerts-disabled' })
    expect(sentEmails).toHaveLength(0)

    const shadowResult = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'ep-shadow',
      to: 'owner@example.com',
      subject: 'Coverage drop',
      textBody: 'Indexed pages dropped.',
    }, {
      db,
      now,
      rollout: {
        flags: { alerts: 'shadow', reports: 'off', lifecycle: 'off' },
        shadowTo: 'ops@requestindexing.com',
      },
      adapters: {
        email: async (input) => {
          sentEmails.push(input)
          return {}
        },
      },
    })

    expect(shadowResult).toMatchObject({ status: 'sent', redirected: true })
    expect(sentEmails).toHaveLength(1)
    expect(sentEmails[0]!.to).toBe('ops@requestindexing.com')
    expect(sentEmails[0]!.subject).toBe('[→owner@example.com] Coverage drop')
  })

  it('attaches RFC 8058 List-Unsubscribe headers on live email sends and enforces idempotent replay', async () => {
    const sentEmails: Array<{ to: string, subject: string, headers?: Record<string, string> }> = []
    const now = new Date('2026-12-29T10:00:00Z')
    const deps = {
      db,
      now,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } as const },
      adapters: {
        email: async (input: { to: string, subject: string, headers?: Record<string, string> }) => {
          sentEmails.push(input)
          return { externalId: 'msg-1' }
        },
      },
    }

    const first = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'ep-1',
      to: 'owner@example.com',
      subject: 'Coverage drop',
      textBody: 'Indexed pages dropped.',
    }, deps)

    expect(first).toMatchObject({ status: 'sent', redirected: false, externalId: 'msg-1' })
    expect(sentEmails).toHaveLength(1)
    expect(sentEmails[0]!.headers?.['List-Unsubscribe']).toMatch(/^<https:\/\/requestindexing\.com\/api\/unsubscribe\?token=/)
    expect(sentEmails[0]!.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')

    const replay = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'ep-1',
      to: 'owner@example.com',
      subject: 'Coverage drop',
      textBody: 'Indexed pages dropped.',
    }, deps)

    expect(replay).toMatchObject({ status: 'skipped', reason: 'idempotent-replay' })
    expect(sentEmails).toHaveLength(1)
  })

  it('skips opted-out recipients for matching category only', async () => {
    const now = new Date('2026-12-29T10:00:00Z')
    await optOut(db, { email: 'owner@example.com', category: 'alerts', source: 'list-unsubscribe', now })
    const emailAdapter = vi.fn(async () => ({}))

    const alertOutcome = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'ep-optout',
      to: 'owner@example.com',
      subject: 'De-indexing alert',
      textBody: '5 pages left the index.',
    }, {
      db,
      now,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
    })

    expect(alertOutcome).toMatchObject({ status: 'skipped', reason: 'optout' })
    expect(emailAdapter).not.toHaveBeenCalled()

    const reportOutcome = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'monthly_digest',
      category: 'reports',
      referenceType: 'digest',
      referenceId: 'd-1',
      to: 'owner@example.com',
      subject: 'Monthly summary',
      textBody: 'Your summary is ready.',
    }, {
      db,
      now,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
    })

    expect(reportOutcome).toMatchObject({ status: 'sent' })
    expect(emailAdapter).toHaveBeenCalledTimes(1)
  })

  it('enforces the rolling 24h per-recipient burst cap', async () => {
    const now = new Date('2026-12-29T10:00:00Z')
    const emailAdapter = vi.fn(async () => ({}))
    const deps = {
      db,
      now,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } as const },
      burstCap: { dailyCap: 2 },
      adapters: { email: emailAdapter },
    }

    for (let i = 1; i <= 2; i++) {
      const outcome = await dispatchNotification({
        channel: 'email',
        userId: 1,
        teamId: 1,
        type: 'alert_notice',
        category: 'alerts',
        referenceType: 'alert',
        referenceId: `burst-${i}`,
        to: 'owner@example.com',
        subject: `Alert ${i}`,
        textBody: 'Details',
      }, deps)
      expect(outcome.status).toBe('sent')
    }

    const capped = await dispatchNotification({
      channel: 'email',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'burst-3',
      to: 'owner@example.com',
      subject: 'Alert 3',
      textBody: 'Details',
    }, deps)

    expect(capped).toMatchObject({ status: 'skipped', reason: 'burst-cap', detail: 'recipient-burst-cap' })
    expect(emailAdapter).toHaveBeenCalledTimes(2)
  })

  it('short-circuits retries on terminal channel errors', async () => {
    const now = new Date('2026-12-29T10:00:00Z')
    const slackAdapter = vi.fn(async () => {
      throw new ChannelError({ kind: 'terminal', code: 'slack_webhook_gone', message: 'revoked' })
    })

    const outcome = await dispatchNotification({
      channel: 'slack',
      userId: 1,
      teamId: 1,
      type: 'alert_notice',
      category: 'alerts',
      referenceType: 'alert',
      referenceId: 'slack-terminal',
      webhookUrl: 'https://hooks.slack.com/services/T000/B000/XXX',
      text: 'Alert',
    }, {
      db,
      now,
      baseDelayMs: 0,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { slack: slackAdapter },
    })

    expect(outcome).toMatchObject({ status: 'failed', terminal: true, code: 'slack_webhook_gone' })
    expect(slackAdapter).toHaveBeenCalledTimes(1)
  })

  it('rejects private, non-HTTPS, and mismatched provider webhook URLs', () => {
    expect(checkWebhookUrl('http://hooks.slack.com/services/T/B/X', 'slack').ok).toBe(false)
    expect(checkWebhookUrl('https://127.0.0.1/hook', 'public').ok).toBe(false)
    expect(checkWebhookUrl('https://localhost/hook', 'public').ok).toBe(false)
    expect(checkWebhookUrl('https://example.com/services/T/B/X', 'slack').ok).toBe(false)
    expect(checkWebhookUrl('https://hooks.slack.com/services/T/B/X', 'slack').ok).toBe(true)
    expect(checkWebhookUrl('https://discord.com/api/webhooks/123/abc', 'discord').ok).toBe(true)
    expect(checkWebhookUrl('https://alerts.example.com/webhook', 'public').ok).toBe(true)
  })
})
