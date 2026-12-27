import { eq } from 'drizzle-orm'
import { matchGscSite, normalizeRegistrationTarget } from 'gscdump'
import { z } from 'zod'
import { useGscdumpTeamsClient } from '#layers/pro-gsc/server/utils/gscdump-teams-client'
import { repairOwnedGscdumpPersonalTeam } from '#layers/pro-gsc/server/utils/sync-user-gscdump-teams'
import { refusalError } from '#layers/pro-gsc/server/utils/user-entitlements'
import { isPathScopedProperty } from '#layers/pro-gsc/shared/property-picker'
import { normalizeGscPropertyUrl, registeredSiteHostMatches } from '#layers/pro-gsc/shared/registered-site-host'
import { sitePropertyRefusalMessage } from '#layers/pro-gsc/shared/site-property'
import { teams, users } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { callerCan } from '#layers/pro-saas/shared/policies/team-policy'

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
  // Refuse domainless Domain-property rows whose cached host diverges from the property apex.
  const cachedHostConflicts = !access.site.domain
    && !!origin
    && /^sc-domain:/i.test(origin.trim())
    && !!access.site.gscdumpSiteUrl
    && !registeredSiteHostMatches(access.site.gscdumpSiteUrl, origin)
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
  let gscdumpTeamId: string | null = null
  if (ownsPersonalTeam) {
    gscdumpTeamId = await repairOwnedGscdumpPersonalTeam(event, db, {
      teamId: access.teamId,
      userId: caller.user.id,
      gscdumpUserId,
    }).catch((cause: unknown) => {
      throw Object.assign(createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' }), { cause })
    })
    if (!gscdumpTeamId)
      throw createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })
  }
  else {
    const team = await db.select({ gscdumpTeamId: teams.gscdumpTeamId })
      .from(teams)
      .where(eq(teams.teamId, access.teamId))
      .get()
    gscdumpTeamId = team?.gscdumpTeamId ?? null
  }

  // Delegate to autoLinkGsc which handles: find matching GSC property, register if needed, update site row
  const link = await autoLinkGsc({
    db,
    user: ready,
    siteId,
    origin,
    preferredSiteUrl: gscSiteUrl,
    authorizedTeam: {
      teamId: access.teamId,
      gscdumpTeamId,
      ...(ownsPersonalTeam ? { personalOwnerId: caller.user.id } : {}),
      canTransferFromTeam: sourceTeamId => caller.isAdmin || callerCan(caller, sourceTeamId, 'manage-sites'),
      ...(gscdumpTeamId
        ? {
            async bindSite(upstreamSiteId: string, targetTeamId: string | null) {
              const result = await useGscdumpTeamsClient(event).bindSiteToTeam(
                gscdumpUserId,
                upstreamSiteId,
                { teamId: targetTeamId },
                { actorUserId: caller.user.id, proTeamId: access.teamId },
              )
              return result?.teamId === targetTeamId
            },
          }
        : {}),
    },
  })

  if (link._tag === 'Refused')
    throw refusalError(link.refusal)
  if (link._tag === 'NotLinked')
    throw createError({ statusCode: 404, message: 'GSC site not found or no access' })
  const { gscdumpSiteId } = link

  return {
    success: true,
    gscdumpSiteId,
    gscdumpSiteUrl: registrationTarget,
  }
})
