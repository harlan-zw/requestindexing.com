import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { logger } from '~~/shared/server/logger'
import { sites, teams, users } from '#layers/pro-saas/server/database'
import { GSC_CONNECTION_LOST_COOLDOWN_MS, GSC_CONNECTION_LOST_THRESHOLD_MS } from '../../shared/utils/gsc-connection-lost'
import { unreportedGscdumpLink } from '../utils/gscdump-site-access'
import { reconcileGscdumpOnboardingForUser } from '../utils/reconcile-gscdump-onboarding'
import { notRefused } from '../utils/site-registration-refusal'
import { syncUserGscdumpTeams } from '../utils/sync-user-gscdump-teams'

/**
 * Users reconciled per run. Each one costs a lifecycle read, a team sync, an
 * available-sites read and a registration per matching property, all on the
 * one partner key. Ten keeps a run inside the tightest per-minute limits
 * (`partner.users.sites.create` at 20, `partner.users.sites.available.list`
 * at 30) even when every call lands in the same minute.
 */
const USERS_PER_RUN = 10

/** Already-linked users checked for Search Console auth health per hourly run. */
const AUTH_SWEEP_USERS_PER_RUN = 10

const AUTH_HEALTH_CURSOR_KEY = 'auth-health-cursor-v1'

const authHealthCursor = z.object({
  afterUserId: z.number().int().nonnegative().default(0),
})

const rolloutPayload = z.object({
  repairPersonalTeams: z.boolean().optional(),
  afterUserId: z.number().int().nonnegative().default(0),
})

type ReconcileTaskResult
  = | { usersProcessed: number, nextAfterUserId: number | null }
    | {
      usersProcessed: number
      usersFailed: number
      attemptedSites: number
      linkedSites: number
      authSweepProcessed: number
      authSweepFailed: number
    }

const repairProgress = z.discriminatedUnion('_tag', [
  z.object({ _tag: z.literal('Pending'), afterUserId: z.number().int().nonnegative(), retryUserIds: z.array(z.number().int().positive()).default([]) }),
  z.object({ _tag: z.literal('Complete'), retryUserIds: z.array(z.number().int().positive()).default([]) }),
])

async function repairPersonalTeamBatch(
  db: ReturnType<typeof useDrizzle>,
  afterUserId: number,
  onFailure?: (userId: number, error: unknown) => void,
) {
  const rows = await db.selectDistinct({ userId: users.userId, gscdumpUserId: users.gscdumpUserId })
    .from(users)
    .innerJoin(teams, and(eq(teams.ownerId, users.userId), eq(teams.personalTeam, true)))
    .where(and(isNotNull(users.gscdumpUserId), gt(users.userId, afterUserId)))
    .orderBy(users.userId)
    .limit(USERS_PER_RUN)
    .all()
  for (const row of rows) {
    await syncUserGscdumpTeams(undefined, {
      userId: row.userId,
      gscdumpUserId: row.gscdumpUserId!,
      mode: 'personal-team-repair',
    }).catch((error: unknown) => {
      if (!onFailure)
        throw error
      onFailure(row.userId, error)
    })
  }
  return {
    usersProcessed: rows.length,
    nextAfterUserId: rows.length === USERS_PER_RUN ? rows.at(-1)!.userId : null,
  }
}

async function advancePersonalTeamRepair(db: ReturnType<typeof useDrizzle>) {
  // This mount uses persistent KV, separate from the expiring cache driver.
  const storage = useStorage('gscdump-rollout')
  const key = 'personal-teams-v1'
  const saved = await storage.getItem(key)
  const progress = repairProgress.parse(saved ?? { _tag: 'Pending', afterUserId: 0 })
  if (progress._tag === 'Complete' && progress.retryUserIds.length === 0)
    return
  // Rotate retries independently of the scan, including after it completes.
  // Read the current identity so an old failure cannot restore an obsolete Team.
  const retryUserIds = progress.retryUserIds.slice(USERS_PER_RUN)
  const recordFailure = (userId: number, error: unknown) => {
    retryUserIds.push(userId)
    logger.error('[gscdump reconcile task] Personal Team owner queued for retry:', userId, error)
  }
  const retryIds = progress.retryUserIds.slice(0, USERS_PER_RUN)
  if (retryIds.length) {
    const rows = await db.select({ userId: users.userId, gscdumpUserId: users.gscdumpUserId })
      .from(users)
      .where(inArray(users.userId, retryIds))
      .all()
    for (const row of rows) {
      // Deleted or disconnected owners no longer need this rollout repair.
      if (!row.gscdumpUserId)
        continue
      await syncUserGscdumpTeams(undefined, {
        userId: row.userId,
        gscdumpUserId: row.gscdumpUserId,
        mode: 'personal-team-repair',
      }).catch((error: unknown) => recordFailure(row.userId, error))
    }
  }
  const batch = progress._tag === 'Pending'
    ? await repairPersonalTeamBatch(db, progress.afterUserId, recordFailure)
    : { nextAfterUserId: null }
  // Save failed owners and the cursor together. A failed write or interrupted
  // run replays idempotent lookups without skipping an unrecorded failure.
  await storage.setItem(key, batch.nextAfterUserId === null
    ? { _tag: 'Complete', retryUserIds }
    : { _tag: 'Pending', afterUserId: batch.nextAfterUserId, retryUserIds })
}

async function sweepLinkedAuthHealth(
  db: ReturnType<typeof useDrizzle>,
  processedUserIds: Set<number>,
  now: Date,
): Promise<{ authSweepProcessed: number, authSweepFailed: number }> {
  const storage = useStorage('gscdump-rollout')
  const thresholdCutoff = new Date(now.getTime() - GSC_CONNECTION_LOST_THRESHOLD_MS)
  const cooldownCutoff = new Date(now.getTime() - GSC_CONNECTION_LOST_COOLDOWN_MS)

  // Prioritize users whose auth failure has already crossed 24 hours and is
  // eligible to notify, so dark accounts never wait for a full cursor rotation.
  const dueRows = await db.select({
    userId: users.userId,
    gscdumpUserId: users.gscdumpUserId,
  })
    .from(users)
    .where(and(
      isNotNull(users.gscdumpUserId),
      isNotNull(users.gscAuthFailingSince),
      lte(users.gscAuthFailingSince, thresholdCutoff),
      or(
        isNull(users.gscConnectionLostNotifiedAt),
        and(
          lt(users.gscConnectionLostNotifiedAt, users.gscAuthFailingSince),
          lte(users.gscConnectionLostNotifiedAt, cooldownCutoff),
        ),
      ),
      processedUserIds.size ? notInArray(users.userId, [...processedUserIds]) : undefined,
    ))
    .orderBy(asc(users.gscAuthFailingSince), asc(users.userId))
    .limit(AUTH_SWEEP_USERS_PER_RUN)
    .all()

  const candidates = [...dueRows]
  const seenIds = new Set<number>([...processedUserIds, ...dueRows.map(row => row.userId)])
  const remaining = AUTH_SWEEP_USERS_PER_RUN - candidates.length

  let nextAfterUserId: number | null = null
  if (remaining > 0) {
    const saved = await storage.getItem(AUTH_HEALTH_CURSOR_KEY).catch((error: unknown) => {
      logger.error('[gscdump reconcile task] auth-health cursor read failed:', error)
      return null
    })
    const parsed = authHealthCursor.safeParse(saved)
    const afterUserId = parsed.success ? parsed.data.afterUserId : 0

    const fetchPage = (after: number) => db.select({
      userId: users.userId,
      gscdumpUserId: users.gscdumpUserId,
    })
      .from(users)
      .where(and(
        isNotNull(users.gscdumpUserId),
        gt(users.userId, after),
        seenIds.size ? notInArray(users.userId, [...seenIds]) : undefined,
      ))
      .orderBy(asc(users.userId))
      .limit(remaining)
      .all()

    let page = await fetchPage(afterUserId)
    if (page.length === 0 && afterUserId > 0)
      page = await fetchPage(0)

    candidates.push(...page)
    nextAfterUserId = page.length === remaining ? page.at(-1)!.userId : 0
  }

  let authSweepFailed = 0
  for (const row of candidates) {
    if (!row.gscdumpUserId)
      continue
    const ok = await reconcileGscdumpOnboardingForUser({
      userId: row.userId,
      gscdumpUserId: row.gscdumpUserId,
      authHealthOnly: true,
      waitForReady: false,
      now,
    }).then(() => true).catch((error: unknown) => {
      logger.error('[gscdump reconcile task] auth-health check failed:', row.userId, row.gscdumpUserId, error)
      return false
    })
    if (!ok)
      authSweepFailed++
  }

  if (nextAfterUserId !== null) {
    await storage.setItem(AUTH_HEALTH_CURSOR_KEY, { afterUserId: nextAfterUserId }).catch((error: unknown) => {
      logger.error('[gscdump reconcile task] auth-health cursor save failed:', error)
    })
  }

  return { authSweepProcessed: candidates.length, authSweepFailed }
}

// Scheduled hourly in `nuxt.config.ts`. A site stays unlinked when its Search
// Console property is verified after the site was added, or when gscdump could
// not read the grant at the time. Neither sends this app a signal it would act
// on, so without this run the site waits until the user reconnects Google.
export default defineTask<ReconcileTaskResult>({
  meta: {
    name: 'reconcile-gscdump-onboarding',
    description: 'Link unlinked team sites, relink unreadable sites, and sweep already-linked users for Search Console auth health.',
  },
  async run({ payload }: { payload?: unknown } = {}) {
    const db = useDrizzle()
    const rollout = rolloutPayload.parse(payload ?? {})
    // Retain the explicit batch interface for operator-directed repair passes.
    if (rollout.repairPersonalTeams) {
      return { result: await repairPersonalTeamBatch(db, rollout.afterUserId) }
    }
    const now = new Date()
    // A recovered account stays selected until its full writable-Team repair
    // succeeds. Otherwise select users with an unlinked Site on their current
    // Team, or a linked Site gscdump has not reported on. Random order keeps
    // a user whose property never verifies from starving the rest of the batch.
    const rows = await db.selectDistinct({
      userId: users.userId,
      gscdumpUserId: users.gscdumpUserId,
      gscdumpRecoveryLinkReconcileUserId: users.gscdumpRecoveryLinkReconcileUserId,
    })
      .from(users)
      .leftJoin(sites, eq(sites.teamId, users.currentTeamId))
      .where(and(
        isNotNull(users.gscdumpUserId),
        or(
          isNotNull(users.gscdumpRecoveryLinkReconcileUserId),
          and(
            isNotNull(sites.id),
            // A refused Site waits for its user, so it alone never selects them.
            or(and(isNull(sites.gscdumpSiteId), notRefused()), unreportedGscdumpLink()),
          ),
        ),
      ))
      .orderBy(sql`random()`)
      .limit(USERS_PER_RUN)
      .all()

    let usersFailed = 0
    let attemptedSites = 0
    let linkedSites = 0
    const processedUserIds = new Set<number>()

    // One user at a time, so a run never bursts past the per-minute limits.
    for (const row of rows) {
      if (!row.gscdumpUserId)
        continue
      processedUserIds.add(row.userId)
      const result = await reconcileGscdumpOnboardingForUser({
        userId: row.userId,
        gscdumpUserId: row.gscdumpUserId,
        waitForReady: false,
        now,
        ...(row.gscdumpRecoveryLinkReconcileUserId === row.gscdumpUserId && { linkScope: 'all' }),
      }).catch((error: unknown) => {
        // One user's failure (a 429, an engine error) must not stop the batch.
        // The next run picks them again, since the site is still unlinked.
        logger.error('[gscdump reconcile task] user not reconciled:', row.userId, row.gscdumpUserId, error)
        return null
      })
      if (!result) {
        usersFailed++
        continue
      }
      attemptedSites += result.attemptedSites
      linkedSites += result.linkedSites
    }

    const authSweep = await sweepLinkedAuthHealth(db, processedUserIds, now).catch((error: unknown) => {
      logger.error('[gscdump reconcile task] auth-health sweep failed:', error)
      return { authSweepProcessed: 0, authSweepFailed: 0 }
    })

    const summary = {
      usersProcessed: rows.length,
      usersFailed,
      attemptedSites,
      linkedSites,
      authSweepProcessed: authSweep.authSweepProcessed,
      authSweepFailed: authSweep.authSweepFailed,
    }
    // Historical recoveries have no pending marker or unreported Site. The
    // production schedule must scan them independently of the routine query.
    await advancePersonalTeamRepair(db).catch((error: unknown) => {
      logger.error('[gscdump reconcile task] Personal Team rollout will retry:', error)
    })
    logger.log('[gscdump reconcile task] run complete:', summary)
    return { result: summary }
  },
})
