import { z } from 'zod'

export const ADMIN_VIEW_LIFETIME_MS = 10 * 60 * 1000
export const ADMIN_VIEW_API_KEY_ACTOR = 'admin-api-key' as const

const sessionAdminViewSchema = z.object({
  actorEmail: z.string().email(),
  targetUserId: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
}).strict()

const apiKeyAdminViewSchema = z.object({
  actor: z.literal(ADMIN_VIEW_API_KEY_ACTOR),
  targetUserId: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
}).strict()

const adminViewSchema = z.union([sessionAdminViewSchema, apiKeyAdminViewSchema])

export type AdminView = z.infer<typeof adminViewSchema>

export function parseAdminView(
  value: unknown,
  userId: number | undefined,
  now: number,
): { _tag: 'Ok', view: AdminView } | { _tag: 'Err' } {
  const parsed = adminViewSchema.safeParse(value)
  if (!parsed.success || parsed.data.targetUserId !== userId || parsed.data.expiresAt <= now)
    return { _tag: 'Err' }
  return { _tag: 'Ok', view: parsed.data }
}

export function isValidAdminViewActor(
  view: AdminView,
  isAdminEmail: (email: string) => boolean,
): boolean {
  return 'actorEmail' in view
    ? isAdminEmail(view.actorEmail)
    : view.actor === ADMIN_VIEW_API_KEY_ACTOR
}

const accountReads = new Set([
  '/api/_auth/session',
  '/api/auth/identities',
  '/api/favicon',
  '/api/indexing/auth',
  '/api/onboarding/page',
  '/api/pro/caller',
  '/api/pro/developer/api-keys',
  '/api/pro/feedback',
  '/api/pro/gsc-lifecycle',
  '/api/pro/gsc-properties',
  '/api/pro/gsc-verification',
  '/api/pro/gscdump-integration',
  '/api/pro/me/invitations',
  '/api/pro/onboarding/answers',
  '/api/pro/public/demo/data',
  '/api/pro/public/demo/dates',
  '/api/pro/usage',
  '/api/sites/list',
  '/api/sites/preview',
  '/api/teams/members',
  '/api/teams/sites',
])

const siteRead = /^\/api\/(?:pro\/sites\/[^/]+(?:\/(?:indexing\/(?:cohorts(?:\/urls)?|investigations)|indexnow-host-hints|sitemap-liveness))?|sites\/[^/]+(?:\/(?:indexing\/google-grant|onboarding\/(?:first-report(?:-saved)?|page)))?|pro\/teams\/[^/]+\/(?:audit|invitations|members))$/

const gscdumpGetRead = /^\/api\/(?:_gscdump\/(?:partner|analytics)|pro\/gsc\/(?:site|search))\/v1\/.+$/
const gscdumpPostQuery = /^\/api\/(?:_gscdump\/analytics|pro\/gsc\/search)\/v1\/sites\/[^/]+\/(?:rows|reports(?:\/detail)?)$/

const dashboardPageRead = /^\/pro\/(?:dashboard(?:\/.*)?|onboarding\/?)$/
const staticRead = /^\/(?:(?:_nuxt|_nuxt_icon|_fonts|_ipx)\/.*|favicon\.ico|robots\.txt)?$/

/** Only reviewed reads can run inside an operator view. New routes default to refusal. */
export function isAdminViewRequestAllowed(method: string, pathname: string): boolean {
  const normalizedMethod = method.toUpperCase()
  const path = pathname.split('?', 1)[0] ?? ''

  if (normalizedMethod === 'DELETE' && path === '/api/_auth/session')
    return true
  if (normalizedMethod === 'GET' && path === '/auth/logout')
    return true
  if (normalizedMethod === 'POST')
    return gscdumpPostQuery.test(path)
  if (normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD')
    return false

  if (dashboardPageRead.test(path))
    return true
  if (!path.startsWith('/api/'))
    return staticRead.test(path)

  return accountReads.has(path)
    || siteRead.test(path)
    || gscdumpGetRead.test(path)
    || /^\/api\/_nuxt_icon\/[a-z0-9-]+\.json$/.test(path)
}
