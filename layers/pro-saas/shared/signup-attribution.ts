import { PERMANENT_REDIRECTS, PRERENDERED_PAGE_PATHS } from '~~/shared/routes'

export const SIGNUP_TOUCH_COOKIE = 'pro-first-touch'
const landingPaths = ['/', '/tools', '/guides', '/comparisons', '/pro/onboarding', '/pro/dashboard', '/login', '/auth'] as const
type LandingPath = typeof landingPaths[number]
const landingPathSet = new Set<string>(landingPaths)
const CAMPAIGN_TOKEN_RE = /^[a-z0-9._+-]+$/
const DOMAIN_RE = /^[a-z0-9.-]+$/
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

export type SignupTouch
  = | {
    _tag: 'campaign'
    landingPath: LandingPath
    capturedAt: string
    utmSource: string
    utmMedium?: string
    utmCampaign?: string
    utmContent?: string
    utmTerm?: string
    referrerDomain?: string
  }
  | {
    _tag: 'referral'
    landingPath: LandingPath
    capturedAt: string
    referrerDomain: string
  }
  | {
    _tag: 'direct'
    landingPath: LandingPath
    capturedAt: string
  }

function isCampaignToken(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= max && CAMPAIGN_TOKEN_RE.test(value)
}

function isDomain(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 253 && DOMAIN_RE.test(value)
}

function isIsoDatetime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_RE.test(value) && !Number.isNaN(Date.parse(value))
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every(key => allowed.has(key))
}

const DIRECT_KEYS = new Set(['_tag', 'landingPath', 'capturedAt'])
const REFERRAL_KEYS = new Set(['_tag', 'landingPath', 'capturedAt', 'referrerDomain'])
const CAMPAIGN_KEYS = new Set(['_tag', 'landingPath', 'capturedAt', 'utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm', 'referrerDomain'])

function parseSignupTouch(value: unknown): SignupTouch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return null
  const record = value as Record<string, unknown>
  const { _tag, landingPath, capturedAt } = record
  if (typeof landingPath !== 'string' || !landingPathSet.has(landingPath) || !isIsoDatetime(capturedAt))
    return null
  const validLanding = landingPath as LandingPath
  if (_tag === 'direct') {
    return hasOnlyKeys(record, DIRECT_KEYS)
      ? { _tag: 'direct', landingPath: validLanding, capturedAt }
      : null
  }
  if (_tag === 'referral') {
    return hasOnlyKeys(record, REFERRAL_KEYS) && isDomain(record.referrerDomain)
      ? { _tag: 'referral', landingPath: validLanding, capturedAt, referrerDomain: record.referrerDomain }
      : null
  }
  if (_tag === 'campaign') {
    if (!hasOnlyKeys(record, CAMPAIGN_KEYS) || !isCampaignToken(record.utmSource, 80))
      return null
    if (record.utmMedium !== undefined && !isCampaignToken(record.utmMedium, 80))
      return null
    if (record.utmCampaign !== undefined && !isCampaignToken(record.utmCampaign, 120))
      return null
    if (record.utmContent !== undefined && !isCampaignToken(record.utmContent, 120))
      return null
    if (record.utmTerm !== undefined && !isCampaignToken(record.utmTerm, 120))
      return null
    if (record.referrerDomain !== undefined && !isDomain(record.referrerDomain))
      return null
    return {
      _tag: 'campaign',
      landingPath: validLanding,
      capturedAt,
      utmSource: record.utmSource,
      ...(record.utmMedium !== undefined ? { utmMedium: record.utmMedium } : {}),
      ...(record.utmCampaign !== undefined ? { utmCampaign: record.utmCampaign } : {}),
      ...(record.utmContent !== undefined ? { utmContent: record.utmContent } : {}),
      ...(record.utmTerm !== undefined ? { utmTerm: record.utmTerm } : {}),
      ...(record.referrerDomain !== undefined ? { referrerDomain: record.referrerDomain } : {}),
    }
  }
  return null
}
export interface SignupAttribution {
  attributionBasis: 'journey_linked' | 'auth_fallback'
  attributionKind: 'campaign' | 'referral' | 'direct'
  attributionConfidence: 'high' | 'medium' | 'low'
  attributionSource: string
  channelClass: 'paid' | 'owned' | 'earned' | 'direct' | 'unknown'
  landingPath: typeof landingPaths[number]
  capturedAt: string | null
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
  utmContent?: string
  utmTerm?: string
  referrerDomain?: string
}

/** Known root-level guide slugs from `PRERENDERED_PAGE_PATHS`. */
const nonGuidePages = new Set<string>(['/', '/privacy', '/terms', '/tools', '/guides', '/comparisons', ...Object.keys(PERMANENT_REDIRECTS)])
const guidePagePaths = new Set<string>(
  PRERENDERED_PAGE_PATHS.filter(path => !nonGuidePages.has(path) && /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)),
)
function routeGroup(path: string): typeof landingPaths[number] | null {
  if (path === '/')
    return '/'
  if (path === '/login')
    return '/login'
  if (path.startsWith('/auth/'))
    return '/auth'
  if (path.startsWith('/pro/onboarding'))
    return '/pro/onboarding'
  if (path.startsWith('/pro/dashboard'))
    return '/pro/dashboard'
  if (/^\/tools(?:\/|$)/.test(path))
    return '/tools'
  if (/^\/guides(?:\/|$)/.test(path))
    return '/guides'
  if (/^\/comparisons(?:\/|$)/.test(path))
    return '/comparisons'
  // Only known guide paths map to `/guides`; unknown 404 slugs must not emit a
  // `Set-Cookie` header that disables edge caching on anonymous 404 responses.
  if (guidePagePaths.has(path))
    return '/guides'
  return null
}

const handoffHosts = ['accounts.google.com', 'checkout.stripe.com', 'login.microsoftonline.com', 'login.live.com']
function referrerDomain(raw: string | undefined, ownHost: string): string | null {
  if (!raw || !URL.canParse(raw))
    return null
  const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
  const own = ownHost.toLowerCase().replace(/^www\./, '')
  if ([own, 'requestindexing.com', ...handoffHosts].some(root => host === root || host.endsWith(`.${root}`)))
    return null
  return isDomain(host) ? host : null
}
function token(value: unknown, max: number): string | null {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== 'string')
    return null
  return raw.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9._+-]/g, '').slice(0, max) || null
}

/** Only finite route groups and normalized campaign tokens cross signup. */
export function captureSignupTouch(input: { path: string, query: Record<string, unknown>, referrer?: string, hostname: string, now: number }): SignupTouch | null {
  const landingPath = routeGroup(input.path)
  if (!landingPath)
    return null
  const capturedAt = new Date(input.now).toISOString()
  const utmSource = token(input.query.utm_source, 80)
  const utmMedium = token(input.query.utm_medium, 80)
  const utmCampaign = token(input.query.utm_campaign, 120)
  const utmContent = token(input.query.utm_content, 120)
  const utmTerm = token(input.query.utm_term, 120)
  const referrer = referrerDomain(input.referrer, input.hostname)
  if (utmSource || utmMedium || utmCampaign || utmContent || utmTerm) {
    return { _tag: 'campaign', landingPath, capturedAt, utmSource: utmSource ?? 'not-set', ...(utmMedium ? { utmMedium } : {}), ...(utmCampaign ? { utmCampaign } : {}), ...(utmContent ? { utmContent } : {}), ...(utmTerm ? { utmTerm } : {}), ...(referrer ? { referrerDomain: referrer } : {}) }
  }
  return referrer ? { _tag: 'referral', landingPath, capturedAt, referrerDomain: referrer } : { _tag: 'direct', landingPath, capturedAt }
}

export function parseSignupTouchCookie(raw: string | undefined): SignupTouch | null {
  if (!raw || raw.length > 2048)
    return null
  try {
    const decoded = raw.startsWith('%') ? decodeURIComponent(raw) : raw
    return parseSignupTouch(JSON.parse(decoded))
  }
  catch {
    // Malformed client cookies are expected input failures. Sign-in stays available.
    return null
  }
}

const paid = new Set(['cpc', 'cpm', 'display', 'paid', 'paid-search', 'paid-social', 'paid_search', 'paid_social', 'ppc'])
const owned = new Set(['crm', 'email', 'lifecycle', 'newsletter', 'push', 'sms'])
const earned = new Set(['affiliate', 'organic', 'organic-search', 'organic-social', 'organic_search', 'organic_social', 'referral', 'social'])

export function resolveSignupAttribution(touch: SignupTouch | null): SignupAttribution {
  if (!touch || (touch.landingPath === '/auth' && touch._tag === 'direct')) {
    return { attributionBasis: 'auth_fallback', attributionKind: 'direct', attributionConfidence: 'low', attributionSource: 'unattributed', channelClass: 'unknown', landingPath: '/auth', capturedAt: null }
  }
  const { _tag, ...properties } = touch
  if (touch._tag === 'campaign') {
    const medium = touch.utmMedium ?? ''
    return { ...properties, attributionBasis: 'journey_linked', attributionKind: _tag, attributionConfidence: touch.utmSource === 'not-set' ? 'low' : 'high', attributionSource: `utm:${touch.utmSource}`, channelClass: paid.has(medium) ? 'paid' : owned.has(medium) ? 'owned' : earned.has(medium) ? 'earned' : 'unknown' }
  }
  return { ...properties, attributionBasis: 'journey_linked', attributionKind: _tag, attributionConfidence: touch._tag === 'referral' ? 'medium' : 'low', attributionSource: touch._tag === 'referral' ? `referral:${touch.referrerDomain}` : 'direct', channelClass: touch._tag === 'referral' ? 'earned' : 'direct' }
}
