import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// nuxt-auth-utils merges `setUserSession` data over the stored session with
// `defu`, after a JSON round trip. So `undefined` never deletes a key. This
// fake keeps that behaviour, which the confirm depends on.
function merge(next: Record<string, unknown>, old: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...old }
  for (const [key, value] of Object.entries(next)) {
    const prior = old[key]
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && prior && typeof prior === 'object'
      ? merge(value as Record<string, unknown>, prior as Record<string, unknown>)
      : value
  }
  return out
}

const h = vi.hoisted(() => ({ session: {} as Record<string, unknown> }))

vi.stubGlobal('getUserSession', async () => h.session)
vi.stubGlobal('setUserSession', async (_event: unknown, data: Record<string, unknown>) => {
  h.session = merge(JSON.parse(JSON.stringify(data)), h.session)
  return h.session
})

const { startBingBrowserBinding, takeBingBrowserVerifier } = await import('./bing-browser-binding')

const event = {} as H3Event

function stored(): { attempt: string, siteId: string, verifier: string } {
  return (h.session.secure as { bingPartnerConsent: { attempt: string, siteId: string, verifier: string } }).bingPartnerConsent
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return Buffer.from(digest).toString('base64url')
}

beforeEach(() => {
  h.session = { user: { id: 1 }, secure: { googleOauthState: 'kept' } }
})

describe('the Bing browser binding (gscdump ADR-0049)', () => {
  it('keeps a fresh verifier in this session and gives out only its S256 challenge', async () => {
    const { attempt, browserChallenge } = await startBingBrowserBinding(event, 's_site-1')

    const slot = stored()
    expect(slot.siteId).toBe('s_site-1')
    expect(slot.attempt).toBe(attempt)
    expect(attempt).toMatch(/^[\w-]{22}$/)
    expect(slot.verifier).toMatch(/^[\w-]{43}$/)
    expect(browserChallenge).toMatch(/^[\w-]{43}$/)
    expect(browserChallenge).toBe(await challengeOf(slot.verifier))
    expect(browserChallenge).not.toBe(slot.verifier)
    // Other secure session data survives.
    expect((h.session.secure as Record<string, unknown>).googleOauthState).toBe('kept')
  })

  it('replaces the verifier of an earlier authorization, so only the newest can confirm', async () => {
    const first = await startBingBrowserBinding(event, 's_site-1')
    const firstVerifier = stored().verifier
    const second = await startBingBrowserBinding(event, 's_site-2')

    expect(second.attempt).not.toBe(first.attempt)
    const secondVerifier = stored().verifier
    expect(secondVerifier).not.toBe(firstVerifier)
    expect(await takeBingBrowserVerifier(event, first.attempt)).toBeNull()
    expect(await takeBingBrowserVerifier(event, second.attempt)).toEqual({ siteId: 's_site-2', verifier: secondVerifier })
  })

  it('confirms once: the take reads and clears the verifier', async () => {
    const { attempt } = await startBingBrowserBinding(event, 's_site-1')
    const verifier = stored().verifier

    expect(await takeBingBrowserVerifier(event, attempt)).toEqual({ siteId: 's_site-1', verifier })
    expect(stored()).toEqual({ attempt: '', siteId: '', verifier: '' })
    expect(await takeBingBrowserVerifier(event, attempt)).toBeNull()
  })

  it('leaves a newer verifier alone when an older attempt returns', async () => {
    const older = await startBingBrowserBinding(event, 's_site-1')
    const newer = await startBingBrowserBinding(event, 's_site-1')
    const verifier = stored().verifier

    expect(await takeBingBrowserVerifier(event, older.attempt)).toBeNull()
    expect(stored().verifier).toBe(verifier)
    expect(await takeBingBrowserVerifier(event, newer.attempt)).toEqual({ siteId: 's_site-1', verifier })
  })

  it('finds nothing in a session that started no consent', async () => {
    expect(await takeBingBrowserVerifier(event, 'AAAAAAAAAAAAAAAAAAAAAA')).toBeNull()
    expect(h.session).toEqual({ user: { id: 1 }, secure: { googleOauthState: 'kept' } })
  })
})
