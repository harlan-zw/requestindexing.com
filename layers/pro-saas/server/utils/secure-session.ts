import type { H3Event } from 'h3'
import type { SecureSessionData } from '#auth-utils'

/** Replace each named private field. Undefined deletes it instead of merging defaults. */
export async function setSecureSession(event: H3Event, patch: Partial<SecureSessionData>) {
  const { id: _sessionId, ...session } = await getUserSession(event)
  const secure = { ...session.secure }
  for (const key of Object.keys(patch) as (keyof SecureSessionData)[])
    delete secure[key]
  await replaceUserSession(event, { ...session, secure: { ...secure, ...patch } })

  // H3 uses separate headers for thrown errors. Preserve the latest sealed cookie there.
  const cookies = event.res.headers.getSetCookie()
  const names = new Set(cookies.map(cookie => cookie.slice(0, cookie.indexOf('='))))
  const retained = event.res.errHeaders.getSetCookie().filter(cookie => !names.has(cookie.slice(0, cookie.indexOf('='))))
  event.res.errHeaders.delete('set-cookie')
  for (const cookie of [...retained, ...cookies])
    event.res.errHeaders.append('set-cookie', cookie)
}
