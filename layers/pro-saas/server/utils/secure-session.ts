import type { H3Event } from 'h3'
import type { SecureSessionData } from '#auth-utils'
import { useRuntimeConfig } from 'nuxt/server'

const DEFAULT_SESSION_COOKIE_NAME = 'nuxt-auth-session'

/**
 * The value each named `secure` key holds after the write. `undefined`
 * deletes the key.
 */
export type SecureSessionPatch = { [K in keyof SecureSessionData]?: SecureSessionData[K] | undefined }

/**
 * Write server-only session keys exactly as given.
 *
 * `setUserSession` deep-merges into the stored session with `defu`. That merge
 * skips `undefined` and `null`, and merges a nested object into the old one.
 * So it cannot delete OAuth state, and a new flow keeps any field the old one
 * set but the new one leaves out. Here each named key is replaced whole, and
 * every other key of the session stays as it is.
 *
 * The write also reaches the browser when the request then fails, so a
 * callback that spends its state and then throws still spends it.
 */
export async function setSecureSession(event: H3Event, patch: SecureSessionPatch): Promise<void> {
  const { id: _id, ...current } = await getUserSession(event)
  const secure: Record<string, unknown> = { ...current.secure }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined)
      delete secure[key]
    else
      secure[key] = value
  }
  await replaceUserSession(event, { ...current, secure: secure as SecureSessionData })
  keepSessionCookieOnError(event)
}

/**
 * Nuxt's session update sets its cookie on the response headers only, and a
 * thrown error replaces those. h3 and Nitro also send `errHeaders` with an
 * error response, so the session cookie goes there too, replacing any
 * earlier copy.
 */
function keepSessionCookieOnError(event: H3Event): void {
  const headers = event.res?.headers
  const errHeaders = event.res?.errHeaders
  if (!headers || !errHeaders)
    return
  const configuredName = (useRuntimeConfig().session as { name?: string } | undefined)?.name
  const name = configuredName && configuredName !== 'nuxt-session' ? configuredName : DEFAULT_SESSION_COOKIE_NAME
  const isSessionCookie = (cookie: string) => cookie.startsWith(`${name}=`) || cookie.startsWith(`${name}.`)
  const kept = [
    ...errHeaders.getSetCookie().filter(cookie => !isSessionCookie(cookie)),
    ...headers.getSetCookie().filter(isSessionCookie),
  ]
  errHeaders.delete('set-cookie')
  for (const cookie of kept)
    errHeaders.append('set-cookie', cookie)
}
