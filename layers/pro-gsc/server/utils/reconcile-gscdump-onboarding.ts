import type { H3Event } from 'h3'
import { GSCDUMP_HTTP_V1_VERSION } from '@gscdump/contracts/v1'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { sendEmail } from '~~/layers/core/server/utils/email'
import { logWarn } from '~~/shared/logging'
import { logger } from '~~/shared/server/logger'
import { dispatchEvent } from '#domain-events/server'
import { sites, teamMemberships, teams, users } from '#layers/pro-saas/server/database'
import { readCurrentTeam } from '#layers/pro-saas/server/utils/current-team'
import { can } from '#layers/pro-saas/shared/policies/team-policy'
import { decideGscConnectionLostEpisode, gscConnectionLostEmail } from '../../shared/utils/gsc-connection-lost'
import { autoLinkGsc, readyGscdumpUser, waitForReadyGscdumpUser } from './auto-link-gsc'
import { rememberGscdumpAccountStatus } from './gscdump-account-status'
import { useGscdumpClient } from './gscdump-client'
import { unlinkUnreadableGscdumpSites } from './gscdump-site-access'
import { updateOnboardingState } from './onboarding'
import { notRefused } from './site-registration-refusal'
import { syncUserGscdumpTeams } from './sync-user-gscdump-teams'

/**
 * Site registrations in flight at once. Each one is a gscdump write, and a
 * user can hold dozens of unlinked Sites.
 */
const AUTO_LINK_CONCURRENCY = 4

/** `Promise.allSettled` over `items`, with at most `limit` calls running at once. */
async function settleWithLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = []
  let next = 0
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!).then(
        (value): PromiseSettledResult<R> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseSettledResult<R> => ({ status: 'rejected', reason }),
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export interface ReconcileGscdumpOnboardingOptions {
  event?: H3Event
  userId: number
  gscdumpUserId: string
  linkScope?: 'unreported' | 'all'
  /** Skip polling `waitForReadyGscdumpUser` in non-interactive scheduled runs. */
  waitForReady?: boolean
  /** Check account auth health, episode state, and reconnect email only. */
  authHealthOnly?: boolean
  /** Explicit clock for deterministic tests. */
  now?: Date
}

export interface ReconcileGscdumpOnboardingResult {
  userId: number
  gscdumpUserId: string
  teamId: number | null
  linkedSites: number
  attemptedSites: number
}

function resolveAppOrigin(event?: H3Event): string {
  if (event && typeof getRequestURL === 'function') {
    try {
      return getRequestURL(event).origin
    }
    catch {
      // Synthetic test event without a request URL falls back to runtime config.
    }
  }
  const baseUrl = typeof useRuntimeConfig === 'function'
    ? (useRuntimeConfig().public as { baseUrl?: string } | undefined)?.baseUrl
    : undefined
  return (baseUrl || 'https://requestindexing.com').replace(/\/+$/, '')
}

export async function reconcileGscdumpOnboardingForUser(opts: ReconcileGscdumpOnboardingOptions): Promise<ReconcileGscdumpOnboardingResult> {
  const { event, userId, gscdumpUserId } = opts
  const now = opts.now ?? new Date()
  const db = useDrizzle(event)
  const gscdump = useGscdumpClient()
  const userRow = await db.select({
    email: users.email,
    gscdumpRecoveryLinkReconcileUserId: users.gscdumpRecoveryLinkReconcileUserId,
    gscAuthFailingSince: users.gscAuthFailingSince,
    gscConnectionLostNotifiedAt: users.gscConnectionLostNotifiedAt,
  })
    .from(users)
    .where(eq(users.userId, userId))
    .get()
  const repairingRecoveredLinks = opts.linkScope === 'all' && userRow?.gscdumpRecoveryLinkReconcileUserId === gscdumpUserId

  const lifecycle = await gscdump.getUserLifecycle(gscdumpUserId)
  // The session reads this status to decide whether the grant is usable. This
  // read is as fresh as any, so it spares the next session a call of its own.
  await rememberGscdumpAccountStatus(gscdumpUserId, lifecycle.account.status)
    .catch((e: unknown) => logger.error('[gscdump reconcile] account status not cached:', e))

  const episode = decideGscConnectionLostEpisode({
    accountStatus: lifecycle.account.status,
    failingSince: userRow?.gscAuthFailingSince ?? null,
    lastNotifiedAt: userRow?.gscConnectionLostNotifiedAt ?? null,
    now,
  })
  if (episode._tag === 'started') {
    await db.update(users)
      .set({ gscAuthFailingSince: episode.failingSince, updatedAt: now.getTime() })
      .where(and(eq(users.userId, userId), isNull(users.gscAuthFailingSince)))
  }
  else if (episode._tag === 'notify' && userRow?.email) {
    const email = gscConnectionLostEmail({
      reason: episode.reason,
      integrationsUrl: `${resolveAppOrigin(event)}/pro/dashboard/integrations`,
    })
    const sent = await sendEmail({
      to: userRow.email,
      subject: email.subject,
      textBody: email.textBody,
    }).catch((error: unknown) => {
      logger.error('[gscdump reconcile] reconnect email failed:', error)
      return null
    })
    if (sent?._tag === 'Sent') {
      await db.update(users)
        .set({ gscConnectionLostNotifiedAt: now, updatedAt: now.getTime() })
        .where(eq(users.userId, userId))
    }
    else if (sent?._tag === 'NotConfigured') {
      logWarn('email.not_configured', new Error('The EMAIL binding is not set'), { stage: 'gsc_connection_lost' })
    }
  }
  else if (episode._tag === 'recovered') {
    await db.update(users)
      .set({ gscAuthFailingSince: null, updatedAt: now.getTime() })
      .where(eq(users.userId, userId))
  }

  if (['refresh_missing', 'scope_missing', 'reauth_required'].includes(lifecycle.account.status)) {
    await updateOnboardingState(userId, {
      gscdumpLifecycle: {
        contractVersion: GSCDUMP_HTTP_V1_VERSION,
        account: lifecycle.account,
        refreshedAt: now.toISOString(),
      },
      gscSync: {
        status: 'reconnect_required',
        nextAction: 'reconnect_google',
        reason: lifecycle.account.status,
        refreshedAt: now.toISOString(),
      },
    }).catch((e: unknown) => logger.error('[gscdump reconcile] onboarding update failed:', e))
    return {
      userId,
      gscdumpUserId,
      teamId: null,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  if (opts.authHealthOnly) {
    return {
      userId,
      gscdumpUserId,
      teamId: null,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  if (lifecycle.account.status === 'db_provisioning') {
    logger.log('[gscdump reconcile] user database still provisioning:', gscdumpUserId)
    return {
      userId,
      gscdumpUserId,
      teamId: null,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  // One readiness proof serves every Site below. A read per Site sent gscdump
  // one lifecycle request per Site at once, and part of that burst failed.
  const ready = readyGscdumpUser(gscdumpUserId, lifecycle)
    ?? (opts.waitForReady === false
      ? null
      : await waitForReadyGscdumpUser(gscdumpUserId, { attempts: 30, intervalMs: 2000 }))
  if (!ready) {
    return {
      userId,
      gscdumpUserId,
      teamId: null,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  // GSC + gscdump are ready — flag the connection regardless of whether the
  // user has added a site yet. The only other writer (autoLinkGsc) requires a
  // site row, which left users stuck on `gscConnected: false` after OAuth.
  await updateOnboardingState(userId, {
    setupChecklist: { gscConnected: true },
    gscSync: { status: 'connected', connectedAt: new Date().toISOString() },
  }).catch((e: unknown) => logger.error('[gscdump reconcile] onboarding gscConnected update failed:', e))

  if (event) {
    await dispatchEvent('pro:integration:linked', {
      event,
      userId,
      kind: 'gscdump',
    }).catch((err: unknown) => logger.error('[pro:integration:linked]', err))
  }

  const syncTeams = syncUserGscdumpTeams(event, { userId, gscdumpUserId, mode: repairingRecoveredLinks ? 'account-recovery' : 'regular' })
  // Keep the recovery marker until the Personal Team and Site links can both recover.
  if (repairingRecoveredLinks)
    await syncTeams
  else
    await syncTeams.catch((e: unknown) => logger.error('[gscdump reconcile] syncUserGscdumpTeams failed:', e))

  // The team comes from the database, checked against membership, never from
  // the caller. A removed member's cookie still names the old team, and
  // linking that team's Sites to this grant would block its members from
  // linking their own.
  const currentTeamId = (await readCurrentTeam(db, userId))?.teamId ?? null
  if (!currentTeamId && opts.linkScope !== 'all') {
    return {
      userId,
      gscdumpUserId,
      teamId: null,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  // Account recovery replaces one global engine identity. It must repair every
  // Site the user can write, not only the Team selected in their session.
  const memberships = await db.select({ teamId: teams.teamId, ownerId: teams.ownerId, role: teamMemberships.role })
    .from(teams)
    .leftJoin(teamMemberships, and(eq(teamMemberships.teamId, teams.teamId), eq(teamMemberships.userId, userId)))
    .where(opts.linkScope === 'all'
      ? or(eq(teams.ownerId, userId), eq(teamMemberships.userId, userId))
      : eq(teams.teamId, currentTeamId!))
  const writableTeamIds = memberships
    .filter(membership => can({ isOwner: membership.ownerId === userId, role: membership.role }, 'write-data'))
    .map(membership => membership.teamId)

  if (!writableTeamIds.length) {
    if (repairingRecoveredLinks) {
      await db.update(users)
        .set({ gscdumpRecoveryLinkReconcileUserId: null, updatedAt: Date.now() })
        .where(and(eq(users.userId, userId), eq(users.gscdumpRecoveryLinkReconcileUserId, gscdumpUserId)))
    }
    return { userId, gscdumpUserId, teamId: currentTeamId, linkedSites: 0, attemptedSites: 0 }
  }

  // A Site linked to a gscdump Site this partner cannot read never gets data.
  // Unlink it first, so the query below links it again in this partner's pool.
  const readableSiteIds = new Set(lifecycle.sites.map(site => site.siteId))
  let accessReadFailed = false
  for (const teamId of writableTeamIds) {
    const access = await unlinkUnreadableGscdumpSites({
      db,
      teamId,
      linkScope: opts.linkScope,
      readableSiteIds,
      readSiteAccess: gscdump.readSiteAccess,
    })
    accessReadFailed ||= access.accessReadFailed
  }

  // Reconcile every unlinked Site in scope, not just ones the user created.
  // A refused Site waits for the user, so hourly runs preserve registration budget.
  const unlinkedSites = (await Promise.all(writableTeamIds.map(teamId => db
    .select({
      id: sites.id,
      // A Domain property covers many hosts. Reconnect the saved Site host.
      // A URL-prefix property retains its explicit host and path.
      url: sql<string>`CASE WHEN ${sites.property} LIKE 'sc-domain:%'
        THEN coalesce(nullif(${sites.domain}, ''), ${sites.property})
        ELSE ${sites.property} END`,
    })
    .from(sites)
    .where(and(
      eq(sites.teamId, teamId),
      isNull(sites.gscdumpSiteId),
      notRefused(),
    ))))).flat()

  if (!unlinkedSites.length) {
    if (repairingRecoveredLinks && !accessReadFailed) {
      await db.update(users)
        .set({ gscdumpRecoveryLinkReconcileUserId: null, updatedAt: Date.now() })
        .where(and(eq(users.userId, userId), eq(users.gscdumpRecoveryLinkReconcileUserId, gscdumpUserId)))
    }
    return {
      userId,
      gscdumpUserId,
      teamId: currentTeamId,
      linkedSites: 0,
      attemptedSites: 0,
    }
  }

  logger.log(`[gscdump reconcile] auto-linking ${unlinkedSites.length} sites to GSC`)

  const available = await gscdump.getAvailableSites(gscdumpUserId).then(r => r.sites).catch((err) => {
    logger.error('[gscdump reconcile] getAvailableSites failed:', err?.data || err?.message || err)
    return null
  })
  if (!available) {
    return {
      userId,
      gscdumpUserId,
      teamId: currentTeamId,
      linkedSites: 0,
      attemptedSites: unlinkedSites.length,
    }
  }

  const results = await settleWithLimit(unlinkedSites, AUTO_LINK_CONCURRENCY, site =>
    autoLinkGsc({
      db,
      user: ready,
      siteId: site.id,
      origin: site.url ?? '',
      availableSites: available,
    }))

  const linkedSites = results.filter(result => result.status === 'fulfilled' && result.value._tag === 'Linked').length
  const refusedSites = results.filter(result => result.status === 'fulfilled' && result.value._tag === 'Refused').length
  const failedSites = results.filter(result => result.status === 'rejected').length
  if (refusedSites)
    logger.log(`[gscdump reconcile] gscdump refused ${refusedSites} Site registrations (Free allowance or duplicate property)`)
  logger.log(`[gscdump reconcile] auto-link complete: ${linkedSites}/${unlinkedSites.length}`)

  if (repairingRecoveredLinks && !accessReadFailed && !failedSites) {
    await db.update(users)
      .set({ gscdumpRecoveryLinkReconcileUserId: null, updatedAt: Date.now() })
      .where(and(eq(users.userId, userId), eq(users.gscdumpRecoveryLinkReconcileUserId, gscdumpUserId)))
  }

  return {
    userId,
    gscdumpUserId,
    teamId: currentTeamId,
    linkedSites,
    attemptedSites: unlinkedSites.length,
  }
}

export function scheduleGscdumpOnboardingReconcile(event: H3Event, opts: Omit<ReconcileGscdumpOnboardingOptions, 'event'>) {
  const cloudflare = event.context.cloudflare as { context?: Pick<ExecutionContext, 'waitUntil'> } | undefined
  const promise = reconcileGscdumpOnboardingForUser({ ...opts, event })
    .catch((error: unknown) => logger.error('[gscdump reconcile] failed:', error))

  if (typeof event.waitUntil === 'function')
    event.waitUntil(promise)
  else if (cloudflare?.context?.waitUntil)
    cloudflare.context.waitUntil(promise)
  else
    void promise
}
