// Same-origin proxy for the gscdump v1 HTTP API. The browser client
// (`useProGscdump.ts`, the realtime plugin) never holds a
// gscdump API key; it authenticates with the host session and calls this
// route, which resolves the request against a closed operation allowlist
// (`gscdump-v1-browser-proxy.ts`), checks the caller owns or has team access
// to the requested site, then forwards upstream with the caller's own stored
// gscdump credential. The credential never round-trips back to the browser.
import type { HttpV1OperationDefinition } from '@gscdump/contracts/v1/http'
import type { H3Event } from 'nitro/h3'
import type { GscdumpV1ProxyOperation } from '../../../../internal/gscdump-v1-browser-proxy'
import process from 'node:process'
import { AGENT_REQUEST_HEADERS } from '@gscdump/contracts'
import { eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { createError, getQuery, getRequestHeader, getRequestURL, getRouterParam, readBody } from 'h3'
import { teamSites } from '~~/layers/core/server/db/schema'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import {
  extractSiteIndexingEvidenceObservation,
  isSiteIndexingEvidenceOperation,
  resolveGscdumpV1ProxyOperation,
  selectGscdumpV1ProxyBody,
  selectGscdumpV1ProxyTarget,
  selectGscdumpV1SiteAccess,
} from '#layers/pro-gsc/server/internal/gscdump-v1-browser-proxy'
import { assertGscdumpBrowserUnsafeMethodOrigin } from '#layers/pro-gsc/server/utils/gscdump-browser-origin'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { getGscdumpApiUrl } from '#layers/pro-gsc/server/utils/gscdump-origin'
import { assertRegisteredGscSiteScope, registeredSiteTeamPrincipals } from '#layers/pro-gsc/server/utils/registered-site-scope'
import { sites, teams, users } from '#layers/pro-saas/server/database'
import { isAdminView } from '#layers/pro-saas/server/utils/admin-view'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { emitFirstProEvent, hasProEvent } from '#layers/pro-saas/server/utils/pro-events'

function requestIdForUpstream(requestId: string): string {
  return `req_${requestId.replace(/[^\w-]/g, '_')}`
}

function proxyQuery(
  event: Parameters<typeof getRequestURL>[0],
  descriptor: HttpV1OperationDefinition,
): URLSearchParams {
  const raw = getQuery(event)
  const schema = descriptor.request.query
  if (!schema) {
    if (Object.keys(raw).length)
      throw createError({ statusCode: 400, statusMessage: 'invalid_request' })
    return new URLSearchParams()
  }

  const parsed = schema.safeParse(raw)
  if (!parsed.success)
    throw createError({ statusCode: 400, statusMessage: 'invalid_request', data: { issues: parsed.error.issues } })
  if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data))
    throw createError({ statusCode: 400, statusMessage: 'invalid_request' })

  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(parsed.data as Record<string, unknown>)) {
    if (value == null)
      continue
    if (Array.isArray(value)) {
      for (const item of value)
        query.append(key, String(item))
    }
    else {
      query.set(key, String(value))
    }
  }
  return query
}

async function proxyBody(
  event: H3Event,
  operation: GscdumpV1ProxyOperation,
  descriptor: HttpV1OperationDefinition,
): Promise<string | undefined> {
  if (operation.operation.method === 'GET') {
    const contentLength = getRequestHeader(event, 'content-length')
    const transferEncoding = getRequestHeader(event, 'transfer-encoding')
    if ((contentLength !== undefined && contentLength !== '0') || transferEncoding)
      throw createError({ statusCode: 400, statusMessage: 'invalid_request' })
    return undefined
  }

  const raw = await readBody<unknown>(event)
  // The host sets a realtime ticket's origin and a Bing authorization's return
  // URL. The browser may send `{}` for those, and cannot choose either value.
  const policy = selectGscdumpV1ProxyBody(operation, raw, { origin: getRequestURL(event).origin })
  if (policy._tag === 'Err')
    throw createError({ statusCode: 400, statusMessage: 'invalid_request' })
  const candidate = policy.body

  const schema = descriptor.request.body
  if (!schema) {
    if (candidate !== undefined && candidate !== null)
      throw createError({ statusCode: 400, statusMessage: 'invalid_request' })
    return undefined
  }
  const parsed = schema.safeParse(candidate)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      statusMessage: 'invalid_request',
      data: { issues: parsed.error.issues },
    })
  }
  return JSON.stringify(parsed.data)
}

function sanitizeUpstreamResponse(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.delete('set-cookie')
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

export default defineProApiHandler({}, async ({ event, db, caller }) => {
  const surface = getRouterParam(event, 'surface')
  const path = getRouterParam(event, 'path')
  if (!surface || !path)
    throw createError({ statusCode: 404, statusMessage: 'not_found' })

  // Same flag the sidebar reads for the two Bing rows. A surface that is not
  // shipped does not get a relay.
  const flags = readProFeatureFlags(useRuntimeConfig().public)
  const operation = resolveGscdumpV1ProxyOperation(event.method.toUpperCase(), surface, path, flags)
  if (!operation)
    throw createError({ statusCode: 404, statusMessage: 'not_found' })
  const descriptor = operation.operation

  const credentialRow = await db.select({
    apiKey: users.gscdumpApiKey,
    userId: users.gscdumpUserId,
  }).from(users).where(eq(users.userId, caller.user.id)).get()

  const target = selectGscdumpV1ProxyTarget(operation, credentialRow?.userId ?? null)
  if (target._tag === 'self-missing')
    throw createError({ statusCode: 401, statusMessage: 'gscdump_api_key_missing' })
  if (target._tag === 'site') {
    const teamOwner = alias(users, 'scope_team_owner')
    const siteOwner = alias(users, 'scope_site_owner')
    const rows = await db.select({
      localSiteId: sites.id,
      domain: sites.domain,
      property: sites.property,
      upstreamTeamId: teams.gscdumpTeamId,
      teamPrincipalId: sql<string | null>`${teamOwner.gscdumpUserId}`.as('team_principal_id'),
      sitePrincipalId: sql<string | null>`${siteOwner.gscdumpUserId}`.as('site_principal_id'),
      owningTeamId: sql<number>`${sites.teamId}`.as('owning_team_id'),
      linkedTeamId: sql<number | null>`${teamSites.teamId}`.as('linked_team_id'),
    })
      .from(sites)
      .leftJoin(teamSites, eq(teamSites.siteId, sites.id))
      .leftJoin(teams, eq(teams.teamId, sites.teamId))
      .leftJoin(teamOwner, eq(teamOwner.userId, teams.ownerId))
      .leftJoin(siteOwner, eq(siteOwner.userId, sites.ownerId))
      .where(eq(sites.gscdumpSiteId, target.siteId))
      .all()

    const site = rows.length
      ? {
          teamIds: [...new Set([
            rows[0]!.owningTeamId,
            ...rows.flatMap(row => row.linkedTeamId !== null ? [row.linkedTeamId] : []),
          ])],
        }
      : null

    const access = selectGscdumpV1SiteAccess(caller, site, target.requiresWrite)
    if (access._tag === 'site_not_found')
      throw createError({ statusCode: 404, statusMessage: 'not_found' })
    if (access._tag === 'forbidden')
      throw createError({ statusCode: 403, statusMessage: 'forbidden' })
    // An engine id can appear in another Team's mirror. Prove only the local
    // Sites this caller can read, after the existing authorization check.
    const visibleSites = [...new Map(rows.filter(row => selectGscdumpV1SiteAccess(caller, {
      teamIds: [row.owningTeamId, ...(row.linkedTeamId === null ? [] : [row.linkedTeamId])],
    }, false)._tag === 'allowed').map(row => [row.localSiteId, row])).values()]
    // A browser fence refuses promptly instead of waiting through SDK retries.
    const gscdump = useGscdumpClient({ attempts: 1 })
    const linkedSites = await Promise.all(visibleSites.map(async site => ({
      ...site,
      principalIds: [...await registeredSiteTeamPrincipals(db, site.owningTeamId), ...[site.teamPrincipalId, site.sitePrincipalId].filter((id): id is string => !!id)],
    })))
    await assertRegisteredGscSiteScope(target.siteId, linkedSites, id => gscdump.getRegisteredHostIdentity(id))
  }

  const apiKey = credentialRow?.apiKey ?? null
  if (!apiKey)
    throw createError({ statusCode: 401, statusMessage: 'gscdump_api_key_missing' })

  if (descriptor.method !== 'GET')
    assertGscdumpBrowserUnsafeMethodOrigin(event)

  // A user operation's path names the caller's own gscdump user, whatever id
  // the browser sent (`selectGscdumpV1ProxyTarget`).
  const upstream = new URL(`${getGscdumpApiUrl(event)}/${operation.surface.name}/v1/${target.path}`)
  upstream.search = proxyQuery(event, descriptor).toString()

  const body = await proxyBody(event, operation, descriptor)

  const requestId = String(event.context.requestId ?? crypto.randomUUID())
  const response = await fetch(upstream, {
    method: descriptor.method,
    body,
    headers: {
      // Node-backed Nitro dev fetch decodes gzip/Brotli but retains the
      // upstream Content-Encoding header. Request identity locally so the
      // sanitized Response cannot advertise encoding its body no longer has.
      ...(process.env.NODE_ENV !== 'production' ? { 'accept-encoding': 'identity' } : {}),
      'authorization': `Bearer ${apiKey}`,
      'x-request-id': requestIdForUpstream(requestId),
      [AGENT_REQUEST_HEADERS.parentRequestId]: requestIdForUpstream(requestId),
      [AGENT_REQUEST_HEADERS.product]: 'requestindexing',
      [AGENT_REQUEST_HEADERS.client]: 'Request Indexing',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
  })

  // Record the first-time `site_evidence_viewed` milestone only when a Site
  // indexing read returns real URL Inspection evidence. Skip cloning the body
  // once the user already has the milestone.
  if (
    response.ok
    && !isAdminView(event)
    && target._tag === 'site'
    && isSiteIndexingEvidenceOperation(descriptor.id)
    && !(await hasProEvent(db, caller.user.id, 'site_evidence_viewed'))
  ) {
    // Non-JSON or unreadable upstream bodies are ignored so telemetry never blocks the read.
    const payload = await response.clone().json().catch(() => null)
    const observed = extractSiteIndexingEvidenceObservation(descriptor.id, payload)
    if (observed) {
      await emitFirstProEvent(db, caller.user.id, 'site_evidence_viewed', {
        siteId: target.siteId,
        count: observed.count,
        source: observed.source,
      })
    }
  }

  // Preserve status, body, request id, retry hints, and content type. Never
  // forward an upstream cookie onto the host origin, where a same-name cookie
  // could overwrite the authenticated session.
  return sanitizeUpstreamResponse(response)
})
