// The setup offers on the dashboard home and on a Site's page. The home shows
// the shell's Bing and Add another Site offers and Request Indexing's own
// IndexNow and Watched URLs offers. A Site's page shows that Site's IndexNow
// and Watched URLs offers. Each Setup completion comes from a read this app
// already makes. Pure, so the rules are tested without a Nuxt app.
import type { ProShellCopy } from '@nuxtseo/pro-shell/shared/copy'
import type { ProShellRouteMap } from '@nuxtseo/pro-shell/shared/routes'
import type { SetupCompletion, SetupOffer } from '@nuxtseo/pro-shell/shared/setup-offers'
import type { BingIntegrationState } from '#layers/pro-gsc/app/utils/bing-integration-view'
import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import type { REQUEST_INDEXING_SETUP_OFFER_COPY } from '../pro-shell'
import { buildSharedSetupOffers, SETUP_COMPLETE, SETUP_PENDING, SETUP_RECONNECT, SETUP_UNAVAILABLE, SETUP_UNKNOWN } from '@nuxtseo/pro-shell/shared/setup-offers'
import { detectUnsupportedIndexNowHost } from '#layers/indexing/shared/indexnow-onboarding'
import { expandProSiteRoute, proSiteFeatureManifest } from '#layers/pro-features/shared/manifest'

/**
 * Bing, from the Integrations row's state. `connect` is owed only while no
 * Site is linked, and a connection Bing stopped accepting asks to reconnect.
 * A flag that is off, an account gscdump does not offer Bing to, and a failed
 * read all show no card.
 */
export function bingSetupCompletion(state: BingIntegrationState): SetupCompletion {
  switch (state._tag) {
    case 'checking':
      return SETUP_UNKNOWN
    case 'unavailable':
    case 'not-offered':
    case 'read-failed':
      return SETUP_UNAVAILABLE
    case 'ready':
      if (state.summary.pending === 'reconnect')
        return SETUP_RECONNECT
      return state.summary.pending === 'connect' ? SETUP_PENDING : SETUP_COMPLETE
  }
}

/**
 * Connect another Site, from the Site count and the Free allowance gscdump
 * reports. With no Site, the setup card offers the first one instead. A full
 * allowance has no room for another. An account with no meter has no cap.
 * An unread allowance waits (`unknown`); a failed or unavailable read hides
 * only this offer (`unavailable`) so the other Next steps still show.
 */
export function anotherSiteCompletion(input: { siteCount: number, allowance: FreeAllowanceView | null }): SetupCompletion {
  if (input.siteCount === 0)
    return SETUP_UNAVAILABLE
  const allowance = input.allowance
  if (!allowance)
    return SETUP_UNKNOWN
  if (allowance._tag === 'Unavailable')
    return SETUP_UNAVAILABLE
  if (allowance._tag === 'Hidden')
    return SETUP_PENDING
  const { used, allowance: limit } = allowance.entitlements.meters.sites
  return used < limit ? SETUP_PENDING : SETUP_COMPLETE
}

/**
 * One engine read for the Site the IndexNow and Watched URLs offers open: the
 * first Site linked to gscdump on the dashboard home, or the Site in view on a
 * Site's page. `no-site` means no Site linked to gscdump. `read-only` is a
 * Team role that cannot set up either one, so no read runs.
 */
export type SetupSiteRead<T>
  = | { readonly _tag: 'no-site' }
    | { readonly _tag: 'read-only' }
    | { readonly _tag: 'checking' }
    | { readonly _tag: 'read-failed' }
    | { readonly _tag: 'ready', readonly value: T }

// A failed read shows no card rather than a guess, and never holds the other
// cards back: only `checking` waits.
function siteReadCompletion<T>(read: SetupSiteRead<T>, done: (value: T) => boolean): SetupCompletion {
  switch (read._tag) {
    case 'checking':
      return SETUP_UNKNOWN
    case 'no-site':
    case 'read-only':
    case 'read-failed':
      return SETUP_UNAVAILABLE
    case 'ready':
      return done(read.value) ? SETUP_COMPLETE : SETUP_PENDING
  }
}

function normalizeOfferHost(raw: string | null | undefined): string | null {
  if (!raw)
    return null
  const trimmed = raw.trim().replace(/^sc-domain:/i, '')
  if (!trimmed)
    return null
  try {
    return new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname
  }
  catch {
    return trimmed.replace(/\/.*$/, '')
  }
}

/** True when a Site host (such as Blogger `.blogspot.com`) cannot verify an IndexNow root key file. */
export function isIndexNowUnsupportedHost(host: string | null | undefined): boolean {
  const normalized = normalizeOfferHost(host)
  return normalized ? detectUnsupportedIndexNowHost(normalized) !== null : false
}

/**
 * IndexNow, until the Site's key is verified. Verifying turns automatic
 * sending on (gscdump.com ADR-0031), so a reader who later turns it off chose
 * to, and the offer does not return. Hosted platforms that cannot serve root
 * key files (such as Blogger `.blogspot.com`) suppress the offer.
 */
export function indexNowSetupCompletion(read: SetupSiteRead<{ readonly _tag: string, readonly host?: string | null }>): SetupCompletion {
  if (read._tag === 'ready' && isIndexNowUnsupportedHost(read.value.host))
    return SETUP_UNAVAILABLE
  return siteReadCompletion(read, connection => connection._tag === 'connected')
}

/** Watched URLs, until the Site watches at least one URL. */
export function watchedUrlsSetupCompletion(read: SetupSiteRead<{ readonly watched: readonly unknown[] }>): SetupCompletion {
  return siteReadCompletion(read, record => record.watched.length > 0)
}

/** The Setup completion of Request Indexing's own offers for one Site. */
export interface SiteSetupCompletion {
  readonly indexNow: SetupCompletion
  readonly watchedUrls: SetupCompletion
}

/**
 * Request Indexing's IndexNow and Watched URLs offers, opening the pages of the
 * Site with this app id. IndexNow comes first, because it is the channel a Site
 * can send through today. Watched URLs sits between the shell's Bing and Add
 * another Site offers.
 */
function siteOffers(input: {
  copy: typeof REQUEST_INDEXING_SETUP_OFFER_COPY
  siteId: string
  siteHost?: string | null
  dismissKey: (key: string) => string
  completion: SiteSetupCompletion
}): SetupOffer[] {
  const route = (feature: 'indexing.indexnow' | 'indexing.watched') => expandProSiteRoute(proSiteFeatureManifest[feature].route, input.siteId)
  const indexNowCompletion = isIndexNowUnsupportedHost(input.siteHost) ? SETUP_UNAVAILABLE : input.completion.indexNow
  return [
    {
      key: 'indexnow',
      dismissKey: input.dismissKey('indexnow'),
      ...input.copy.indexNow,
      action: { _tag: 'Link', to: route('indexing.indexnow') },
      marks: [{ _tag: 'Icon', icon: 'i-lucide-send' }],
      accent: 'var(--color-orange-500)',
      priority: 2,
      completion: indexNowCompletion,
    },
    {
      key: 'watched-urls',
      dismissKey: input.dismissKey('watched-urls'),
      ...input.copy.watchedUrls,
      action: { _tag: 'Link', to: route('indexing.watched') },
      marks: [{ _tag: 'Icon', icon: 'i-lucide-clock' }],
      accent: 'var(--color-violet-500)',
      priority: 5,
      completion: input.completion.watchedUrls,
    },
  ]
}

/** Stable key and account-scoped dismissal key for the Beta feedback Setup offer. */
export const BETA_FEEDBACK_OFFER_KEY = 'beta-feedback'

/**
 * Beta feedback invitation shown on both app landing pages (dashboard home and
 * Site Search Console overview). Account-scoped dismissal hides it across both.
 */
export function buildBetaFeedbackOffer(input: {
  readonly copy: typeof REQUEST_INDEXING_SETUP_OFFER_COPY['betaFeedback']
  readonly cta: string
}): SetupOffer {
  return {
    key: BETA_FEEDBACK_OFFER_KEY,
    dismissKey: BETA_FEEDBACK_OFFER_KEY,
    title: input.copy.title,
    body: input.copy.body,
    cta: input.cta,
    action: { _tag: 'Run', pending: false },
    marks: [{ _tag: 'Icon', icon: 'message' }],
    accent: 'var(--ui-bg-accented)',
    // Sits after actionable setup offers (IndexNow 2, Bing 3, Watched URLs 5, Connect another Site 13).
    priority: 20,
    completion: SETUP_PENDING,
  }
}

export interface OverviewSetupOfferInput {
  readonly routes: ProShellRouteMap
  readonly shellCopy: ProShellCopy['setupOffers']
  readonly copy: typeof REQUEST_INDEXING_SETUP_OFFER_COPY
  readonly feedbackAction: string
  /** The app's own id of the Site the IndexNow and Watched URLs offers open, never its gscdump id. Null with no linked Site. */
  readonly siteId: string | null
  /** Target Site host or property URL, used to suppress unsupported IndexNow offers (such as `.blogspot.com`). */
  readonly siteHost?: string | null
  readonly completion: SiteSetupCompletion & {
    readonly bing: SetupCompletion
    readonly anotherSite: SetupCompletion
  }
}

/**
 * Every offer the dashboard home can show. Actionable indexing offers lead
 * (Bing reconnect at -1, IndexNow at 2, Bing at 3, Watched URLs at 5, Connect
 * another Site at 13), and Beta feedback sits last at 20. The shell's agent
 * skill, MCP and API offers get no completion, so they never show (COPY.md,
 * "Dashboard shell assets"). The IndexNow and Watched URLs offers open the
 * first Site linked to gscdump, and one dismissal hides each across the home.
 */
export function buildOverviewSetupOffers(input: OverviewSetupOfferInput): SetupOffer[] {
  const { completion, siteId, siteHost } = input
  const feedback = buildBetaFeedbackOffer({ copy: input.copy.betaFeedback, cta: input.feedbackAction })
  const shared = buildSharedSetupOffers({
    routes: input.routes,
    copy: input.shellCopy,
    site: null,
    completion: { 'bing': completion.bing, 'another-site': completion.anotherSite },
  })
  if (!siteId)
    return [...shared, feedback]
  return [...shared, ...siteOffers({ copy: input.copy, siteId, siteHost, dismissKey: key => key, completion }), feedback]
}

export interface SiteSetupOfferInput {
  readonly copy: typeof REQUEST_INDEXING_SETUP_OFFER_COPY
  readonly feedbackAction: string
  /** The app's own id of the Site in view, never its gscdump id. */
  readonly siteId: string
  /** Site host or property URL, used to suppress unsupported IndexNow offers (such as `.blogspot.com`). */
  readonly siteHost?: string | null
  readonly completion: SiteSetupCompletion
}

/**
 * The offers on a Site's page: that Site's IndexNow and Watched URLs before
 * Beta feedback, until each is complete. A one-Site account lands there instead
 * of the dashboard home, so this is where it meets them. nuxtseo.com's Site
 * page draws a Site's own Setup offers the same way.
 *
 * Site-scoped dismissals name the Site, so dismissing one Site's card leaves
 * the next Site's card in place. The beta feedback card stays account-scoped.
 */
export function buildSiteSetupOffers(input: SiteSetupOfferInput): SetupOffer[] {
  const feedback = buildBetaFeedbackOffer({ copy: input.copy.betaFeedback, cta: input.feedbackAction })
  return [...siteOffers({ ...input, dismissKey: key => `${key}:${input.siteId}` }), feedback]
}
