import type { H3Event } from 'h3'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createError, getRequestHeader } from 'h3'
import { authenticateUser } from '~~/layers/core/server/app/utils/auth'

export const ADMIN_EMAILS = ['harlan@harlanzw.com']
export const ADMIN_API_KEY_ACTOR = 'admin-api-key' as const

export type AdminPrincipal
  = | { _tag: 'Session', userId: number | undefined, email: string }
    | { _tag: 'ApiKey', actor: typeof ADMIN_API_KEY_ACTOR }

export function isAdminEmail(email: string | null | undefined): boolean {
  return !!email && ADMIN_EMAILS.includes(email)
}

/**
 * Constant-time comparison of two secret strings via SHA-256 digests so
 * neither value contents nor secret length leak through timing.
 */
export function timingSafeSecretEqual(presented: string, expected: string): boolean {
  if (!presented || !expected)
    return false
  const presentedDigest = createHash('sha256').update(presented, 'utf8').digest()
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(presentedDigest, expectedDigest)
}

function isInAdminView(event: H3Event, session: Awaited<ReturnType<typeof getUserSession>>): boolean {
  return (event.context as Record<string, unknown> | undefined)?.adminViewReadOnly === true
    || session?.secure?.adminView !== undefined
}

function readConfiguredAdminApiKey(event: H3Event): string {
  if (typeof useRuntimeConfig !== 'function')
    return ''
  const key = (useRuntimeConfig(event as unknown as Parameters<typeof useRuntimeConfig>[0]) as { adminApiKey?: unknown }).adminApiKey
  return typeof key === 'string' ? key : ''
}

/**
 * Session-only admin guard for destructive or customer-facing mutation routes.
 * Never accepts `x-admin-api-key`.
 */
export async function requireAdminAuth(event: H3Event) {
  const session = await getUserSession(event)
  if (isInAdminView(event, session) || !isAdminEmail(session?.user?.email)) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }
  await authenticateUser(event)
  return session
}

/**
 * Authenticates read-only admin routes and read-only user-view minting via
 * either an admin browser session or a timing-safe `x-admin-api-key` header.
 *
 * Refuses any request carrying an active read-only `adminView` session cookie,
 * even when paired with a valid API key.
 */
export async function requireAdminOrApiKey(event: H3Event): Promise<AdminPrincipal> {
  const session = await getUserSession(event)
  if (isInAdminView(event, session)) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }

  const presentedKey = getRequestHeader(event, 'x-admin-api-key')
  if (presentedKey !== undefined) {
    const expectedKey = readConfiguredAdminApiKey(event)
    if (timingSafeSecretEqual(presentedKey, expectedKey)) {
      return { _tag: 'ApiKey', actor: ADMIN_API_KEY_ACTOR }
    }
    throw createError({ statusCode: 401, message: 'Invalid admin API key' })
  }

  if (!session?.user?.email && !session?.user?.id) {
    throw createError({ statusCode: 401, message: 'Authentication required' })
  }

  if (!isAdminEmail(session.user?.email)) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }

  await authenticateUser(event)
  return {
    _tag: 'Session',
    userId: session.user?.id,
    email: session.user!.email!,
  }
}
