import type { H3Event } from 'h3'
import type { SessionEvent } from 'nuxt/server'
import { getCookie } from 'h3'
import { useSession } from 'nuxt/server'
import { randomUUID } from 'uncrypto'

interface Attempt extends Record<string, unknown> {
  accountPublicId: string
  signInRevision: number
  startedAtMs: number
  requiredScopes: string[]
  returnTo?: string
  attempt: string
}

// Isolate concurrent tabs from one another and from background session writes.
// Nuxt derives the sealing key from the cookie name, including the random state.
function attemptSession(event: H3Event, state: string) {
  return useSession<Attempt>(event as H3Event & SessionEvent, {
    name: `gsc-attempt-${state}`,
    maxAge: 600,
    cookie: { path: '/auth/integrations/gsc/callback', httpOnly: true, sameSite: 'lax' },
  })
}

export async function startGscAttempt(event: H3Event, data: Attempt) {
  const state = randomUUID()
  const session = await attemptSession(event, state)
  await session.update(data)
  return state
}

export async function takeGscAttempt(event: H3Event, state: unknown, accountPublicId: string, signInRevision: number) {
  if (typeof state !== 'string' || !/^[a-f0-9-]{36}$/.test(state) || !getCookie(event, `gsc-attempt-${state}`))
    return null
  const session = await attemptSession(event, state)
  const data = session.data
  if (data.accountPublicId !== accountPublicId || data.signInRevision !== signInRevision)
    return null
  await session.clear()
  return data
}
