import type { GscdumpV1OperationResponse } from '@gscdump/sdk/v1'
import type { DatabaseSync } from 'node:sqlite'
import type { EmailChannelPayload } from '#layers/pro-saas/server/utils/notifications/channels'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedSite, seedUser } from '~~/tests/utils/pro-database'
import { alertDeliveryOutbox, alertIncidents, indexingAlertRules, indexingDigests, teamMemberships } from '#layers/pro-saas/server/database'
import { ChannelError } from '#layers/pro-saas/server/utils/notifications/channel-errors'
import { createGscdumpDigestSnapshotReader } from './build-indexing-digest'
import { deliverScheduledMonthlyDigest } from './deliver-indexing-digest'
import { createGscdumpAlertContextReader, evaluateEnabledIndexingAlerts } from './evaluate-indexing-alerts'
import { enableSiteMonthlySummary } from './site-monthly-summary'

const SECRET = '0123456789abcdef0123456789abcdef'

type GscdumpIndexingTrendPointV1 = GscdumpV1OperationResponse<'partner.sites.indexing.get'>['data']['trend'][number]

function makeTrendPoint(date: string, indexedCount: number, totalUrls: number): GscdumpIndexingTrendPointV1 {
  return {
    date,
    totalUrls,
    indexedCount,
    notIndexedCount: totalUrls - indexedCount,
    errorCount: 0,
    indexedPercent: totalUrls > 0 ? Math.round((indexedCount / totalUrls) * 100) : 0,
    issues: { blockedByRobots: 0, noindexDetected: 0, soft404: 0, redirect: 0, notFound: 0, serverError: 0 },
    coverage: { submittedIndexed: indexedCount, crawledNotIndexed: totalUrls - indexedCount, discoveredNotCrawled: 0 },
    signals: { mobilePass: 0, mobileFail: 0, richResultsPass: 0, richResultsFail: 0 },
  }
}

describe('evaluateEnabledIndexingAlerts, gscdump contract readers, monthly summary opt-in, and scheduled digests', () => {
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

  it('reads real gscdump contract shapes and fires new-indexing-issues when 5+ pages leave PASS', async () => {
    const t0 = new Date('2026-12-29T10:00:00Z')
    await db.insert(indexingAlertRules).values({
      id: 'rule-deindex-1',
      teamId: 1,
      userId: 1,
      siteId: 'site-a',
      name: 'De-indexing alert',
      presetId: 'new-indexing-issues',
      kind: 'threshold',
      params: { threshold: 5 },
      channels: { email: true },
      disabled: false,
      createdAt: t0,
      updatedAt: t0,
    })

    const reader = createGscdumpAlertContextReader({
      getIndexing: async () => ({
        trend: [makeTrendPoint('2026-12-27', 100, 110), makeTrendPoint('2026-12-28', 94, 110)],
        summary: {
          totalUrls: 110,
          indexed: 94,
          notIndexed: 16,
          pending: 0,
          indexedPercent: 85,
          oldestCheck: null,
          newestCheck: null,
          change7d: -6,
          change28d: -6,
          signals: { mobilePass: 0, mobileFail: 0, mobileUnspecified: 0, richResultsPass: 0, richResultsFail: 0, richResultTypes: [], crawlingMobile: 0, crawlingDesktop: 0 },
        },
        meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', indexingStatus: 'complete', indexingProgress: 100, sitemapTotal: 110, inspectedCount: 110, noSitemapsSubmitted: false, sitemapsPending: false },
      }),
      getIndexingDiagnostics: async () => ({
        summary: { totalUrls: 110, indexed: 94, indexedPercent: 85 },
        issues: [{ type: 'crawled_not_indexed', label: 'Crawled - currently not indexed', severity: 'warning', count: 16, description: '', fix: '' }],
        meta: { siteUrl: 'https://alpha.example.com' },
      }),
      listIndexingTransitions: async (_siteId, query) => {
        if (query?.field === 'coverageState') {
          return {
            transitions: Array.from({ length: 6 }, (_, i) => ({
              url: `https://alpha.example.com/page-${i + 1}`,
              field: 'coverageState' as const,
              fromValue: 'Submitted and indexed',
              toValue: 'Crawled - currently not indexed',
              changedAfter: '2026-12-25T00:00:00.000Z',
              changedBefore: '2026-12-28T00:00:00.000Z',
              detectedAt: '2026-12-28T01:00:00.000Z',
              observationGapDays: 3,
            })),
            observationWindow: { _tag: 'sampled' as const, gapDaysMedian: 3, gapDaysP90: 3, sampleSize: 6 },
            pagination: { total: 6, limit: 500, offset: 0, hasMore: false },
            meta: { siteUrl: 'https://alpha.example.com', startDate: query.startDate ?? '', endDate: query.endDate ?? '' },
          }
        }
        return {
          transitions: Array.from({ length: 6 }, (_, i) => ({
            url: `https://alpha.example.com/page-${i + 1}`,
            field: 'indexStatus' as const,
            fromValue: 'PASS',
            toValue: 'FAIL',
            changedAfter: '2026-12-25T00:00:00.000Z',
            changedBefore: '2026-12-28T00:00:00.000Z',
            detectedAt: '2026-12-28T01:00:00.000Z',
            observationGapDays: 3,
          })),
          observationWindow: { _tag: 'sampled' as const, gapDaysMedian: 3, gapDaysP90: 3, sampleSize: 6 },
          pagination: { total: 6, limit: 500, offset: 0, hasMore: false },
          meta: { siteUrl: 'https://alpha.example.com', startDate: query?.startDate ?? '', endDate: query?.endDate ?? '' },
        }
      },
      getSitemaps: async () => ({
        sitemaps: [],
        history: [],
        perSitemapHistory: {},
        meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', sitemapScope: { excludedCount: 0, duplicateCount: 0 } },
        generation: null,
      }),
    }, { now: () => t0 })

    const report = await evaluateEnabledIndexingAlerts({
      db,
      now: t0,
      baseUrl: 'https://requestindexing.com',
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      readEvaluationContext: reader,
    })

    expect(report.staged).toBe(1)
    const stagedRows = await db.select().from(alertDeliveryOutbox).all()
    expect(stagedRows).toHaveLength(1)
    expect(stagedRows[0]!.payload.reason).toContain('6 new pages not indexed')
    expect(stagedRows[0]!.payload.evidence?.some(item => item.label === 'Crawled - currently not indexed')).toBe(true)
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

  it('scopes monthly digest data strictly to the labeled calendar month, falls back when creator left the Team, and retries transient failures', async () => {
    // Seed a second user who created the monthly summary rule, then gets removed from Team 1.
    seedUser(sqlite, 2, 'former-member@example.com')
    await db.insert(teamMemberships).values({ teamId: 1, userId: 2, role: 'editor' })

    const tDec28 = new Date('2026-12-28T17:00:00Z')
    await db.insert(indexingAlertRules).values({
      id: 'rule-monthly-nov',
      teamId: 1,
      userId: 2,
      siteId: 'site-a',
      name: 'Monthly summary',
      presetId: 'monthly-recap',
      kind: 'cadence',
      params: { cadence: 'monthly', dayOfMonth: 28, hourUtc: 17 },
      channels: { email: true },
      disabled: false,
      nextSendAt: tDec28,
      createdAt: tDec28,
      updatedAt: tDec28,
    })

    // Remove user 2 from Team 1 before the monthly digest runs.
    await db.delete(teamMemberships).where(eq(teamMemberships.userId, 2))

    const snapshotReader = createGscdumpDigestSnapshotReader({
      getIndexing: async () => ({
        trend: [
          makeTrendPoint('2026-11-01', 40, 50),
          makeTrendPoint('2026-11-30', 48, 55),
          // December point must NOT bleed into November 2026 digest!
          makeTrendPoint('2026-12-27', 90, 100),
        ],
        summary: {
          totalUrls: 100,
          indexed: 90,
          notIndexed: 10,
          pending: 0,
          indexedPercent: 90,
          oldestCheck: null,
          newestCheck: null,
          change7d: 5,
          change28d: 42,
          signals: { mobilePass: 0, mobileFail: 0, mobileUnspecified: 0, richResultsPass: 0, richResultsFail: 0, richResultTypes: [], crawlingMobile: 0, crawlingDesktop: 0 },
        },
        meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', indexingStatus: 'complete', indexingProgress: 100, sitemapTotal: 100, inspectedCount: 100, noSitemapsSubmitted: false, sitemapsPending: false },
      }),
      getIndexingDiagnostics: async () => ({
        summary: { totalUrls: 100, indexed: 90, indexedPercent: 90 },
        issues: [{ type: 'crawled_not_indexed', label: 'Crawled - currently not indexed', severity: 'warning', count: 10, description: '', fix: '' }],
        meta: { siteUrl: 'https://alpha.example.com' },
      }),
      listIndexingTransitions: async (_siteId, query) => {
        if (query?.field === 'coverageState') {
          return {
            transitions: [],
            observationWindow: { _tag: 'empty' as const, gapDaysMedian: null, gapDaysP90: null, sampleSize: 0 },
            pagination: { total: 0, limit: 500, offset: 0, hasMore: false },
            meta: { siteUrl: 'https://alpha.example.com', startDate: query.startDate ?? '', endDate: query.endDate ?? '' },
          }
        }
        return {
          transitions: [
            {
              url: 'https://alpha.example.com/nov-indexed',
              field: 'indexStatus' as const,
              fromValue: 'FAIL',
              toValue: 'PASS',
              changedAfter: '2026-11-10T00:00:00.000Z',
              changedBefore: '2026-11-12T00:00:00.000Z',
              detectedAt: '2026-11-12T01:00:00.000Z',
              observationGapDays: 2,
            },
            // December transition must be excluded from November digest!
            {
              url: 'https://alpha.example.com/dec-dropped',
              field: 'indexStatus' as const,
              fromValue: 'PASS',
              toValue: 'FAIL',
              changedAfter: '2026-12-10T00:00:00.000Z',
              changedBefore: '2026-12-12T00:00:00.000Z',
              detectedAt: '2026-12-12T01:00:00.000Z',
              observationGapDays: 2,
            },
          ],
          observationWindow: { _tag: 'sampled' as const, gapDaysMedian: 2, gapDaysP90: 2, sampleSize: 2 },
          pagination: { total: 2, limit: 500, offset: 0, hasMore: false },
          meta: { siteUrl: 'https://alpha.example.com', startDate: query?.startDate ?? '', endDate: query?.endDate ?? '' },
        }
      },
      getSitemaps: async () => ({
        sitemaps: [{ path: 'https://alpha.example.com/sitemap.xml', isIndex: false, urlCount: 55, errors: 0, warnings: 0, contentHash: null, lastDownloaded: null, lastError: null, isPending: false, fetchedAt: 0 }],
        history: [{ date: '2026-11-15', urlCount: 55, errors: 0, warnings: 0, urlDelta: 0 }],
        perSitemapHistory: {},
        meta: { siteUrl: 'https://alpha.example.com', syncStatus: 'complete', sitemapScope: { excludedCount: 0, duplicateCount: 0 } },
        generation: null,
      }),
      listIndexNowSubmissions: async () => ({
        submissionReceipts: [
          { _tag: 'accepted' as const, id: 'nov-1', trigger: 'automatic' as const, urls: ['https://alpha.example.com/a'], httpStatus: 200 as const, reason: null, retryAt: null, createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z', attempts: 1 },
          // December receipt must be excluded from November digest!
          { _tag: 'accepted' as const, id: 'dec-1', trigger: 'automatic' as const, urls: ['https://alpha.example.com/b'], httpStatus: 200 as const, reason: null, retryAt: null, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', attempts: 1 },
        ],
        pagination: { total: 2, limit: 100, offset: 0, hasMore: false },
        meta: { siteUrl: 'https://alpha.example.com' },
      }),
      listGoogleSubmissions: async () => ({
        submissionReceipts: [],
        pagination: { total: 0, limit: 100, offset: 0, hasMore: false },
        meta: { siteUrl: 'https://alpha.example.com' },
      }),
      getIndexNowConnection: async () => ({
        _tag: 'connected' as const,
        host: 'alpha.example.com',
        keyLocation: 'https://alpha.example.com/key.txt',
        verifiedAt: '2026-11-01T00:00:00.000Z',
        automaticSending: { _tag: 'on' as const, since: '2026-11-01T00:00:00.000Z', lastCheck: null },
      }),
    }, { now: () => tDec28 })

    let failEmail = true
    const emailAdapter = vi.fn(async (_payload: EmailChannelPayload) => {
      if (failEmail)
        throw new ChannelError({ kind: 'retryable', code: 'http-5xx', message: 'Transient 503' })
      return { externalId: 'monthly-email-ok' }
    })

    // First attempt hits transient 503 -> must schedule short retry (1h), NOT skip to next month.
    const failedAttempt = await deliverScheduledMonthlyDigest('rule-monthly-nov', {
      db,
      now: tDec28,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
      readSiteSnapshot: snapshotReader,
    })
    expect(failedAttempt.status).toBe('failed')
    const ruleAfterFail = await db.select().from(indexingAlertRules).where(eq(indexingAlertRules.id, 'rule-monthly-nov')).get()
    expect(ruleAfterFail?.nextSendAt?.getTime()).toBe(tDec28.getTime() + 60 * 60 * 1000)

    // Retry 1 hour later succeeds, reuses stored digest row, and sends to Team owner (not removed user 2).
    failEmail = false
    const tRetry = new Date(tDec28.getTime() + 60 * 60 * 1000)
    const sentAttempt = await deliverScheduledMonthlyDigest('rule-monthly-nov', {
      db,
      now: tRetry,
      baseUrl: 'https://requestindexing.com',
      signingSecret: SECRET,
      rollout: { flags: { alerts: 'live', reports: 'live', lifecycle: 'live' } },
      adapters: { email: emailAdapter },
      readSiteSnapshot: snapshotReader,
    })
    expect(sentAttempt.status).toBe('sent')
    expect(sentAttempt.digestId).toBe(failedAttempt.digestId)
    expect(emailAdapter.mock.calls.at(-1)![0].to).toBe('owner@example.com')

    // Stored November 2026 digest strictly reflects November 1..30 (48/55 indexed, +8 delta, 1 newly indexed, 0 de-indexed, 1 IndexNow receipt).
    const stored = await db.select().from(indexingDigests).all()
    expect(stored).toHaveLength(1)
    expect(stored[0]!.period).toBe('2026-11')
    expect(stored[0]!.payload.totals.totalIndexed).toBe(48)
    expect(stored[0]!.payload.totals.totalInspected).toBe(55)
    expect(stored[0]!.payload.totals.indexedDelta).toBe(8)
    expect(stored[0]!.payload.totals.newlyIndexedCount).toBe(1)
    expect(stored[0]!.payload.totals.deindexedCount).toBe(0)
    expect(stored[0]!.payload.totals.submissionsIndexNowAccepted).toBe(1)
  })
})
