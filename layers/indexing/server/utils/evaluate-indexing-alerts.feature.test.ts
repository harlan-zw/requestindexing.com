import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { alertDeliveryOutbox, alertIncidents, indexingAlertRules, indexingDigests } from '#layers/pro-saas/server/database'
import { deliverScheduledMonthlyDigest } from './deliver-indexing-digest'
import { evaluateEnabledIndexingAlerts } from './evaluate-indexing-alerts'
import { enableSiteMonthlySummary } from './site-monthly-summary'

const SECRET = '0123456789abcdef0123456789abcdef'

describe('evaluateEnabledIndexingAlerts, monthly summary opt-in, and scheduled digests', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof d1Database>

  beforeEach(() => {
    sqlite = migratedSqlite()
    db = d1Database(sqlite)
    seedUser(sqlite, 1, 'owner@example.com')
    seedSite(sqlite, { id: 'site-a', teamId: 1, ownerId: 1, domain: 'alpha.example.com', gscdumpSiteId: 'gsc-a' })
  })

  it('stages a single incident on coverage drop and resolves it once coverage recovers', async () => {
    const t0 = new Date('2026-12-29T10:00:00Z')
    await db.insert(indexingAlertRules).values({
      id: 'rule-drop-1',
      teamId: 1,
      userId: 1,
      siteId: 'site-a',
      name: 'Coverage drop',
      presetId: 'indexed-pages-drop',
      kind: 'threshold',
      params: { comparator: 'relative_drop', dropPercent: 0.2 },
      channels: { email: true },
      disabled: false,
      createdAt: t0,
      updatedAt: t0,
    })

    const first = await evaluateEnabledIndexingAlerts({
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      readEvaluationContext: async () => ({
        indexedPages: { current: 70, previous: 100 },
      }),
    })
    expect(first).toMatchObject({ rulesEvaluated: 1, sitesEvaluated: 1, staged: 1, resolved: 0 })

    // Re-evaluating the same unrecovered drop does not open a second incident or outbox row.
    const second = await evaluateEnabledIndexingAlerts({
      db,
      now: new Date('2026-12-29T11:00:00Z'),
      baseUrl: 'https://requestindexing.com',
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      readEvaluationContext: async () => ({
        indexedPages: { current: 70, previous: 100 },
      }),
    })
    expect(second.staged).toBe(0)
    expect(await db.select().from(alertDeliveryOutbox).all()).toHaveLength(1)

    // Once coverage recovers, the open incident is resolved.
    const recovered = await evaluateEnabledIndexingAlerts({
      db,
      now: new Date('2026-12-29T12:00:00Z'),
      baseUrl: 'https://requestindexing.com',
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      readEvaluationContext: async () => ({
        indexedPages: { current: 98, previous: 100 },
      }),
    })
    expect(recovered.resolved).toBe(1)
    const incidents = await db.select().from(alertIncidents).all()
    expect(incidents[0]!.resolvedAt).not.toBeNull()
  })

  it('turns on a monthly summary idempotently for a Site and rejects unknown Sites', async () => {
    const t0 = new Date('2026-12-15T10:00:00Z')
    const missing = await enableSiteMonthlySummary(db, { teamId: 1, userId: 1, siteId: 'missing', now: t0 })
    expect(missing._tag).toBe('SiteNotFound')

    const created = await enableSiteMonthlySummary(db, { teamId: 1, userId: 1, siteId: 'site-a', now: t0 })
    expect(created._tag).toBe('Created')
    if (created._tag !== 'Created')
      return
    expect(created.rule.presetId).toBe('monthly-recap')
    expect(created.rule.channels.email).toBe(true)

    const covered = await enableSiteMonthlySummary(db, { teamId: 1, userId: 1, siteId: 'site-a', now: t0 })
    expect(covered._tag).toBe('Covered')
    if (covered._tag !== 'Covered')
      return
    expect(covered.rule.id).toBe(created.rule.id)
  })

  it('delivers a scheduled monthly digest and reuses the stored digest row on replay', async () => {
    const t0 = new Date('2026-12-01T08:00:00Z')
    const created = await enableSiteMonthlySummary(db, { teamId: 1, userId: 1, siteId: 'site-a', now: t0 })
    expect(created._tag).toBe('Created')
    if (created._tag !== 'Created')
      return

    const emailAdapter = vi.fn(async () => ({ externalId: 'monthly-email-1' }))
    const readSiteSnapshot = vi.fn(async () => ({
      diagnostics: { summary: { totalUrls: 50, indexed: 45 }, issues: [] },
      indexing: { trend: [{ date: '2026-11-01', indexed: 40, total: 50 }, { date: '2026-11-30', indexed: 45, total: 50 }] },
      transitions: { transitions: [] },
      sitemaps: { sitemaps: [{ isIndex: false, urlCount: 50, errors: 0, warnings: 0 }], history: [] },
      indexNowReceipts: [],
      googleReceipts: [],
      automaticSending: true,
    }))

    const first = await deliverScheduledMonthlyDigest(created.rule.id, {
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
      readSiteSnapshot,
    })
    expect(first.status).toBe('sent')
    expect(emailAdapter).toHaveBeenCalledTimes(1)
    expect(readSiteSnapshot).toHaveBeenCalledTimes(1)

    // Replaying for the same period reuses the existing digest row and idempotent send lease.
    const replay = await deliverScheduledMonthlyDigest(created.rule.id, {
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
      readSiteSnapshot,
    })
    expect(replay.status).toBe('sent')
    expect(replay.digestId).toBe(first.digestId)
    expect(emailAdapter).toHaveBeenCalledTimes(1)
    expect(readSiteSnapshot).toHaveBeenCalledTimes(1)
    expect(await db.select().from(indexingDigests).all()).toHaveLength(1)
  })
})
