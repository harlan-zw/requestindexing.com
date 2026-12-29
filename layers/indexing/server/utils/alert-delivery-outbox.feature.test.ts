import type { DatabaseSync } from 'node:sqlite'
import type { EmailChannelPayload, SlackChannelPayload } from '#layers/pro-saas/server/utils/notifications/channels'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { alertDeliveryOutbox, indexingAlertRules, indexingDigests } from '#layers/pro-saas/server/database'
import { ChannelError } from '#layers/pro-saas/server/utils/notifications/channel-errors'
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

  it('retries a transient delivery failure across two sweeps without cancelling the outbox row', async () => {
    const t0 = new Date('2026-12-29T10:00:00Z')
    await db.insert(indexingAlertRules).values({
      id: 'rule-retry-1',
      teamId: 1,
      userId: 1,
      siteId: 'site-a',
      name: 'Coverage drop retry',
      presetId: 'indexed-pages-drop',
      kind: 'threshold',
      params: { comparator: 'relative_drop', dropPercent: 0.2 },
      channels: { email: true },
      disabled: false,
      createdAt: t0,
      updatedAt: t0,
    })

    const claim = await claimAlertIncident(db, { alertId: 'rule-retry-1', eventKey: 'ev-retry', siteId: 'site-a' }, { now: t0 })
    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'indexed-pages-drop',
      sourceEventKey: 'ev-retry',
      claim: claim!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Coverage drop retry',
      reason: 'Indexed URLs dropped 25%.',
      siteUrl: 'alpha.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-a/indexing',
    }, { now: t0 })

    let failEmail = true
    const flakyEmail = vi.fn(async (_payload: EmailChannelPayload) => {
      if (failEmail)
        throw new ChannelError({ kind: 'retryable', code: 'http-5xx', message: 'Upstream 503' })
      return { externalId: 'email-ok-2' }
    })

    const firstSweep = await dispatchPendingAlertOutbox({
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: flakyEmail },
    })
    expect(firstSweep).toMatchObject({ cancelled: 0, dispatched: 0, failed: 1 })
    const callsAfterFirstSweep = flakyEmail.mock.calls.length

    // Even if alert evaluation re-runs while the incident is `failed` and the outbox
    // row is `pending` (rotating `claimToken`), `stageAlertDelivery` re-attaches the
    // new token so the next sweep retries instead of cancelling the pending row.
    const tReeval = new Date(t0.getTime() + 5 * 60 * 1000)
    const reclaimed = await claimAlertIncident(db, { alertId: 'rule-retry-1', eventKey: 'ev-retry', siteId: 'site-a' }, { now: tReeval })
    expect(reclaimed).not.toBeNull()
    expect(reclaimed!.episodeId).toBe(claim!.episodeId)
    expect(reclaimed!.claimToken).not.toBe(claim!.claimToken)
    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'indexed-pages-drop',
      sourceEventKey: 'ev-retry',
      claim: reclaimed!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Coverage drop retry',
      reason: 'Indexed URLs dropped 25%.',
      siteUrl: 'alpha.example.com',
      link: 'https://requestindexing.com/pro/dashboard/sites/s_site-a/indexing',
    }, { now: tReeval })

    // Second sweep after retry backoff must retry (not cancel!) and succeed.
    failEmail = false
    const tRetry = new Date(t0.getTime() + 10 * 60 * 1000)
    const secondSweep = await dispatchPendingAlertOutbox({
      db,
      now: tRetry,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: flakyEmail },
    })
    expect(secondSweep).toMatchObject({ cancelled: 0, dispatched: 1, failed: 0 })
    expect(flakyEmail.mock.calls.length).toBeGreaterThan(callsAfterFirstSweep)
  })

  it('coalesces pending Team alerts into one email, enforces 24h cooldown, and preserves email on dual-channel rules during cooldown', async () => {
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
        id: 'rule-dual-3',
        teamId: 1,
        userId: 1,
        siteId: 'site-a',
        name: 'Sitemap drop Email+Slack',
        presetId: 'sitemap-drop',
        kind: 'threshold',
        params: {},
        channels: { email: true, slack: true, slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/XXX' },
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

    const emailAdapter = vi.fn(async (_payload: EmailChannelPayload) => ({ externalId: 'email-combined-1' }))
    const slackAdapter = vi.fn(async (_payload: SlackChannelPayload) => ({ externalId: 'slack-1' }))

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

    // Stage an email-only alert AND a dual-channel (email + Slack) alert during cooldown.
    await resolveAlertIncidents(db, { alertId: 'rule-email-1', siteId: 'site-a' }, { now: tPlus2h })
    const claimEmailLater = await claimAlertIncident(db, { alertId: 'rule-email-1', eventKey: 'ev-1', siteId: 'site-a' }, { now: tPlus2h })
    expect(claimEmailLater).not.toBeNull()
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

    const claimDual = await claimAlertIncident(db, { alertId: 'rule-dual-3', eventKey: 'ev-dual', siteId: 'site-a' }, { now: tPlus2h })
    await stageAlertDelivery(db, {
      deliveryPhase: 'live',
      presetId: 'sitemap-drop',
      sourceEventKey: 'ev-dual',
      claim: claimDual!,
      teamId: 1,
      siteId: 'site-a',
      label: 'Sitemap drop Email+Slack',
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

    // Slack dispatches immediately for the dual-channel rule, while BOTH email legs stay pending.
    expect(secondSweep.dispatched).toBe(1)
    expect(secondSweep.deferred).toBe(2)
    expect(slackAdapter).toHaveBeenCalledTimes(1)
    expect(emailAdapter).toHaveBeenCalledTimes(1)

    // The dual-channel row stays pending with realtimeDispatchedAt set and emailSentAt still null (no cooldown extension).
    const dualRow = await db.select()
      .from(alertDeliveryOutbox)
      .where(eq(alertDeliveryOutbox.alertId, 'rule-dual-3'))
      .get()
    expect(dualRow?.state).toBe('pending')
    expect(dualRow?.realtimeDispatchedAt).not.toBeNull()
    expect(dualRow?.emailSentAt).toBeNull()

    // Another sweep while still in cooldown does NOT double-send Slack!
    const tPlus4h = new Date(t0.getTime() + 4 * 60 * 60 * 1000)
    const midSweep = await dispatchPendingAlertOutbox({
      db,
      now: tPlus4h,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter, slack: slackAdapter },
    })
    expect(midSweep).toMatchObject({ dispatched: 0, deferred: 2 })
    expect(slackAdapter).toHaveBeenCalledTimes(1)

    // After 24h from t0 (not extended by tPlus2h!), BOTH deferred alerts coalesce into one combined email and Slack is NOT re-sent.
    const tPlus25h = new Date(t0.getTime() + 25 * 60 * 60 * 1000)
    const thirdSweep = await dispatchPendingAlertOutbox({
      db,
      now: tPlus25h,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter, slack: slackAdapter },
    })

    expect(thirdSweep.dispatched).toBe(2)
    expect(emailAdapter).toHaveBeenCalledTimes(2)
    expect(emailAdapter.mock.calls[1]![0].subject).toContain('2 indexing alerts')
    expect(emailAdapter.mock.calls[1]![0].textBody).toContain('Sitemap drop Email+Slack')
    expect(slackAdapter).toHaveBeenCalledTimes(1)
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
          summary: { totalUrls: 120, indexed: 100, indexedPercent: 83 },
          issues: [{
            type: 'crawled_not_indexed',
            label: 'Crawled - currently not indexed',
            severity: 'warning',
            count: 20,
            description: 'Google crawled the page but did not index it.',
            fix: 'Improve page content and internal linking.',
          }],
          meta: { siteUrl: 'https://alpha.example.com' },
        },
        indexing: {
          trend: [
            {
              date: '2026-12-02',
              totalUrls: 110,
              indexedCount: 90,
              notIndexedCount: 20,
              errorCount: 0,
              indexedPercent: 82,
              issues: { blockedByRobots: 0, noindexDetected: 0, soft404: 0, redirect: 0, notFound: 0, serverError: 0 },
              coverage: { submittedIndexed: 90, crawledNotIndexed: 20, discoveredNotCrawled: 0 },
              signals: { mobilePass: 0, mobileFail: 0, richResultsPass: 0, richResultsFail: 0 },
            },
            {
              date: '2026-12-28',
              totalUrls: 120,
              indexedCount: 100,
              notIndexedCount: 20,
              errorCount: 0,
              indexedPercent: 83,
              issues: { blockedByRobots: 0, noindexDetected: 0, soft404: 0, redirect: 0, notFound: 0, serverError: 0 },
              coverage: { submittedIndexed: 100, crawledNotIndexed: 20, discoveredNotCrawled: 0 },
              signals: { mobilePass: 0, mobileFail: 0, richResultsPass: 0, richResultsFail: 0 },
            },
          ],
          summary: {
            totalUrls: 120,
            indexed: 100,
            notIndexed: 20,
            pending: 0,
            indexedPercent: 83,
            oldestCheck: null,
            newestCheck: null,
            change7d: 2,
            change28d: 10,
            signals: { mobilePass: 0, mobileFail: 0, mobileUnspecified: 0, richResultsPass: 0, richResultsFail: 0, richResultTypes: [], crawlingMobile: 0, crawlingDesktop: 0 },
          },
          meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', indexingStatus: 'complete', indexingProgress: 100, sitemapTotal: 120, inspectedCount: 120, noSitemapsSubmitted: false, sitemapsPending: false },
        },
        transitions: {
          transitions: [
            {
              url: 'https://alpha.example.com/gone',
              field: 'indexStatus',
              fromValue: 'PASS',
              toValue: 'FAIL',
              changedAfter: '2026-12-18T00:00:00.000Z',
              changedBefore: '2026-12-20T00:00:00.000Z',
              detectedAt: '2026-12-20T01:00:00.000Z',
              observationGapDays: 2,
            },
            {
              url: 'https://alpha.example.com/new',
              field: 'indexStatus',
              fromValue: 'FAIL',
              toValue: 'PASS',
              changedAfter: '2026-12-20T00:00:00.000Z',
              changedBefore: '2026-12-22T00:00:00.000Z',
              detectedAt: '2026-12-22T01:00:00.000Z',
              observationGapDays: 2,
            },
          ],
          observationWindow: { _tag: 'sampled', gapDaysMedian: 2, gapDaysP90: 2, sampleSize: 2 },
          pagination: { total: 2, limit: 500, offset: 0, hasMore: false },
          meta: { siteUrl: 'https://alpha.example.com', startDate: '2026-12-02', endDate: '2026-12-29' },
        },
        coverageTransitions: {
          transitions: [
            {
              url: 'https://alpha.example.com/gone',
              field: 'coverageState',
              fromValue: 'Submitted and indexed',
              toValue: 'Crawled - currently not indexed',
              changedAfter: '2026-12-18T00:00:00.000Z',
              changedBefore: '2026-12-20T00:00:00.000Z',
              detectedAt: '2026-12-20T01:00:00.000Z',
              observationGapDays: 2,
            },
          ],
          observationWindow: { _tag: 'sampled', gapDaysMedian: 2, gapDaysP90: 2, sampleSize: 1 },
          pagination: { total: 1, limit: 500, offset: 0, hasMore: false },
          meta: { siteUrl: 'https://alpha.example.com', startDate: '2026-12-02', endDate: '2026-12-29' },
        },
        sitemaps: {
          sitemaps: [{ path: 'https://alpha.example.com/sitemap.xml', isIndex: false, urlCount: 120, errors: 0, warnings: 0, contentHash: null, lastDownloaded: null, lastError: null, isPending: false, fetchedAt: 0 }],
          history: [
            { date: '2026-12-20', urlCount: 120, errors: 0, warnings: 0, urlDelta: 0 },
            { date: '2026-12-28', urlCount: 120, errors: 0, warnings: 0, urlDelta: 0 },
          ],
          perSitemapHistory: {},
          meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', sitemapScope: { excludedCount: 0, duplicateCount: 0 } },
          generation: null,
        },
        indexNowReceipts: [
          {
            _tag: 'accepted',
            id: 'rcpt-1',
            trigger: 'automatic',
            urls: ['https://alpha.example.com/new'],
            httpStatus: 200,
            reason: null,
            retryAt: null,
            createdAt: '2026-12-25T00:00:00.000Z',
            updatedAt: '2026-12-25T00:00:00.000Z',
            attempts: 1,
          },
          {
            _tag: 'pending',
            id: 'rcpt-2',
            trigger: 'manual',
            urls: ['https://alpha.example.com/pending'],
            httpStatus: 202,
            reason: 'key-validation-pending',
            retryAt: null,
            createdAt: '2026-12-26T00:00:00.000Z',
            updatedAt: '2026-12-26T00:00:00.000Z',
            attempts: 1,
          },
        ],
        googleReceipts: [],
        indexNowConnection: {
          _tag: 'connected',
          host: 'alpha.example.com',
          keyLocation: 'https://alpha.example.com/key.txt',
          verifiedAt: '2026-12-01T00:00:00.000Z',
          automaticSending: { _tag: 'on', since: '2026-12-01T00:00:00.000Z', lastCheck: null },
        },
      }),
    }, { teamId: 1, userId: 1, siteId: 'site-a', windowDays: 28 })

    expect(shareUrl).toBe(`https://requestindexing.com/pro/digests/${digest.publicId}?token=${digest.shareToken}`)
    expect(digest.payload.totals.totalIndexed).toBe(100)
    expect(digest.payload.totals.indexedDelta).toBe(10)
    expect(digest.payload.totals.deindexedCount).toBe(1)
    expect(digest.payload.totals.newlyIndexedCount).toBe(1)
    expect(digest.payload.totals.submissionsIndexNowAccepted).toBe(1)
    expect(digest.payload.sites[0]!.submissions.automaticSending).toBe(true)
    expect(digest.payload.sites[0]!.topIssues[0]!.issueType).toBe('crawled_not_indexed')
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

    const stored = await db.select().from(indexingDigests).all()
    expect(stored).toHaveLength(1)
    expect(alertDeliveryIdentity({ alertId: 'a', episodeId: 'b' })).toBe('alert:a:b')
  })
})
