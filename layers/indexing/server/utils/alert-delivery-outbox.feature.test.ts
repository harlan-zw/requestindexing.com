import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { indexingAlertRules, indexingDigests } from '#layers/pro-saas/server/database'
import { alertDeliveryIdentity, combinedAlertDeliveryIdentity, stageAlertDelivery, teamsInAlertEmailCooldown } from './alert-delivery-outbox'
import { claimAlertIncident, resolveAlertIncidents } from './alert-incident-claims'
import { dispatchPendingAlertOutbox } from './deliver-alert-notice'
import { createShareableIndexingDigest, readPublicOrTeamDigest, timingSafeTokenEqual } from './deliver-indexing-digest'

const SECRET = '0123456789abcdef0123456789abcdef'

describe('alert delivery outbox, incident claims, and digest sharing', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof d1Database>

  beforeEach(() => {
    sqlite = migratedSqlite()
    db = d1Database(sqlite)
    seedUser(sqlite, 1, 'owner@example.com')
    seedSite(sqlite, { id: 'site-a', teamId: 1, ownerId: 1, domain: 'alpha.example.com', gscdumpSiteId: 'gsc-a' })
    seedSite(sqlite, { id: 'site-b', teamId: 1, ownerId: 1, domain: 'beta.example.com', gscdumpSiteId: 'gsc-b' })
  })

  it('produces an order-independent combined email identity', async () => {
    const a = await combinedAlertDeliveryIdentity(['alert:1:ep1', 'alert:2:ep2'])
    const b = await combinedAlertDeliveryIdentity(['alert:2:ep2', 'alert:1:ep1'])
    expect(a).toBe(b)
    expect(a).toMatch(/^combined:[a-f0-9]{24}$/)
  })

  it('coalesces multiple pending Team alerts into one combined email and enforces 24h cooldown while letting Slack dispatch immediately', async () => {
    const t0 = new Date('2026-12-29T10:00:00Z')
    await db.insert(indexingAlertRules).values([
      {
        id: 'rule-email-1',
        teamId: 1,
        userId: 1,
        siteId: 'site-a',
        name: 'Coverage drop A',
        presetId: 'indexed-pages-drop',
        kind: 'threshold',
        params: { comparator: 'relative_drop', dropPercent: 0.2 },
        channels: { email: true },
        disabled: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'rule-email-2',
        teamId: 1,
        userId: 1,
        siteId: 'site-b',
        name: 'De-indexing B',
        presetId: 'new-indexing-issues',
        kind: 'threshold',
        params: { threshold: 5 },
        channels: { email: true },
        disabled: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'rule-slack-3',
        teamId: 1,
        userId: 1,
        siteId: 'site-a',
        name: 'Sitemap drop Slack',
        presetId: 'sitemap-drop',
        kind: 'threshold',
        params: {},
        channels: { email: false, slack: true, slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/XXX' },
        disabled: false,
        createdAt: t0,
        updatedAt: t0,
      },
    ])

    const claim1 = await claimAlertIncident(db, { alertId: 'rule-email-1', eventKey: 'ev-1', siteId: 'site-a' }, { now: t0 })
    const claim2 = await claimAlertIncident(db, { alertId: 'rule-email-2', eventKey: 'ev-2', siteId: 'site-b' }, { now: t0 })
    expect(claim1).not.toBeNull()
    expect(claim2).not.toBeNull()

    // Duplicate open claim is refused.
    const dupClaim = await claimAlertIncident(db, { alertId: 'rule-email-1', eventKey: 'ev-1', siteId: 'site-a' }, { now: t0 })
    expect(dupClaim).toBeNull()

    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'indexed-pages-drop',
      sourceEventKey: 'ev-1',
      claim: claim1!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Coverage drop A',
      reason: 'Indexed URLs dropped 25%.',
      siteUrl: 'alpha.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-a/indexing',
    }, { now: t0 })

    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'new-indexing-issues',
      sourceEventKey: 'ev-2',
      claim: claim2!,
      teamId: 1,
      siteId: 'site-b',
      label: 'De-indexing B',
      reason: '7 new pages not indexed.',
      siteUrl: 'beta.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-b/indexing',
    }, { now: t0 })

    const emailAdapter = vi.fn(async () => ({ externalId: 'email-combined-1' }))
    const slackAdapter = vi.fn(async () => ({ externalId: 'slack-1' }))

    const firstSweep = await dispatchPendingAlertOutbox({
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter, slack: slackAdapter },
    })

    expect(firstSweep.dispatched).toBe(2)
    expect(emailAdapter).toHaveBeenCalledTimes(1)
    expect(emailAdapter.mock.calls[0]![0].subject).toContain('2 indexing alerts')
    expect(emailAdapter.mock.calls[0]![0].textBody).toContain('alpha.example.com')
    expect(emailAdapter.mock.calls[0]![0].textBody).toContain('beta.example.com')

    // Team 1 is now in 24h email cooldown.
    const tPlus2h = new Date(t0.getTime() + 2 * 60 * 60 * 1000)
    const cooling = await teamsInAlertEmailCooldown(db, [1], { now: tPlus2h })
    expect(cooling.has(1)).toBe(true)

    // Stage a new email alert AND a new Slack-only alert during cooldown.
    await resolveAlertIncidents(db, { alertId: 'rule-email-1', siteId: 'site-a' }, { now: tPlus2h })
    const claimEmailLater = await claimAlertIncident(db, { alertId: 'rule-email-1', eventKey: 'ev-1', siteId: 'site-a' }, { now: tPlus2h })
    expect(claimEmailLater).not.toBeNull()
    // Reopening after resolution mints a fresh episodeId.
    expect(claimEmailLater!.episodeId).not.toBe(claim1!.episodeId)

    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'indexed-pages-drop',
      sourceEventKey: 'ev-1',
      claim: claimEmailLater!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Coverage drop A',
      reason: 'Indexed URLs dropped 30%.',
      siteUrl: 'alpha.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-a/indexing',
    }, { now: tPlus2h })

    const claimSlack = await claimAlertIncident(db, { alertId: 'rule-slack-3', eventKey: 'ev-slack', siteId: 'site-a' }, { now: tPlus2h })
    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'sitemap-drop',
      sourceEventKey: 'ev-slack',
      claim: claimSlack!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Sitemap drop Slack',
      reason: 'Persisted sitemap drop.',
      siteUrl: 'alpha.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-a/indexing',
    }, { now: tPlus2h })

    const secondSweep = await dispatchPendingAlertOutbox({
      db,
      now: tPlus2h,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter, slack: slackAdapter },
    })

    // Slack dispatches immediately; email-only row is deferred until cooldown expires!
    expect(secondSweep.dispatched).toBe(1)
    expect(secondSweep.deferred).toBe(1)
    expect(slackAdapter).toHaveBeenCalledTimes(1)
    expect(emailAdapter).toHaveBeenCalledTimes(1)

    // After 24h, the deferred email row leaves.
    const tPlus25h = new Date(t0.getTime() + 25 * 60 * 60 * 1000)
    const thirdSweep = await dispatchPendingAlertOutbox({
      db,
      now: tPlus25h,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter, slack: slackAdapter },
    })

    expect(thirdSweep.dispatched).toBe(1)
    expect(emailAdapter).toHaveBeenCalledTimes(2)
  })

  it('verifies share tokens in constant time and hides shareToken from public viewers', async () => {
    expect(await timingSafeTokenEqual('abc123', 'abc123')).toBe(true)
    expect(await timingSafeTokenEqual('abc123', 'abc124')).toBe(false)
    expect(await timingSafeTokenEqual('', 'abc123')).toBe(false)

    const { digest, shareUrl } = await createShareableIndexingDigest({
      db,
      now: new Date('2026-12-29T10:00:00Z'),
      baseUrl: 'https://requestindexing.com',
      readSiteSnapshot: async () => ({
        diagnostics: {
          summary: { totalUrls: 120, indexed: 100 },
          issues: [{ issueType: 'crawled_not_indexed', label: 'Crawled - currently not indexed', count: 20 }],
        },
        indexing: {
          trend: [
            { date: '2026-12-01', indexed: 90, total: 110 },
            { date: '2026-12-28', indexed: 100, total: 120 },
          ],
        },
        transitions: {
          transitions: [
            { url: 'https://alpha.example.com/gone', transitionDate: '2026-12-20', previousVerdict: 'PASS', currentVerdict: 'FAIL', coverageState: 'Crawled - currently not indexed' },
            { url: 'https://alpha.example.com/new', transitionDate: '2026-12-22', previousVerdict: 'FAIL', currentVerdict: 'PASS', coverageState: 'Submitted and indexed' },
          ],
        },
        sitemaps: {
          sitemaps: [{ isIndex: false, urlCount: 120, errors: 0, warnings: 0 }],
          history: [{ date: '2026-12-20', urlCount: 120 }, { date: '2026-12-28', urlCount: 120 }],
        },
        indexNowReceipts: [{ status: 'accepted', httpStatus: 200, submittedAt: '2026-12-25T00:00:00Z' }],
        googleReceipts: [],
        automaticSending: true,
      }),
    }, { teamId: 1, userId: 1, siteId: 'site-a', windowDays: 28 })

    expect(shareUrl).toBe(`https://requestindexing.com/pro/digests/${digest.publicId}?token=${digest.shareToken}`)
    expect(digest.payload.totals.totalIndexed).toBe(100)
    expect(digest.payload.totals.deindexedCount).toBe(1)
    expect(digest.payload.totals.newlyIndexedCount).toBe(1)
    expect(digest.payload.sites[0]!.deindexed[0]!.googleReason).toBe('Crawled - currently not indexed')

    // Missing or wrong token returns null for unauthenticated callers.
    expect(await readPublicOrTeamDigest(db, { idOrPublic: digest.publicId, hasTeamAccess: () => false })).toBeNull()
    expect(await readPublicOrTeamDigest(db, { idOrPublic: digest.publicId, token: 'wrong-token', hasTeamAccess: () => false })).toBeNull()

    // Valid token returns public view without exposing shareToken.
    const publicView = await readPublicOrTeamDigest(db, {
      idOrPublic: digest.publicId,
      token: digest.shareToken,
      hasTeamAccess: () => false,
    })
    expect(publicView).not.toBeNull()
    expect(publicView!.isPublicView).toBe(true)
    expect(publicView!.shareToken).toBeUndefined()

    // Authenticated Team member gets shareToken too.
    const teamView = await readPublicOrTeamDigest(db, {
      idOrPublic: digest.publicId,
      hasTeamAccess: teamId => teamId === 1,
    })
    expect(teamView).not.toBeNull()
    expect(teamView!.isPublicView).toBe(false)
    expect(teamView!.shareToken).toBe(digest.shareToken)

    // Verify stored row exists cleanly.
    const stored = await db.select().from(indexingDigests).all()
    expect(stored).toHaveLength(1)
    expect(alertDeliveryIdentity({ alertId: 'a', episodeId: 'b' })).toBe('alert:a:b')
  })
})
