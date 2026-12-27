import { eq } from 'drizzle-orm'
import { matchGscSite, normalizeRegistrationTarget } from 'gscdump'
import { z } from 'zod'
import { useGscdumpTeamsClient } from '#layers/pro-gsc/server/utils/gscdump-teams-client'
import { repairOwnedGscdumpPersonalTeam } from '#layers/pro-gsc/server/utils/sync-user-gscdump-teams'
import { refusalError } from '#layers/pro-gsc/server/utils/user-entitlements'
import { isPathScopedProperty } from '#layers/pro-gsc/shared/property-picker'
import { normalizeGscPropertyUrl, registeredSiteHostMatches } from '#layers/pro-gsc/shared/registered-site-host'
import { sitePropertyRefusalMessage } from '#layers/pro-gsc/shared/site-property'
import { sites, teams, users } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

const bodySchema = z.object({
  gscSiteUrl: z.string().min(1),
})

// Linking changes the Site for the whole team, so a viewer may not run it.
// Same ability as nuxtseo.com.
export default defineProApiHandler({ body: bodySchema, site: { ability: 'write-data' } }, async ({ event, body, site: access }) => {
  const { db, siteId, caller } = access
  const { gscSiteUrl } = body
  const requestedTarget = normalizeRegistrationTarget(gscSiteUrl)
  if (!requestedTarget)
    throw createError({ statusCode: 400, message: 'Invalid Search Console property' })
  if (isPathScopedProperty(gscSiteUrl)) {
    throw createError({
      statusCode: 400,
      message: sitePropertyRefusalMessage('folder_property', requestedTarget),
      data: { code: 'validation_failed', details: { reason: 'folder_property' } },
    })
  }

  const origin = access.site.domain || access.site.property
  const registrationTarget = origin ? normalizeRegistrationTarget(origin) : null
  // Refuse imported or legacy rows whose cached host diverges from the saved property when no domain is set.
  const cachedHostConflicts = !access.site.domain && !!access.site.gscdumpSiteUrl && (!origin || !registeredSiteHostMatches(access.site.gscdumpSiteUrl, origin))
  if (!origin || !registrationTarget || cachedHostConflicts || !matchGscSite(normalizeGscPropertyUrl(origin), normalizeGscPropertyUrl(gscSiteUrl)))
    throw createError({ statusCode: 403, statusMessage: 'gsc_site_host_mismatch', data: { code: 'gsc_site_host_mismatch' } })

  const ownsPersonalTeam = access.isOwner && caller.memberships.some(team => team.teamId === access.teamId && team.isPersonal)

  // Get user's gscdump ID
  const [user] = await db.select({ gscdumpUserId: users.gscdumpUserId })
    .from(users)
    .where(eq(users.userId, caller.user.id))
    .limit(1)

  if (!user?.gscdumpUserId)
    throw createError({ statusCode: 400, message: 'Google account not connected to gscdump. Please reconnect your Google account.' })

  const { gscdumpUserId } = user
  const ready = await waitForReadyGscdumpUser(gscdumpUserId)
  let personalTeam
  if (ownsPersonalTeam) {
    const gscdumpTeamId = await repairOwnedGscdumpPersonalTeam(event, db, {
      teamId: access.teamId,
      userId: caller.user.id,
      gscdumpUserId,
    }).catch((cause: unknown) => {
      throw Object.assign(createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' }), { cause })
    })
    if (!gscdumpTeamId)
      throw createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })

    personalTeam = {
      teamId: access.teamId,
      ownerId: caller.user.id,
      gscdumpTeamId,
      async bindExistingSite(upstreamSiteId: string) {
        const result = await useGscdumpTeamsClient(event).bindSiteToTeam(
          gscdumpUserId,
          upstreamSiteId,
          { teamId: gscdumpTeamId },
          { actorUserId: caller.user.id, proTeamId: access.teamId },
        )
        return result?.teamId === gscdumpTeamId
      },
    }
  }

  // Delegate to autoLinkGsc which handles: find matching GSC property, register if needed, update site row
  const link = await autoLinkGsc({
    db,
    user: ready,
    siteId,
    origin,
    preferredSiteUrl: gscSiteUrl,
    personalTeam,
  })

  if (link._tag === 'Refused')
    throw refusalError(link.refusal)
  if (link._tag === 'NotLinked')
    throw createError({ statusCode: 404, message: 'GSC site not found or no access' })
  const { gscdumpSiteId } = link

  // B3 mirror: bind the gscdump userSite to the pro team's mirrored gscdump
  // team. The site's own `team_id` is the authority now, so the mirror no
  // longer depends on whichever team its creator happens to be viewing.
  const ctx = personalTeam
    ? undefined
    : await db.select({
        siteOwnerId: sites.ownerId,
        siteTeamId: sites.teamId,
      })
        .from(sites)
        .where(eq(sites.id, siteId))
        .get()

  if (ctx?.siteOwnerId) {
    const owner = await db.select({ gscdumpUserId: users.gscdumpUserId })
      .from(users)
      .where(eq(users.userId, ctx.siteOwnerId))
      .get()
    const ownerTeam = await db.select({ gscdumpTeamId: teams.gscdumpTeamId, teamId: teams.teamId }).from(teams).where(eq(teams.teamId, ctx.siteTeamId)).get()
    if (owner?.gscdumpUserId && ownerTeam?.gscdumpTeamId) {
      const teamsClient = useGscdumpTeamsClient(event)
      await teamsClient.bindSiteToTeam(
        owner.gscdumpUserId,
        gscdumpSiteId,
        { teamId: ownerTeam.gscdumpTeamId },
        { actorUserId: caller.user.id, proTeamId: ownerTeam.teamId },
      )
    }
  }

  return {
    success: true,
    gscdumpSiteId,
    gscdumpSiteUrl: registrationTarget,
  }
})
