import type { EntitlementRefusal } from '@gscdump/contracts'
import type { GscdumpAvailableSite, GscdumpSiteAccess } from './gscdump-client'
import { and, eq, exists, isNull, ne } from 'drizzle-orm'
import { isVerifiedGscPermission, matchGscSite, normalizeRegistrationTarget, pickBestGscProperty } from 'gscdump'
import { createError, isError } from 'h3'
import { logWarn } from '~~/shared/logging'
import { sites, teams, users } from '#layers/pro-saas/server/database'
import { isPathScopedProperty } from '../../shared/property-picker'
import { registeredSiteHostMatches } from '../../shared/registered-site-host'
import { useGscdumpClient } from './gscdump-client'
import { getGscdumpWebhookUrl } from './gscdump-origin'
import { updateOnboardingState } from './onboarding'
import { assertLocalRegisteredGscSiteScope } from './registered-site-scope'
import { markSiteRefused } from './site-registration-refusal'

/**
 * The outcome of one auto-link attempt.
 *
 * `Refused` is gscdump declining to register the Site: a full Free allowance,
 * or a property that is already a Site of the same owner. The Site stays
 * connected locally without Search Console, and the refusal travels up so a
 * caller that answers a person can say why.
 */
export type AutoLinkResult
  = | { _tag: 'Linked', gscdumpSiteId: string }
    | { _tag: 'NotLinked' }
    | { _tag: 'Refused', refusal: EntitlementRefusal }

/**
 * Proof that gscdump answered `ready` for this user. Linking needs it, so a
 * caller reads the lifecycle once and hands the proof to every Site it links.
 * A fan-out over many Sites cannot read the lifecycle once per Site.
 */
export interface ReadyGscdumpUser {
  readonly _tag: 'ReadyGscdumpUser'
  readonly gscdumpUserId: string
}

/** The proof, from a lifecycle the caller already read. `null` if it is not ready. */
export function readyGscdumpUser(gscdumpUserId: string, lifecycle: { account: { status: string } }): ReadyGscdumpUser | null {
  return lifecycle.account.status === 'ready' ? { _tag: 'ReadyGscdumpUser', gscdumpUserId } : null
}

/** Poll gscdump until the user is ready. Throws when it never gets there. */
export async function waitForReadyGscdumpUser(
  gscdumpUserId: string,
  options?: { attempts?: number, intervalMs?: number },
): Promise<ReadyGscdumpUser> {
  await useGscdumpClient().waitForUserReady(gscdumpUserId, options).catch((err: unknown) => {
    logWarn('auth.optional_probe_failed', err, { stage: 'autoLinkGsc_user_not_ready', gscdumpUserId })
    throw err
  })
  return { _tag: 'ReadyGscdumpUser', gscdumpUserId }
}

/**
 * Whether to store the Site a registration answered with. A new Site is always
 * this partner's. An existing one can be another pool's Site: gscdump.com
 * returned that before it registered Sites per pool, and every read of it
 * answers 404. See `gscdump-site-access.ts`.
 */
async function readableRegistration(
  registration: { siteId: string, existing?: boolean },
  readSiteAccess: (siteId: string) => Promise<GscdumpSiteAccess>,
): Promise<boolean> {
  if (!registration.existing)
    return true
  const access = await readSiteAccess(registration.siteId).catch((err: unknown) => {
    logWarn('gscdump.site_access.read_failed', err, { gscdumpSiteId: registration.siteId })
    return null
  })
  if (access?._tag === 'NotFound')
    logWarn('gscdump.registration.unreadable', new Error('gscdump registration answered with a Site this partner cannot read'), { gscdumpSiteId: registration.siteId })
  return access?._tag === 'Readable'
}

export interface AuthorizedTeamLink {
  /** Local Team authorized on the link request. */
  teamId: number
  /** Canonical upstream gscdump Team ID, if mirrored. */
  gscdumpTeamId: string | null
  /** Set only when the Team owner explicitly relinks their Personal Team. */
  personalOwnerId?: number
  /** Whether the caller may move a registration out of `sourceTeamId`. */
  canTransferFromTeam: (sourceTeamId: number) => boolean
  /** Bind a gscdump Site to `targetTeamId`; returns true when bound. */
  bindSite?: (siteId: string, targetTeamId: string | null) => Promise<boolean>
}

/**
 * Auto-link a site to its matching GSC property via gscdump.
 * Finds the matching GSC property, registers if needed, and updates the site row.
 */
export async function autoLinkGsc(opts: {
  db: ReturnType<typeof useDrizzle>
  user: ReadyGscdumpUser
  siteId: string
  origin: string
  preferredSiteUrl?: string
  /** Pre-fetched available sites (for bulk operations) */
  availableSites?: GscdumpAvailableSite[]
  /** Authorized Team scope for explicit relinks. */
  authorizedTeam?: AuthorizedTeamLink
}): Promise<AutoLinkResult> {
  const { db, siteId, origin, authorizedTeam } = opts
  const { gscdumpUserId } = opts.user
  const gscdump = useGscdumpClient()

  const siteScope = eq(sites.id, siteId)
  const authorizedScope = authorizedTeam && (
    authorizedTeam.personalOwnerId !== undefined && authorizedTeam.gscdumpTeamId
      ? and(
          siteScope,
          eq(sites.teamId, authorizedTeam.teamId),
          exists(db.select({ id: teams.teamId }).from(teams).innerJoin(users, eq(users.userId, teams.ownerId)).where(and(
            eq(teams.teamId, authorizedTeam.teamId),
            eq(teams.ownerId, authorizedTeam.personalOwnerId),
            eq(teams.personalTeam, true),
            eq(teams.gscdumpTeamId, authorizedTeam.gscdumpTeamId),
            eq(users.gscdumpUserId, gscdumpUserId),
          ))),
        )
      : and(
          siteScope,
          eq(sites.teamId, authorizedTeam.teamId),
          exists(db.select({ id: teams.teamId }).from(teams).where(and(
            eq(teams.teamId, authorizedTeam.teamId),
            authorizedTeam.gscdumpTeamId === null
              ? isNull(teams.gscdumpTeamId)
              : eq(teams.gscdumpTeamId, authorizedTeam.gscdumpTeamId),
          ))),
        )
  )
  const scopeUnavailable = () => createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })

  // Idempotency guard: return early if already linked
  const [existing] = await db.select({ gscdumpSiteId: sites.gscdumpSiteId }).from(sites).where(authorizedScope ?? siteScope)
  if (authorizedTeam && !existing)
    throw scopeUnavailable()

  if (existing?.gscdumpSiteId) {
    const reusable = await assertLocalRegisteredGscSiteScope(db, siteId, existing.gscdumpSiteId, id => gscdump.getRegisteredHostIdentity(id), origin, 'relink')
      .then(admission => admission._tag === 'Registered')
      .catch((error: unknown) => {
        if (isError(error) && error.statusCode === 403)
          return false
        throw error
      })
    if (reusable) {
      if (authorizedScope && !await db.select({ id: sites.id }).from(sites).where(and(authorizedScope, eq(sites.gscdumpSiteId, existing.gscdumpSiteId))).get())
        throw scopeUnavailable()
      return { _tag: 'Linked', gscdumpSiteId: existing.gscdumpSiteId }
    }
  }

  // Use pre-fetched sites or fetch fresh
  const availableSites = opts.availableSites
    ?? await gscdump.getAvailableSites(gscdumpUserId).then(r => r.sites).catch((err) => {
      logWarn('gscdump.teams.client_failed', err, { stage: 'getAvailableSites' })
      return null
    })

  if (!availableSites)
    return { _tag: 'NotLinked' }

  // Prefer a verified property. Google returns the Domain property first in
  // most accounts, so a naive `.find()` picks `sc-domain:X` even when the user
  // has no access to it — leaving the site auto-linked to a property that can
  // never sync. pickBestGscProperty ranks verified > unverified first.
  // Exclude folder properties because gscdump syncs whole hosts only (gscdump.com #2041).
  const hostSites = availableSites.filter(property => !isPathScopedProperty(property.siteUrl))
  const matchingGsc = opts.preferredSiteUrl
    ? hostSites.find(p => p.siteUrl === opts.preferredSiteUrl && matchGscSite(origin, p.siteUrl))
    : pickBestGscProperty(origin, hostSites)
  if (!matchingGsc)
    return { _tag: 'NotLinked' }

  if (!isVerifiedGscPermission(matchingGsc.permissionLevel)) {
    // Only unverified matches exist. Skip auto-link rather than register a
    // dead-end row; the user will see the property in the "Limited Access"
    // section of the dashboard and can verify it or request access.
    // dev observability: surfaces unverified-match skips
    console.warn('[autoLinkGsc] skipping unverified match for', origin, '-', matchingGsc.siteUrl, matchingGsc.permissionLevel)
    return { _tag: 'NotLinked' }
  }

  const simpleDomain = normalizeRegistrationTarget(origin)
  if (!simpleDomain)
    return { _tag: 'NotLinked' }
  let gscdumpSiteId: string | undefined
  let gscdumpSiteUrl: string | undefined
  let reboundFromTeamId: string | null | undefined

  {
    const result = await gscdump.registerSite({
      userId: gscdumpUserId,
      requestedUrl: simpleDomain,
      gscPropertyUrl: matchingGsc.siteUrl,
      webhookUrl: getGscdumpWebhookUrl(),
    }).catch((err: unknown) => {
      const details = (err as { data?: { details?: { reason?: unknown } } } | null)?.data?.details
      if (isError(err) && err.statusCode === 400 && details?.reason === 'folder_property')
        return null
      logWarn('gscdump.teams.client_failed', err, { stage: 'registerSite' })
      return null
    })

    // Record the refusal on the Site, so the hourly reconcile stops asking
    // until the user acts. Asking again cannot change the answer.
    if (result?._tag === 'Refused') {
      await markSiteRefused(db, siteId)
      return { _tag: 'Refused', refusal: result.refusal }
    }
    if (result?._tag === 'Registered' && await readableRegistration(result.registration, gscdump.readSiteAccess)) {
      const previousSite = existing?.gscdumpSiteId
      if (authorizedTeam && result.registration.existing) {
        const registrationIdentity = await gscdump.getRegisteredHostIdentity(result.registration.siteId).catch((cause: unknown) => {
          throw Object.assign(scopeUnavailable(), { cause })
        })
        if (registrationIdentity.identity.siteId !== result.registration.siteId)
          throw scopeUnavailable()
        if (!registeredSiteHostMatches(registrationIdentity.identity.requestedUrl, simpleDomain))
          throw createError({ statusCode: 403, statusMessage: 'gsc_site_host_mismatch', data: { code: 'gsc_site_host_mismatch' } })

        const currentUpstreamTeamId = registrationIdentity.identity.teamId
        const targetUpstreamTeamId = authorizedTeam.gscdumpTeamId
        const alreadyOnTargetTeam = targetUpstreamTeamId !== null && currentUpstreamTeamId === targetUpstreamTeamId

        const [sourceTeamsByMirror, sourceTeamsBySite] = await Promise.all([
          currentUpstreamTeamId
            ? db.select({ teamId: teams.teamId })
                .from(teams)
                .where(and(eq(teams.gscdumpTeamId, currentUpstreamTeamId), ne(teams.teamId, authorizedTeam.teamId)))
                .all()
            : Promise.resolve([]),
          db.select({ teamId: sites.teamId })
            .from(sites)
            .where(and(eq(sites.gscdumpSiteId, result.registration.siteId), ne(sites.teamId, authorizedTeam.teamId)))
            .all(),
        ])
        const otherLocalTeamIds = new Set([
          ...sourceTeamsByMirror.map(row => row.teamId),
          ...sourceTeamsBySite.map(row => row.teamId),
        ])

        for (const sourceTeamId of otherLocalTeamIds) {
          if (!authorizedTeam.canTransferFromTeam(sourceTeamId))
            throw createError({ statusCode: 403, statusMessage: 'forbidden' })
        }
        // Moving a registration that another local Team's Site points to would break that Team's scope check.
        if (sourceTeamsBySite.length > 0) {
          throw createError({
            statusCode: 409,
            statusMessage: 'gsc_site_linked_to_another_team',
            message: 'This Search Console registration is already linked to another Team. Unlink it there before linking it here.',
          })
        }
        if (otherLocalTeamIds.size === 0 && !alreadyOnTargetTeam && registrationIdentity.identity.userId !== gscdumpUserId)
          throw createError({ statusCode: 403, statusMessage: 'forbidden' })
        if (sourceTeamsByMirror.length > 0 && !alreadyOnTargetTeam && (!targetUpstreamTeamId || !authorizedTeam.bindSite))
          throw scopeUnavailable()

        const stillOwned = await db.select({ id: sites.id })
          .from(sites)
          .where(and(authorizedScope!, previousSite ? eq(sites.gscdumpSiteId, previousSite) : isNull(sites.gscdumpSiteId)))
          .get()
        if (!stillOwned)
          throw scopeUnavailable()

        if (!alreadyOnTargetTeam && targetUpstreamTeamId && authorizedTeam.bindSite) {
          if (!await authorizedTeam.bindSite(result.registration.siteId, targetUpstreamTeamId))
            throw scopeUnavailable()
          reboundFromTeamId = currentUpstreamTeamId
        }
      }
      else if (authorizedTeam && authorizedTeam.personalOwnerId === undefined && authorizedTeam.gscdumpTeamId && authorizedTeam.bindSite) {
        const stillOwned = await db.select({ id: sites.id })
          .from(sites)
          .where(and(authorizedScope!, previousSite ? eq(sites.gscdumpSiteId, previousSite) : isNull(sites.gscdumpSiteId)))
          .get()
        if (!stillOwned)
          throw scopeUnavailable()
        if (!await authorizedTeam.bindSite(result.registration.siteId, authorizedTeam.gscdumpTeamId))
          throw scopeUnavailable()
      }
      gscdumpSiteId = result.registration.siteId
      gscdumpSiteUrl = simpleDomain
    }
  }

  if (gscdumpSiteId) {
    // `pending` also clears a `refused` mark left by an earlier attempt.
    const update = db.update(sites).set({ gscdumpSiteId, gscdumpSiteUrl, gscdumpSyncStatus: 'pending' })
    if (authorizedScope) {
      const previousSite = existing?.gscdumpSiteId
      const updated = await update.where(and(authorizedScope, previousSite ? eq(sites.gscdumpSiteId, previousSite) : isNull(sites.gscdumpSiteId)))
        .returning({ id: sites.id })
        .get()
      if (!updated && !await db.select({ id: sites.id }).from(sites).where(and(authorizedScope, eq(sites.gscdumpSiteId, gscdumpSiteId))).get()) {
        if (reboundFromTeamId !== undefined && authorizedTeam?.bindSite)
          await authorizedTeam.bindSite(gscdumpSiteId, reboundFromTeamId).catch(() => false)
        throw scopeUnavailable()
      }
    }
    else {
      await update.where(siteScope)
    }

    // Update onboarding state to reflect GSC connection
    // Look up the user who owns this site
    const [siteRow] = await db.select({ userId: sites.ownerId }).from(sites).where(eq(sites.id, siteId))
    if (siteRow?.userId) {
      await updateOnboardingState(siteRow.userId, {
        setupChecklist: { siteAdded: true, gscConnected: true },
        gscSync: { status: 'connected', connectedAt: new Date().toISOString() },
      }).catch((e: unknown) => logWarn('background.fetch_failed', e, { stage: 'autoLinkGsc_onboarding_update' }))
    }
  }

  return gscdumpSiteId ? { _tag: 'Linked', gscdumpSiteId } : { _tag: 'NotLinked' }
}
