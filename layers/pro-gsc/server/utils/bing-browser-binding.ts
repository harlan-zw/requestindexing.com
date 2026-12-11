import type { H3Event } from 'h3'
import { z } from 'zod'
import { bingConsentAttemptSchema } from '#layers/pro-gsc/shared/bing-consent'

/**
 * gscdump ADR-0049: a partner Bing consent finishes only in the browser that
 * started it. The start keeps a fresh verifier in this browser's sealed
 * session and sends gscdump only its SHA-256 challenge. The confirm reads the
 * verifier back from the session the browser returned with. A consent link
 * forwarded to someone else returns to a session without it.
 *
 * One fixed-shape slot per session: a newer start overwrites every field, so
 * only the newest consent can finish, and the slot never grows.
 */

const storedConsentSchema = z.object({
  attempt: bingConsentAttemptSchema,
  siteId: z.string().min(1),
  verifier: z.string().regex(/^[\w-]{43}$/),
})

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes)
    binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/**
 * Start one authorization for the engine Site `siteId`. Returns the attempt id
 * for the return URL and the challenge for gscdump. The verifier stays in
 * this browser's session.
 */
export async function startBingBrowserBinding(event: H3Event, siteId: string): Promise<{ attempt: string, browserChallenge: string }> {
  const attempt = base64Url(crypto.getRandomValues(new Uint8Array(16)))
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  await setUserSession(event, { secure: { bingPartnerConsent: { attempt, siteId, verifier } } })
  return { attempt, browserChallenge: base64Url(new Uint8Array(digest)) }
}

/**
 * Read and delete the verifier for `attempt`. Returns null when this session
 * holds no consent for that attempt, and then leaves the session alone: an
 * older consent's late return must not spend a newer consent's verifier.
 *
 * `setUserSession(event, { secure: { key: undefined } })` cannot delete: it
 * drops `undefined` and deep-merges over the stored data. Empty strings do
 * overwrite, and an empty slot never parses as a verifier.
 */
export async function takeBingBrowserVerifier(event: H3Event, attempt: string): Promise<{ siteId: string, verifier: string } | null> {
  const session = await getUserSession(event)
  const stored = storedConsentSchema.safeParse(session.secure?.bingPartnerConsent)
  if (!stored.success || stored.data.attempt !== attempt)
    return null
  await setUserSession(event, { secure: { bingPartnerConsent: { attempt: '', siteId: '', verifier: '' } } })
  return { siteId: stored.data.siteId, verifier: stored.data.verifier }
}
