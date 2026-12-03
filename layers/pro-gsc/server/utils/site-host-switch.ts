import type { SiteVersionIdentity } from '@gscdump/contracts/partner'
import type { useGscdumpClient } from './gscdump-client'
import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { and, desc, eq, inArray, ne, or } from 'drizzle-orm'
import { logger } from '~~/shared/server/logger'
import { registeredHost as extractRegisteredHost } from '#layers/pro-gsc/shared/registered-site-host'
import { siteHostSwitches, sites } from '#layers/pro-saas/server/database'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'
import { defaultHostSwitchReportWindow, normalizeApexWwwSiblingTarget } from './site-host-switch-policy'

type GscdumpClient = ReturnType<typeof useGscdumpClient>
type Db = ReturnType<typeof useDrizzle>
export type SiteHostSwitchRow = typeof siteHostSwitches.$inferSelect

export interface SiteHostSwitchSummary {
  id: string
  siteId: string
  fromHost: string
  toHost: string
  candidateVersion: number
  state: SiteHostSwitchRow['state']
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export function formatSiteHostSwitch(row: SiteHostSwitchRow): SiteHostSwitchSummary {
  return {
    id: row.id,
    siteId: row.siteId,
    fromHost: row.fromHost,
    toHost: row.toHost,
    candidateVersion: row.candidateVersion,
    state: row.state,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function getLatestSiteHostSwitch(db: Db, siteId: string): Promise<SiteHostSwitchRow | null> {
  return await db.select()
    .from(siteHostSwitches)
    .where(eq(siteHostSwitches.siteId, siteId))
    .orderBy(desc(siteHostSwitches.createdAt))
    .limit(1)
    .get() ?? null
}

export async function getActiveSiteHostSwitch(db: Db, siteId: string): Promise<SiteHostSwitchRow | null> {
  return await db.select()
    .from(siteHostSwitches)
    .where(and(
      eq(siteHostSwitches.siteId, siteId),
      inArray(siteHostSwitches.state, ['pending_collection', 'promoting']),
    ))
    .orderBy(desc(siteHostSwitches.createdAt))
    .limit(1)
    .get() ?? null
}

function gscdumpErrorReason(error: unknown): string | null {
  if (!isGscdumpV1Error(error))
    return null
  const reason = (error.details as { reason?: unknown } | undefined)?.reason
  return typeof reason === 'string' && reason.length > 0 ? reason : error.code
}

function isRemoteAlreadyClosedError(error: unknown): boolean {
  if (!isGscdumpV1Error(error))
    return false
  if (error.status === 404)
    return true
  const reason = gscdumpErrorReason(error)
  return reason === 'identity-changed' || reason === 'candidate-aborted' || reason === 'candidate-failed' || reason === 'site_not_found'
}

function mapGscdumpBeginError(error: unknown): { _tag: 'Err', statusCode: 409 | 503, reason: string, message: string } | null {
  if (!isGscdumpV1Error(error))
    return null
  if (error.status !== 409 && error.status !== 503 && error.status !== 404)
    return null
  const reason = gscdumpErrorReason(error) ?? error.code
  const statusCode = error.status === 503 ? 503 : 409
  return {
    _tag: 'Err',
    statusCode,
    reason,
    message: `Cannot switch host right now (${reason}).`,
  }
}

async function hasTeamHostCollision(db: Db, teamId: number, excludeSiteId: string, toHost: string): Promise<boolean> {
  const collision = await db.select({ id: sites.id })
    .from(sites)
    .where(and(
      eq(sites.teamId, teamId),
      ne(sites.id, excludeSiteId),
      or(eq(sites.domain, toHost), eq(sites.gscdumpSiteUrl, toHost)),
    ))
    .limit(1)
    .get()
  return Boolean(collision)
}

export type BeginSiteHostSwitchResult
  = | { _tag: 'Ok', hostSwitch: SiteHostSwitchRow, alreadyActive: boolean }
    | { _tag: 'Err', statusCode: 400 | 404 | 409 | 503, reason: string, message: string }

/**
 * Start a coordinated apex <-> `www.` host switch for a linked Site.
 * Preflights local team uniqueness and gscdump preview before reserving the
 * candidate version; live reads stay on `fromHost` until cutover completes.
 */
export async function beginSiteHostSwitch(input: {
  db: Db
  client: Pick<GscdumpClient, 'getRegisteredHostIdentity' | 'previewRegisteredHost' | 'beginRegisteredHost'>
  siteId: string
  targetHost: string
  now?: Date
}): Promise<BeginSiteHostSwitchResult> {
  const { db, client, siteId, now = new Date() } = input
  const site = await db.select({
    id: sites.id,
    teamId: sites.teamId,
    domain: sites.domain,
    property: sites.property,
    gscdumpSiteId: sites.gscdumpSiteId,
    gscdumpSiteUrl: sites.gscdumpSiteUrl,
  })
    .from(sites)
    .where(eq(sites.id, siteId))
    .get()

  if (!site)
    return { _tag: 'Err', statusCode: 404, reason: 'site-not-found', message: 'Site not found.' }
  if (!site.gscdumpSiteId)
    return { _tag: 'Err', statusCode: 409, reason: 'not-linked', message: 'Connect Google Search Console before switching hosts.' }

  const currentHost = connectedSiteDomain(site)
  const sibling = normalizeApexWwwSiblingTarget(currentHost, input.targetHost)
  if (sibling._tag === 'Err') {
    const message = sibling.reason === 'same-host'
      ? 'This Site already uses that host.'
      : 'Host switches only support switching between an apex domain and its www. sibling.'
    return { _tag: 'Err', statusCode: 400, reason: sibling.reason, message }
  }

  const existingActive = await getActiveSiteHostSwitch(db, site.id)
  if (existingActive) {
    if (existingActive.toHost === sibling.toHost)
      return { _tag: 'Ok', hostSwitch: existingActive, alreadyActive: true }
    return {
      _tag: 'Err',
      statusCode: 409,
      reason: 'switch-in-progress',
      message: `A host switch to ${existingActive.toHost} is already in progress.`,
    }
  }

  if (await hasTeamHostCollision(db, site.teamId, site.id, sibling.toHost)) {
    return {
      _tag: 'Err',
      statusCode: 409,
      reason: 'host-already-registered',
      message: `${sibling.toHost} is already registered as another Site in this Team.`,
    }
  }

  let registration
  let preview
  let candidate
  try {
    registration = await client.getRegisteredHostIdentity(site.gscdumpSiteId)
    const registeredHost = extractRegisteredHost(registration.identity.requestedUrl)
    if (registeredHost !== sibling.fromHost) {
      return {
        _tag: 'Err',
        statusCode: 409,
        reason: 'host-mismatch',
        message: `Search Console currently tracks ${registeredHost ?? 'a different host'} instead of ${sibling.fromHost}.`,
      }
    }

    preview = await client.previewRegisteredHost(site.gscdumpSiteId, {
      requestedUrl: `https://${sibling.toHost}/`,
      catalogSiteId: registration.identity.catalogSiteId,
      window: defaultHostSwitchReportWindow(now),
    })
    if (preview._tag !== 'eligible') {
      const unavailable = preview.reason === 'catalog-unavailable'
      return {
        _tag: 'Err',
        statusCode: unavailable ? 503 : 409,
        reason: preview.reason,
        message: `Cannot switch host right now (${preview.reason}).`,
      }
    }

    candidate = await client.beginRegisteredHost(site.gscdumpSiteId, { preview })
  }
  catch (error: unknown) {
    const mapped = mapGscdumpBeginError(error)
    if (mapped)
      return mapped
    throw error
  }

  const [inserted] = await db.insert(siteHostSwitches)
    .values({
      siteId: site.id,
      teamId: site.teamId,
      gscdumpSiteId: site.gscdumpSiteId,
      fromHost: sibling.fromHost,
      toHost: sibling.toHost,
      candidateVersion: candidate.version,
      originalIdentityJson: JSON.stringify(preview.identity),
      state: 'pending_collection',
      lastError: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  return { _tag: 'Ok', hostSwitch: inserted!, alreadyActive: false }
}

export type AdvanceSiteHostSwitchResult
  = | { _tag: 'Pending', hostSwitch: SiteHostSwitchRow }
    | { _tag: 'Completed', hostSwitch: SiteHostSwitchRow }
    | { _tag: 'Terminal', hostSwitch: SiteHostSwitchRow }

async function failBeforePromotion(input: {
  db: Db
  client: Pick<GscdumpClient, 'abortRegisteredHost'>
  switchRow: SiteHostSwitchRow
  identity: SiteVersionIdentity
  reason: string
  now: Date
}): Promise<AdvanceSiteHostSwitchResult> {
  const { db, client, switchRow, identity, reason, now } = input
  await client.abortRegisteredHost(switchRow.gscdumpSiteId, {
    version: switchRow.candidateVersion,
    identity,
  }).catch((error: unknown) => {
    if (!isRemoteAlreadyClosedError(error))
      logger.warn('[site-host-switch] pre-promote abort failed:', switchRow.siteId, reason, error)
  })
  await db.update(siteHostSwitches)
    .set({ state: 'failed', lastError: reason, updatedAt: now })
    .where(eq(siteHostSwitches.id, switchRow.id))
  return { _tag: 'Terminal', hostSwitch: { ...switchRow, state: 'failed', lastError: reason, updatedAt: now } }
}

/**
 * Advance one active host switch through verify -> pre-promote local safety
 * check -> write-ahead `promoting` -> idempotent remote `promote` -> atomic
 * local D1 cutover. Safe to retry after any crash or D1 blip without stranding
 * the Site in `gsc_site_host_mismatch`.
 */
export async function advanceSiteHostSwitch(input: {
  db: Db
  client: Pick<GscdumpClient, 'getRegisteredHostIdentity' | 'verifyRegisteredHost' | 'promoteRegisteredHost' | 'abortRegisteredHost'>
  switchRow: SiteHostSwitchRow
  now?: Date
}): Promise<AdvanceSiteHostSwitchResult> {
  const { db, client, now = new Date() } = input
  let current = input.switchRow
  const identity = JSON.parse(current.originalIdentityJson) as SiteVersionIdentity

  if (current.state === 'completed')
    return { _tag: 'Completed', hostSwitch: current }
  if (current.state === 'failed' || current.state === 'aborted')
    return { _tag: 'Terminal', hostSwitch: current }

  if (current.state === 'pending_collection') {
    const linkedSite = await db.select({ id: sites.id, teamId: sites.teamId })
      .from(sites)
      .where(and(eq(sites.id, current.siteId), eq(sites.gscdumpSiteId, current.gscdumpSiteId)))
      .get()
    if (!linkedSite)
      return await failBeforePromotion({ db, client, switchRow: current, identity, reason: 'site-unlinked', now })
    if (await hasTeamHostCollision(db, linkedSite.teamId, linkedSite.id, current.toHost))
      return await failBeforePromotion({ db, client, switchRow: current, identity, reason: 'host-already-registered', now })

    try {
      await client.verifyRegisteredHost(current.gscdumpSiteId, {
        version: current.candidateVersion,
        identity,
      })
    }
    catch (error: unknown) {
      const reason = gscdumpErrorReason(error)
      if (reason === 'coverage-incomplete')
        return { _tag: 'Pending', hostSwitch: current }
      if (isRemoteAlreadyClosedError(error)) {
        const nextState = reason === 'candidate-aborted' ? 'aborted' : 'failed'
        const terminalReason = reason ?? 'site_not_found'
        await db.update(siteHostSwitches)
          .set({ state: nextState, lastError: terminalReason, updatedAt: now })
          .where(eq(siteHostSwitches.id, current.id))
        return { _tag: 'Terminal', hostSwitch: { ...current, state: nextState, lastError: terminalReason, updatedAt: now } }
      }
      throw error
    }

    await db.update(siteHostSwitches)
      .set({ state: 'promoting', lastError: null, updatedAt: now })
      .where(and(eq(siteHostSwitches.id, current.id), eq(siteHostSwitches.state, 'pending_collection')))
    current = { ...current, state: 'promoting', lastError: null, updatedAt: now }
  }

  await client.promoteRegisteredHost(current.gscdumpSiteId, {
    version: current.candidateVersion,
    identity,
  })

  const freshRegistration = await client.getRegisteredHostIdentity(current.gscdumpSiteId)
  const liveHost = extractRegisteredHost(freshRegistration.identity.requestedUrl)
  if (liveHost !== current.toHost)
    throw new Error(`gscdump promoted host mismatch: expected ${current.toHost}, got ${liveHost ?? 'unknown'}`)

  const stillLinked = await db.select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.id, current.siteId), eq(sites.gscdumpSiteId, current.gscdumpSiteId)))
    .get()
  if (!stillLinked)
    throw new Error('Site was removed or unlinked before host cutover completed.')

  await db.batch([
    db.update(sites)
      .set({ domain: current.toHost, gscdumpSiteUrl: current.toHost })
      .where(and(eq(sites.id, current.siteId), eq(sites.gscdumpSiteId, current.gscdumpSiteId))),
    db.update(siteHostSwitches)
      .set({ state: 'completed', lastError: null, updatedAt: now })
      .where(eq(siteHostSwitches.id, current.id)),
  ])

  return { _tag: 'Completed', hostSwitch: { ...current, state: 'completed', lastError: null, updatedAt: now } }
}

export async function abortSiteHostSwitch(input: {
  db: Db
  client: Pick<GscdumpClient, 'abortRegisteredHost'>
  siteId: string
  now?: Date
}): Promise<{ _tag: 'Ok', hostSwitch: SiteHostSwitchRow } | { _tag: 'Err', statusCode: 404 | 409, reason: string, message: string }> {
  const { db, client, siteId, now = new Date() } = input
  const active = await getActiveSiteHostSwitch(db, siteId)
  if (!active)
    return { _tag: 'Err', statusCode: 404, reason: 'not-found', message: 'No active host switch found.' }
  if (active.state === 'promoting')
    return { _tag: 'Err', statusCode: 409, reason: 'promoting', message: 'Host switch is already promoting and cannot be aborted.' }

  try {
    await client.abortRegisteredHost(active.gscdumpSiteId, {
      version: active.candidateVersion,
      identity: JSON.parse(active.originalIdentityJson) as SiteVersionIdentity,
    })
  }
  catch (error: unknown) {
    if (!isRemoteAlreadyClosedError(error))
      throw error
  }
  await db.update(siteHostSwitches)
    .set({ state: 'aborted', lastError: null, updatedAt: now })
    .where(eq(siteHostSwitches.id, active.id))
  return { _tag: 'Ok', hostSwitch: { ...active, state: 'aborted', lastError: null, updatedAt: now } }
}

export interface ReconcileSiteHostSwitchesSummary {
  checked: number
  pending: number
  completed: number
  terminal: number
  errors: Array<{ id: string, siteId: string, error: string }>
}

export async function reconcileActiveSiteHostSwitches(input: {
  db: Db
  client: Pick<GscdumpClient, 'getRegisteredHostIdentity' | 'verifyRegisteredHost' | 'promoteRegisteredHost' | 'abortRegisteredHost'>
  now?: Date
}): Promise<ReconcileSiteHostSwitchesSummary> {
  const { db, client, now = new Date() } = input
  const rows = await db.select()
    .from(siteHostSwitches)
    .where(inArray(siteHostSwitches.state, ['pending_collection', 'promoting']))
    .orderBy(siteHostSwitches.createdAt)
    .all()

  const summary: ReconcileSiteHostSwitchesSummary = {
    checked: rows.length,
    pending: 0,
    completed: 0,
    terminal: 0,
    errors: [],
  }

  for (const row of rows) {
    try {
      const outcome = await advanceSiteHostSwitch({ db, client, switchRow: row, now })
      if (outcome._tag === 'Pending')
        summary.pending += 1
      else if (outcome._tag === 'Completed')
        summary.completed += 1
      else
        summary.terminal += 1
    }
    catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      summary.errors.push({ id: row.id, siteId: row.siteId, error: message })
      await db.update(siteHostSwitches)
        .set({ lastError: message.slice(0, 500), updatedAt: now })
        .where(eq(siteHostSwitches.id, row.id))
    }
  }

  return summary
}
