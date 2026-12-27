import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { createError } from 'h3'
import { logWarn } from '~~/shared/logging'
import { logger } from '~~/shared/server/logger'
import { sites, teamMemberships, teams, users } from '#layers/pro-saas/server/database'
import { attachCapturedCause, suppressSentryCapture } from '#layers/pro-saas/server/utils/sentry-captured'
import { refusalFromError } from '../../shared/entitlement-refusal'
import { registeredHost } from '../../shared/registered-site-host'

interface Registration { identity: { siteId: string, requestedUrl: string, userId: string, teamId: string } }
interface LinkedSite { localSiteId: string, domain: string | null, gscdumpSiteUrl?: string | null, property: string, principalIds: readonly string[], upstreamTeamId: string | null }
type RegisteredSiteOperation = 'read' | 'delete' | 'relink'
export type RegisteredSiteAdmission = { _tag: 'Registered' } | { _tag: 'Absent' }

/** gscdump's own account of a refused identity read: a pending catalog, an outage, or a missing Site. */
function engineRefusal(error: unknown): Record<string, unknown> {
  if (!isGscdumpV1Error(error))
    return {}
  return { status: error.status, code: error.code, reason: error.details?.reason, retryable: error.retryable, requestId: error.requestId }
}

/**
 * The refusal for a Site gscdump holds, which has no registered host identity.
 *
 * gscdump.com #2002 names the hold in the identity read's `details`, in the
 * entitlement refusal shape. An older engine answers `catalog-unavailable`
 * instead, and an unknown hold tag does not parse, so both keep the generic
 * unavailable answer. A hold is an expected state, not an outage: it answers
 * 409, as gscdump's other refusals do, and reaches no error report.
 */
function heldSiteError(error: unknown) {
  const refusal = refusalFromError(error)
  if (refusal?.reason !== 'site_held')
    return null
  return createError({
    statusCode: 409,
    statusMessage: 'gsc_site_held',
    data: { code: 'gsc_site_held', hold: refusal.hold, details: refusal },
  })
}

/**
 * Expected onboarding window while a new Team catalog waits for its first read
 * cutover (gscdump ADR-0051). `registered-host` answers 503 `catalog-pending`
 * with a `retryAfterSeconds` hint; it is retryable, not an outage.
 */
function catalogPendingDetails(error: unknown): { retryAfterSeconds?: number } | null {
  if (isGscdumpV1Error(error)) {
    if (error.status !== 503 || error.details?.reason !== 'catalog-pending')
      return null
    const retryAfterSeconds = typeof error.details.retryAfterSeconds === 'number'
      ? error.details.retryAfterSeconds
      : undefined
    return retryAfterSeconds === undefined ? {} : { retryAfterSeconds }
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { status?: unknown, statusCode?: unknown, data?: unknown, cause?: unknown }
    if (isGscdumpV1Error(record.cause))
      return catalogPendingDetails(record.cause)
    const status = record.statusCode ?? record.status
    const data = typeof record.data === 'object' && record.data !== null ? record.data as { details?: unknown } : null
    const details = typeof data?.details === 'object' && data.details !== null ? data.details as { reason?: unknown, retryAfterSeconds?: unknown } : null
    if (status === 503 && details?.reason === 'catalog-pending') {
      const retryAfterSeconds = typeof details.retryAfterSeconds === 'number'
        ? details.retryAfterSeconds
        : undefined
      return retryAfterSeconds === undefined ? {} : { retryAfterSeconds }
    }
  }
  return null
}

/** Current Team memberships establish account scope without remote lifecycle fanout. */
export async function registeredSiteTeamPrincipals(db: ReturnType<typeof useDrizzle>, teamId: number): Promise<string[]> {
  const members = await db.select({ principalId: users.gscdumpUserId }).from(teamMemberships).innerJoin(users, eq(users.userId, teamMemberships.userId)).where(eq(teamMemberships.teamId, teamId)).all()
  return members.flatMap(member => member.principalId ? [member.principalId] : [])
}

/** Resolve proof by the authorized local Site, never by an untrusted engine link alone. */
export async function assertLocalRegisteredGscSiteScope(
  db: ReturnType<typeof useDrizzle>,
  localSiteId: string,
  upstreamSiteId: string,
  readIdentity: (siteId: string) => Promise<Registration>,
  expectedSiteUrl?: string,
  operation: RegisteredSiteOperation = 'read',
): Promise<RegisteredSiteAdmission> {
  const teamOwner = alias(users, 'scope_team_owner')
  const siteOwner = alias(users, 'scope_site_owner')
  const row = await db.select({
    localSiteId: sites.id,
    upstreamSiteId: sites.gscdumpSiteId,
    domain: sites.domain,
    gscdumpSiteUrl: sites.gscdumpSiteUrl,
    property: sites.property,
    teamId: sites.teamId,
    upstreamTeamId: teams.gscdumpTeamId,
    teamPrincipalId: sql<string | null>`${teamOwner.gscdumpUserId}`.as('team_principal_id'),
    sitePrincipalId: sql<string | null>`${siteOwner.gscdumpUserId}`.as('site_principal_id'),
  }).from(sites).leftJoin(teams, eq(teams.teamId, sites.teamId)).leftJoin(teamOwner, eq(teamOwner.userId, teams.ownerId)).leftJoin(siteOwner, eq(siteOwner.userId, sites.ownerId)).where(eq(sites.id, localSiteId)).get()
  const linked = row?.upstreamSiteId === upstreamSiteId
    ? [{ ...row, principalIds: [...await registeredSiteTeamPrincipals(db, row.teamId), ...[row.teamPrincipalId, row.sitePrincipalId].filter((id): id is string => !!id)] }]
    : []
  const localRowHost = row ? registeredHost(row.domain || row.gscdumpSiteUrl || row.property) : null
  const expectedHost = expectedSiteUrl ? registeredHost(expectedSiteUrl) : null
  if (expectedSiteUrl && row && expectedHost !== localRowHost) {
    throw createError({
      statusCode: 403,
      statusMessage: 'gsc_site_host_mismatch',
      data: {
        code: 'gsc_site_host_mismatch',
        ...(expectedHost ? { expectedHost } : {}),
        ...(localRowHost ? { registeredHost: localRowHost } : {}),
      },
    })
  }
  return assertRegisteredGscSiteScope(upstreamSiteId, linked, readIdentity, operation)
}

/** A local link grants access only to the exact host in the authoritative registration. */
export async function assertRegisteredGscSiteScope(
  siteId: string,
  linkedSites: readonly LinkedSite[],
  readIdentity: (siteId: string) => Promise<Registration>,
  operation: RegisteredSiteOperation = 'read',
): Promise<RegisteredSiteAdmission> {
  const localHosts = linkedSites.map(site => registeredHost(site.domain || site.gscdumpSiteUrl || site.property))
  if (!localHosts.length || localHosts.some(host => !host))
    throw createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })
  const registration = await readIdentity(siteId).catch((error: unknown) => {
    if (isGscdumpV1Error(error) && error.code === 'site_not_found' && error.status === 404) {
      if (operation === 'read')
        throw createError({ statusCode: 404, statusMessage: 'not_found' })
      return null
    }
    const held = heldSiteError(error)
    if (held)
      throw held
    const pending = catalogPendingDetails(error)
    if (pending) {
      logger.warn('[gscdump site_access] catalog still pending; returning retryable 503', {
        gscdumpSiteId: siteId,
        ...engineRefusal(error),
        ...(pending.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: pending.retryAfterSeconds }),
      })
      const responseError = createError({
        statusCode: 503,
        statusMessage: 'gsc_site_scope_unavailable',
        data: {
          retryable: true,
          ...(pending.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: pending.retryAfterSeconds }),
          details: {
            reason: 'catalog-pending',
            ...(pending.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: pending.retryAfterSeconds }),
          },
        },
      })
      throw suppressSentryCapture(responseError, error)
    }
    logWarn('gscdump.site_access.read_failed', error, { gscdumpSiteId: siteId, ...engineRefusal(error) })
    const responseError = createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })
    throw attachCapturedCause(responseError, error)
  })
  if (!registration)
    return { _tag: 'Absent' }
  const registered = registeredHost(registration.identity.requestedUrl)
  if (!registered || registration.identity.siteId !== siteId)
    throw createError({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })
  if (linkedSites.some(site => !site.principalIds.includes(registration.identity.userId) || (site.upstreamTeamId !== null && site.upstreamTeamId !== registration.identity.teamId)))
    throw createError({ statusCode: 403, statusMessage: 'forbidden' })
  const mismatchedHost = localHosts.find(host => host !== registered)
  if (mismatchedHost) {
    throw createError({
      statusCode: 403,
      statusMessage: 'gsc_site_host_mismatch',
      data: {
        code: 'gsc_site_host_mismatch',
        expectedHost: mismatchedHost,
        registeredHost: registered,
      },
    })
  }
  return { _tag: 'Registered' }
}
