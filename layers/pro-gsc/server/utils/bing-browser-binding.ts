import type { H3Event } from 'h3'
import type { useDrizzle } from '~~/layers/core/server/utils/drizzle'
import { and, eq, gt, lte } from 'drizzle-orm'
import { createError } from 'h3'
import { bingBrowserConsents } from '~~/layers/core/server/db/schema'

type Database = ReturnType<typeof useDrizzle>

interface PendingBingConsent {
  sessionKey: string
  attempt: string
  siteId: string
  verifier: string
  browserChallenge: string
  expiresAt: number
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function sessionKey(event: H3Event): Promise<string> {
  const session = await getUserSession(event)
  if (!session.id || !session.user)
    throw createError({ statusCode: 401, statusMessage: 'unauthorized' })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${session.user.id}:${session.id}`))
  return base64Url(new Uint8Array(digest))
}

/** Prepare a challenge without replacing any accepted consent. Never write a session cookie. */
export async function startBingBrowserBinding(event: H3Event, siteId: string): Promise<PendingBingConsent> {
  const key = await sessionKey(event)
  const attempt = base64Url(crypto.getRandomValues(new Uint8Array(16)))
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { sessionKey: key, attempt, siteId, verifier, browserChallenge: base64Url(new Uint8Array(digest)), expiresAt: Date.now() + 10 * 60 * 1000 }
}

/** Save only after the engine accepts the authorization. Keep one slot per browser session. */
export async function saveBingBrowserBinding(db: Database, pending: PendingBingConsent): Promise<void> {
  const { browserChallenge: _challenge, ...row } = pending
  await db.batch([
    db.delete(bingBrowserConsents).where(lte(bingBrowserConsents.expiresAt, Date.now())),
    db.insert(bingBrowserConsents).values(row).onConflictDoUpdate({ target: bingBrowserConsents.sessionKey, set: row }),
  ])
}

/** Atomically consume the matching attempt. A late response cannot overwrite a newer consent cookie. */
export async function takeBingBrowserVerifier(event: H3Event, attempt: string, db: Database): Promise<{ siteId: string, verifier: string } | null> {
  const key = await sessionKey(event)
  const taken = await db.delete(bingBrowserConsents).where(and(
    eq(bingBrowserConsents.sessionKey, key),
    eq(bingBrowserConsents.attempt, attempt),
    gt(bingBrowserConsents.expiresAt, Date.now()),
  )).returning({ siteId: bingBrowserConsents.siteId, verifier: bingBrowserConsents.verifier }).get()
  return taken ?? null
}
