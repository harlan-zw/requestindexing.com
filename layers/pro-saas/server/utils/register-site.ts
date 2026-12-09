import type { H3Event } from 'h3'
import type { SiteSelect } from '~~/layers/core/server/db/schema'
import type { SiteAllowance, SiteAllowanceRefusal } from '#layers/pro-gsc/shared/free-allowance'
import type { SearchConsolePropertyRead, SiteAddress, SitePropertyMatch, SitePropertyRefusal } from '#layers/pro-gsc/shared/site-property'
import type { CanonicalHostSuggestion } from './canonical-host-probe'
import type { CurrentTeamContext } from './require-current-team'
import { and, eq, isNull, or } from 'drizzle-orm'
import { matchGscSite } from 'gscdump'
import { dispatchEvent } from '#domain-events/server'
import { decideSiteConnect } from '#layers/pro-gsc/shared/free-allowance'
import { isStalePropertyRefusal, matchSiteProperty, sitePropertyRefusalMessage } from '#layers/pro-gsc/shared/site-property'
import { sites } from '#layers/pro-saas/server/database'
import { pagePropertyCoversUrl, savedPageMatchesHost } from '#layers/pro-saas/shared/page-task'
import { connectedSiteDomain, parseSiteUrlInput } from '#layers/pro-saas/shared/site-url'
import { emitFirstProEvent } from './pro-events'

export interface RegisterSiteInput {
  /** What the user typed, or the Search Console property the picker handed over. */
  url: string
  propertyUrl?: string
  pageUrl?: string
  /** Keep the requested host without auto-promoting apex <-> www redirects. */
  keepHost?: boolean
}

export interface RegisterSiteDeps {
  /**
   * The caller's Site allowance, read from gscdump. gscdump owns the number
   * and counts every Team the Billing owner owns, so this app keeps no cap of
   * its own. A local per-Team cap used to stand here, and any user could get
   * past it by creating another Team.
   */
  readSiteAllowance: () => Promise<SiteAllowance>
  /**
   * The Search Console properties gscdump holds for the caller's Google
   * account. `refresh` asks gscdump to read Google live instead of its stored
   * copy of the list.
   */
  readSearchConsoleProperties: (options: { refresh: boolean }) => Promise<SearchConsolePropertyRead>
  /**
   * Optional canonical host redirect probe. When a `sc-domain:` property is
   * matched without a pinned page URL, permanent apex <-> `www.` redirects
   * promote the Site target before insert so Request Indexing and gscdump
   * register the canonical host in lockstep.
   */
  probeCanonicalHost?: (host: string) => Promise<CanonicalHostSuggestion | null>
}

export type RegisterSiteResult
  = | { _tag: 'Ok', site: SiteSelect, isNew: boolean }
    | { _tag: 'InvalidUrl', message: string }
    | { _tag: 'AlreadyConnected', site: SiteSelect }
    | { _tag: 'PropertyRefused', refusal: SitePropertyRefusal }
    | { _tag: 'Refused', refusal: SiteAllowanceRefusal }

/** Match on gscdump's stored list, and read Google live once before a refusal it could change. */
async function matchOwnedProperty(
  address: SiteAddress,
  read: RegisterSiteDeps['readSearchConsoleProperties'],
  propertyUrl?: string,
  pageUrl?: string,
): Promise<SitePropertyMatch> {
  const match = (value: SearchConsolePropertyRead): SitePropertyMatch => {
    if (!propertyUrl || value._tag !== 'Loaded')
      return matchSiteProperty(address, value)
    const properties = value.properties.filter(property => property.siteUrl === propertyUrl && (!pageUrl || (savedPageMatchesHost(pageUrl, address.domain) && pagePropertyCoversUrl(pageUrl, property.siteUrl))))
    return properties.length
      ? matchSiteProperty(address, { _tag: 'Loaded', properties })
      : { _tag: 'Refused', refusal: { reason: 'not_owned', message: sitePropertyRefusalMessage('not_owned', address.domain) } }
  }
  const stored = match(await read({ refresh: false }))
  if (stored._tag === 'Matched' || !isStalePropertyRefusal(stored.refusal.reason))
    return stored
  return match(await read({ refresh: true }))
}

/**
 * Register a Site from its address, once the caller's Google account holds a
 * verified Search Console property for it.
 *
 * nuxtseo.com registers the address first and matches a property later,
 * because a nuxtseo.com Site has value without Search Console. A Site here has
 * none: every page reads it through gscdump. Registering first let an address
 * the account did not own read as "Connected" (the 2026-10-01 replay), so the
 * property is matched before the row exists. The `pro:site:added` listener in
 * pro-gsc then registers that property with gscdump.
 */
export async function registerSite(
  event: H3Event,
  ctx: CurrentTeamContext,
  input: RegisterSiteInput,
  deps: RegisterSiteDeps,
): Promise<RegisterSiteResult> {
  const { db, caller, team } = ctx

  const parsed = parseSiteUrlInput(input.url)
  if (parsed._tag === 'Err')
    return { _tag: 'InvalidUrl', message: parsed.message }

  const candidates = await db.select()
    .from(sites)
    .where(and(eq(sites.teamId, team.teamId), or(eq(sites.domain, parsed.domain), isNull(sites.domain))))
    .all()
  const existing = candidates.find(site => connectedSiteDomain(site) === parsed.domain)
  if (existing)
    return { _tag: 'AlreadyConnected', site: existing }

  const match = await matchOwnedProperty(parsed, deps.readSearchConsoleProperties, input.propertyUrl, input.pageUrl)
  if (match._tag === 'Refused')
    return { _tag: 'PropertyRefused', refusal: match.refusal }

  let target = parsed
  if (deps.probeCanonicalHost && !input.pageUrl && !input.keepHost && match.property.siteUrl.startsWith('sc-domain:')) {
    const redirect = await deps.probeCanonicalHost(parsed.domain)
    if (redirect && redirect.to !== parsed.domain && matchGscSite(`https://${redirect.to}`, match.property.siteUrl)) {
      target = { _tag: 'Ok', domain: redirect.to, origin: `https://${redirect.to}` }
      const targetCandidates = await db.select()
        .from(sites)
        .where(and(eq(sites.teamId, team.teamId), or(eq(sites.domain, target.domain), isNull(sites.domain))))
        .all()
      const existingTarget = targetCandidates.find(site => connectedSiteDomain(site) === target.domain)
      if (existingTarget)
        return { _tag: 'AlreadyConnected', site: existingTarget }
    }
  }

  // nuxtseo.com checks its site cap before the insert, and so does this. A
  // full Free allowance refuses here, before a local row exists that gscdump
  // would refuse to link. gscdump refuses again at registration, so an
  // allowance this read cannot see never blocks a Site.
  const decision = decideSiteConnect(await deps.readSiteAllowance())
  if (decision._tag === 'Refuse')
    return { _tag: 'Refused', refusal: decision.refusal }

  // `onConflictDoNothing` rather than a bare insert: the read above and the
  // insert are two statements, so a double submit could land both and answer
  // the second with a raw constraint error the user reads as a 500. Losing the
  // race now means the other request already connected the site.
  const [site] = await db.insert(sites).values({
    teamId: team.teamId,
    ownerId: caller.user.id,
    // `property` is the Search Console identifier once a property is linked. It
    // starts as the address so the column is never null for a Site whose
    // property has not been matched yet.
    property: target.origin,
    domain: target.domain,
    active: true,
  }).onConflictDoNothing().returning()

  if (!site) {
    const raced = await db.select()
      .from(sites)
      .where(and(eq(sites.teamId, team.teamId), eq(sites.domain, target.domain)))
      .get()
    if (raced)
      return { _tag: 'AlreadyConnected', site: raced }
    throw new Error('Failed to create site')
  }

  // Record the funnel milestone. The Site row is committed here, and an
  // `AlreadyConnected` or a failure returned before this point. `emitFirstProEvent`
  // never throws, so registration keeps its own failure modes.
  await emitFirstProEvent(db, caller.user.id, 'site_added', { domain: target.domain })

  // Fan out so Search Console links the property matched above. The listener
  // is isolated, so a gscdump failure leaves the Site connected and unlinked,
  // and the reconcile links it later.
  await dispatchEvent('pro:site:added', {
    event,
    siteId: site.id,
    teamId: team.teamId,
    url: target.origin,
    userId: caller.user.id,
    isNew: true,
    gscProperty: {
      siteUrl: match.property.siteUrl,
      permissionLevel: match.property.permissionLevel,
      registered: match.property.registered,
      ...(match.property.siteId && { siteId: match.property.siteId }),
    },
  })

  return { _tag: 'Ok', site, isNew: true }
}
