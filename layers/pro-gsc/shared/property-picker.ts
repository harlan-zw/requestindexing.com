// The Search Console property list on Connect a Site, as one tagged state.
//
// Ported from nuxtseo.com `apps/pro/app/components/pro/ProSiteAddForm.vue`
// (the `gsc` entry mode): loading, provisioning, reconnect, a failed read, no
// properties, every property already added, and the list. Upstream keeps the
// branches inline in the template; here they are a pure function, so the
// wizard's skip and the template read one answer.

import { detectPreviewSiteSignals, isFreeProductionHost } from '@nuxtseo/pro-shell/shared/preview-site'
import { isVerifiedGscPermission, pickBestGscProperty } from 'gscdump'
import { pagePropertyCoversUrl } from '#layers/pro-saas/shared/page-task'
import { parseSiteUrlInput } from '#layers/pro-saas/shared/site-url'

type QueryStatus = 'idle' | 'pending' | 'success' | 'error'

/** The fields of `/api/pro/gsc-properties` the picker reads. */
export interface PropertyPickerResponse {
  connected: boolean
  properties: ReadonlyArray<{ siteUrl: string, permissionLevel: string }>
  error?: { reason: string, message: string }
}

export interface PickerProperty {
  siteUrl: string
  domain: string
  /** Google lists the property for this account but has not verified it. */
  verified: boolean
  /** Ephemeral preview or staging mirror demoted below real production hosts. */
  preview: boolean
  /** Folder URL-prefix property with no covering whole-host property. */
  folderOnly?: true
}

export type PropertyPickerState
  = | { _tag: 'Loading' }
    /** No gscdump connection: there is no list to read. */
    | { _tag: 'NotConnected' }
    | { _tag: 'Provisioning', message: string }
    /** The grant is dead or lacks Search Console. Only a new Google grant clears it. */
    | { _tag: 'Reconnect', message: string }
    | { _tag: 'Failed', message: string }
    /** The Google account holds no Search Console property at all. */
    | { _tag: 'NoProperties' }
    /** Every property is already a Site of this Team. */
    | { _tag: 'AllConnected' }
    | { _tag: 'Properties', properties: PickerProperty[] }

export interface PropertyPickerInput {
  /** The property read. A re-read keeps `data` at the last answer until it lands. */
  queryStatus: QueryStatus
  data: PropertyPickerResponse | null | undefined
  /** The Team's Sites answered at least once. */
  sitesLoaded: boolean
  /** The bare hosts of the Team's connected Sites. */
  connectedDomains: ReadonlySet<string>
}

const READ_FAILED = 'Request Indexing could not read your Search Console properties. Try again.'

// The reason codes `/api/pro/gsc-properties` answers with. The same four ask
// for a reconnect on nuxtseo.com.
const RECONNECT_REASONS: ReadonlySet<string> = new Set([
  'MISSING_REFRESH_TOKEN',
  'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
  'AUTH_EXPIRED',
  'GSCDUMP_NOT_CONNECTED',
])

// Google can list one site as a Domain property and as URL-prefix properties.
// Two rows with one label make the choice impossible to read, so one row per
// host, the Domain property first, as on nuxtseo.com. A path-scoped URL-prefix
// property sorts last, as on gscdump.com, so a wider property for the host wins
// whatever order Google lists them in.
function rank(siteUrl: string): number {
  if (siteUrl.startsWith('sc-domain:'))
    return 0
  return (siteUrl.startsWith('https://') ? 1 : 2) + (isPathScopedProperty(siteUrl) ? 2 : 0)
}

/**
 * A URL-prefix property with a path, such as `https://example.com/blog/`.
 * Ported from gscdump.com `isPathScopedProperty` (#1681).
 */
export function isPathScopedProperty(siteUrl: string): boolean {
  if (siteUrl.startsWith('sc-domain:'))
    return false
  const url = URL.parse(siteUrl)
  return url !== null && url.pathname !== '/'
}

function isConnectableProperty(property: PickerProperty): boolean {
  return property.verified && !property.folderOnly
}

// AI builder previews. A site there is a draft even with no custom domain.
// `@nuxtseo/pro-shell` knows `.lovable.app` but not `.bolt.host`.
const EXTRA_PREVIEW_SUFFIXES = [
  '.lovable.app',
  '.bolt.host',
] as const

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '')
}

function hasHostSuffix(host: string, suffixes: readonly string[]): boolean {
  return suffixes.some(suffix => host.endsWith(suffix) && host.length > suffix.length)
}

/**
 * True when a host looks like an ephemeral preview or staging mirror.
 * `listedHosts` are the hosts of every property in the account, connected or
 * not: a free host such as `*.github.io` is a mirror only next to a custom
 * domain, as on gscdump.com. Another free host or an AI builder draft is not
 * a custom domain.
 */
export function isPreviewMirrorHost(host: string, listedHosts: readonly string[]): boolean {
  const lower = normalizeHost(host)
  if (!lower)
    return false
  if (hasHostSuffix(lower, EXTRA_PREVIEW_SUFFIXES))
    return true
  // Sibling hosts decide only for a free host. Elsewhere they would turn a
  // live `beta.` or `dev.` subdomain next to its apex into a preview.
  const teamSiteUrls = isFreeProductionHost(lower)
    ? listedHosts.filter(listed => !hasHostSuffix(normalizeHost(listed), EXTRA_PREVIEW_SUFFIXES))
    : undefined
  return detectPreviewSiteSignals({ url: lower, teamSiteUrls }).classification === 'likely_preview'
}

function bareHost(domain: string): string {
  return domain.startsWith('www.') ? domain.slice(4) : domain
}

function wholeHostPropertyCoversDomain(siteUrl: string, domain: string): boolean {
  if (isPathScopedProperty(siteUrl))
    return false
  const parsed = parseSiteUrlInput(siteUrl)
  if (parsed._tag !== 'Ok')
    return false
  if (siteUrl.startsWith('sc-domain:'))
    return domain === parsed.domain || domain.endsWith(`.${parsed.domain}`)
  return domain === parsed.domain
}

function pickerProperties(response: PropertyPickerResponse, connectedDomains: ReadonlySet<string>): PickerProperty[] {
  const parsedProperties = response.properties.map(property => ({ property, parsed: parseSiteUrlInput(property.siteUrl) }))
  const listedHosts = parsedProperties.flatMap(({ parsed }) => parsed._tag === 'Ok' ? [parsed.domain] : [])
  const hostProperties = response.properties.filter(property => !isPathScopedProperty(property.siteUrl))
  const byDomain = new Map<string, { row: PickerProperty, ownVerified: boolean }>()
  for (const { property, parsed } of parsedProperties) {
    if (parsed._tag === 'Err' || connectedDomains.has(parsed.domain))
      continue
    const pathScoped = isPathScopedProperty(property.siteUrl)
    const coveringHosts = hostProperties.filter(candidate => wholeHostPropertyCoversDomain(candidate.siteUrl, parsed.domain))
    const coveringHost = pickBestGscProperty(parsed.origin, coveringHosts)
    const ownVerified = isVerifiedGscPermission(property.permissionLevel)
    const candidate: PickerProperty = {
      siteUrl: property.siteUrl,
      domain: parsed.domain,
      verified: coveringHost ? isVerifiedGscPermission(coveringHost.permissionLevel) : ownVerified,
      preview: isPreviewMirrorHost(parsed.domain, listedHosts),
      ...(pathScoped && !coveringHost ? { folderOnly: true as const } : {}),
    }
    const current = byDomain.get(parsed.domain)
    const currentPathScoped = current ? isPathScopedProperty(current.row.siteUrl) : false
    // Whole-host properties beat folder properties, then own verification beats unverified, then wider property wins.
    if (!current
      || (!pathScoped && currentPathScoped)
      || (pathScoped === currentPathScoped && (
        (ownVerified && !current.ownVerified)
        || (ownVerified === current.ownVerified && rank(candidate.siteUrl) < rank(current.row.siteUrl))
      ))) {
      byDomain.set(parsed.domain, { row: candidate, ownVerified })
    }
  }
  // Connectable whole-host rows sort first; an apex and its www sibling stay together.
  return [...byDomain.values()].map(entry => entry.row).sort((a, b) =>
    Number(isConnectableProperty(b)) - Number(isConnectableProperty(a))
    || Number(b.verified) - Number(a.verified)
    || Number(a.preview) - Number(b.preview)
    || bareHost(a.domain).localeCompare(bareHost(b.domain))
    || a.domain.localeCompare(b.domain),
  )
}

/** An apex row and its `www` row, both in the list. */
export interface ApexWwwPair {
  apex: PickerProperty
  www: PickerProperty
}

/**
 * The apex and `www` hosts listed as two rows. Request Indexing inspects one
 * exact host, so the reader must pick the one the site redirects to. Ported
 * from gscdump.com `detectApexWwwSiblingWarning`, shown before the choice.
 */
export function apexWwwPairs(properties: readonly PickerProperty[]): ApexWwwPair[] {
  const hostRows = properties.filter(property => !property.folderOnly)
  const byDomain = new Map(hostRows.map(property => [property.domain, property]))
  return hostRows.flatMap((apex) => {
    const www = apex.domain.startsWith('www.') ? undefined : byDomain.get(`www.${apex.domain}`)
    return www ? [{ apex, www }] : []
  })
}

/** The answer of `/api/pro/gsc-host-check` for one host. */
export type HostRedirectCheck
  = | { _tag: 'Redirects', from: string, to: string }
    | { _tag: 'NoRedirect' }
    /** The check was refused or could not run: the host's redirect is unknown. */
    | { _tag: 'Failed' }

/** The redirect checks of both hosts of a pair. */
export type CanonicalHostProbe
  = | { _tag: 'Pending' }
    /** Each permanent redirect found, from host to host. */
    | { _tag: 'Settled', redirects: ReadonlyMap<string, string> }
    /** A check failed and no redirect between the two hosts was found. */
    | { _tag: 'Failed' }

function redirectsInsidePair(pair: ApexWwwPair, redirects: ReadonlyMap<string, string>): boolean {
  return redirects.get(pair.apex.domain) === pair.www.domain || redirects.get(pair.www.domain) === pair.apex.domain
}

/**
 * The checks of a pair as one probe. A redirect from one host to the other
 * decides, even when the other check failed. Otherwise one failed check
 * leaves the canonical host unknown.
 */
export function settlePairProbe(pair: ApexWwwPair, checks: readonly HostRedirectCheck[]): CanonicalHostProbe {
  const redirects = new Map(checks.flatMap(check => check._tag === 'Redirects' ? [[check.from, check.to] as const] : []))
  if (!redirectsInsidePair(pair, redirects) && checks.some(check => check._tag === 'Failed'))
    return { _tag: 'Failed' }
  return { _tag: 'Settled', redirects }
}

/** The row to mark Recommended, and whether a redirect found it. */
export interface PairRecommendation {
  row: PickerProperty
  /** `Redirect`: the other host redirects here. `Fallback`: no redirect was found. */
  reason: 'Redirect' | 'Fallback'
}

/**
 * The row of a pair to mark Recommended. A permanent redirect decides. With
 * no redirect found, a Domain property wins, because connecting it checks the
 * redirect again, and then the `www` row. Nothing is recommended while the
 * check runs, when it failed, or when the pick is not verified for this
 * Google account.
 */
export function recommendedPairRow(pair: ApexWwwPair, probe: CanonicalHostProbe): PairRecommendation | null {
  if (probe._tag !== 'Settled')
    return null
  const recommendation: PairRecommendation = probe.redirects.get(pair.apex.domain) === pair.www.domain
    ? { row: pair.www, reason: 'Redirect' }
    : probe.redirects.get(pair.www.domain) === pair.apex.domain
      ? { row: pair.apex, reason: 'Redirect' }
      : { row: [pair.apex, pair.www].find(row => row.siteUrl.startsWith('sc-domain:')) ?? pair.www, reason: 'Fallback' }
  return isConnectableProperty(recommendation.row) ? recommendation : null
}

export const RECOMMENDED_PROPERTY_LABEL = 'Recommended'

/**
 * The property to lead with, as gscdump.com's single-property fast lane does
 * (#1681): the only verified whole-host row in the list. An apex and www pair
 * is two rows, so the Recommended badge decides there. A preview mirror is
 * never the lead, and a verified one next to a production host makes two rows
 * to choose from.
 */
export function singleConnectableProperty(properties: readonly PickerProperty[]): PickerProperty | null {
  const connectable = properties.filter(isConnectableProperty)
  const only = connectable.length === 1 ? connectable[0]! : null
  return only && !only.preview ? only : null
}

/**
 * COPY.md, Connect a Site assets: the line above the single property action.
 * The list leaves out connected Sites and merges a host's properties, so the
 * line counts what is left to connect, never the account.
 */
export const SINGLE_PROPERTY_DETAIL = 'One verified Search Console property is ready to connect.'

/** COPY.md, Connect a Site assets: the single property action. */
export function singlePropertyAction(domain: string): string {
  return `Connect ${domain}`
}

/**
 * COPY.md, Connect a Site assets: the one notice for a pair. It names the
 * recommended host, and claims a redirect only when the check found one.
 */
export function apexWwwNotice(pair: ApexWwwPair, recommendation: PairRecommendation | null): string {
  const lead = `Search Console lists ${pair.apex.domain} and ${pair.www.domain}. Request Indexing inspects only the host you connect.`
  if (!recommendation)
    return `${lead} Connect the host your site redirects to.`
  if (recommendation.reason === 'Redirect')
    return `${lead} Connect ${recommendation.row.domain}, the host your site redirects to.`
  return `${lead} Request Indexing found no permanent redirect between them. Connect ${recommendation.row.domain}.`
}

export function projectPropertyPicker(input: PropertyPickerInput): PropertyPickerState {
  if (input.queryStatus === 'error')
    return { _tag: 'Failed', message: READ_FAILED }
  // Only the first read shows Loading. Refresh, a connect, and the realtime
  // resync each re-read the list, and the answer stays on screen until the new
  // one lands. Before this, the resync about 3 s after load put the list back
  // to Loading for a second full read. Until the Team's Sites answer, a
  // connected property would show as connectable, so the list waits for them.
  const data = input.data
  if (!data || !input.sitesLoaded)
    return { _tag: 'Loading' }
  if (!data.connected)
    return { _tag: 'NotConnected' }
  if (data.error) {
    if (data.error.reason === 'USER_PROVISIONING')
      return { _tag: 'Provisioning', message: data.error.message }
    if (RECONNECT_REASONS.has(data.error.reason))
      return { _tag: 'Reconnect', message: data.error.message }
    return { _tag: 'Failed', message: data.error.message || READ_FAILED }
  }
  if (!data.properties.length)
    return { _tag: 'NoProperties' }
  const properties = pickerProperties(data, input.connectedDomains)
  return properties.length ? { _tag: 'Properties', properties } : { _tag: 'AllConnected' }
}

export const PROPERTY_PICKER_FILTER_THRESHOLD = 8
export const CONNECTED_SITES_COLLAPSE_THRESHOLD = 5

export type PropertyKindLabel = 'Domain' | 'URL prefix'

/** Plain-English label distinguishing Search Console property types. */
export function propertyKindLabel(siteUrl: string): PropertyKindLabel {
  return siteUrl.startsWith('sc-domain:') ? 'Domain' : 'URL prefix'
}

/** Case-insensitive filter over connectable properties by domain, raw property URL, or type label. */
export function filterPickerProperties(properties: readonly PickerProperty[], query: string): PickerProperty[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized)
    return [...properties]
  return properties.filter(property =>
    property.domain.toLowerCase().includes(normalized)
    || property.siteUrl.toLowerCase().includes(normalized)
    || propertyKindLabel(property.siteUrl).toLowerCase().includes(normalized)
    || (property.preview && ('preview'.includes(normalized) || 'staging'.includes(normalized))),
  )
}

export type ConnectRedirectGuard
  = | { readonly _tag: 'already-connected', readonly from: string, readonly to: string }
    | { readonly _tag: 'connect-target', readonly from: string, readonly to: string, readonly targetSiteUrl: string }
    | { readonly _tag: 'verify-target', readonly from: string, readonly to: string }

function verifiedPropertyCoversTargetOrigin(siteUrl: string, targetHost: string): boolean {
  const normalizedTarget = targetHost.trim().toLowerCase().replace(/\.+$/, '')
  if (!normalizedTarget)
    return false
  return pagePropertyCoversUrl(`https://${normalizedTarget}/`, siteUrl)
}

/**
 * Classifies what Connect a Site should recommend when a chosen host
 * permanently redirects to its apex/www sibling or a migrated custom domain.
 */
export function resolveConnectRedirectGuard(input: {
  readonly from: string
  readonly to: string
  readonly properties: ReadonlyArray<{ siteUrl: string, permissionLevel: string }>
  readonly connectedDomains: ReadonlySet<string>
}): ConnectRedirectGuard {
  if (input.connectedDomains.has(input.to))
    return { _tag: 'already-connected', from: input.from, to: input.to }
  const covering = input.properties
    .filter(property => isVerifiedGscPermission(property.permissionLevel) && verifiedPropertyCoversTargetOrigin(property.siteUrl, input.to))
    .sort((a, b) => rank(a.siteUrl) - rank(b.siteUrl))
  const best = covering[0]
  if (best)
    return { _tag: 'connect-target', from: input.from, to: input.to, targetSiteUrl: best.siteUrl }
  return { _tag: 'verify-target', from: input.from, to: input.to }
}

/**
 * Whether the picker leaves nothing to connect right now. The wizard offers
 * "Skip and connect it later" on this, the way nuxtseo.com reveals its skip
 * after a Site fails. A list still loading or an account still provisioning
 * in gscdump blocks nothing yet.
 */
export function propertyPickerBlocksConnect(state: PropertyPickerState): boolean {
  if (state._tag === 'Loading' || state._tag === 'Provisioning')
    return false
  if (state._tag === 'Properties')
    return !state.properties.some(isConnectableProperty)
  return true
}
