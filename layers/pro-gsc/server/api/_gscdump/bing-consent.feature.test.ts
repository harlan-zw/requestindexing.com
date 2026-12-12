import { mockEvent } from 'nitro/h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite } from '../../../../../tests/utils/pro-database'
import confirm from '../pro/gsc/bing/confirm.post'
import proxy from './[surface]/v1/[...path]'

// gscdump ADR-0049, end to end through this app's two routes: the browser
// proxy starts a Bing consent and binds it to this browser's session, and the
// confirm route finishes it only from that session.

vi.mock('#layers/pro-saas/server/utils/handler', () => ({ defineProApiHandler: (_options: unknown, handler: unknown) => handler }))

const CNAME = { _tag: 'cname', name: 'abc123', value: 'verify.bing.com' }

const registration = {
  identity: { siteId: 's_engine', userId: 'u_owner', teamId: 't_owner', requestedUrl: 'https://example.com/', catalogSiteId: 1, warehouse: 'fixture', namespace: 'gsc', version: 0, revision: 0, catalogRevision: 1, dataVersion: 1 },
  coverage: { _tag: 'legacy' },
}

const linked = {
  _tag: 'linked',
  site: {
    siteId: 's_engine',
    siteUrl: 'https://example.com/',
    teamId: 't_owner',
    callerCanAct: true,
    state: {
      _tag: 'collecting',
      remoteSiteUrl: 'https://example.com/',
      lastEvidenceAt: '2026-12-11T00:00:00.000Z',
      sitemap: { _tag: 'missing', checkedAt: '2026-12-11T00:00:00.000Z', lastSubmittedAt: null },
    },
  },
}

const state = {
  // One browser's sealed session. A second browser starts with its own.
  session: {} as Record<string, unknown>,
  authorizations: [] as Array<{ returnUrl: string, browserChallenge: string }>,
  confirms: [] as Array<{ url: string, authorization: string | null, body: { handoff: string, browserVerifier: string } }>,
  confirmResult: linked as unknown,
  rejectStart: false,
}

async function upstream(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : new Request(String(input), init)
  const url = new URL(request.url)
  const meta = { requestId: 'req_fixture', surface: 'partner', version: '1.0' }
  if (url.pathname.endsWith('/registered-host'))
    return Response.json({ data: registration, meta })
  if (url.pathname.endsWith('/indexing/bing/authorization')) {
    if (state.rejectStart)
      return Response.json({ error: { code: 'forbidden', message: 'fixture', requestId: 'req_fixture', retryable: false, details: {} } }, { status: 403 })
    state.authorizations.push(await request.json())
    return Response.json({ data: { authorizeUrl: 'https://login.microsoftonline.com/authorize?state=i', expiresAt: '2026-12-11T00:10:00.000Z' }, meta })
  }
  if (url.pathname.endsWith('/indexing/bing/authorization/confirm')) {
    state.confirms.push({ url: url.pathname, authorization: request.headers.get('authorization'), body: await request.json() })
    return Response.json({ data: state.confirmResult, meta })
  }
  return Response.json({ error: { code: 'not_found', message: 'fixture', requestId: 'req_fixture', retryable: false, details: {} } }, { status: 404 })
}

let sqlite: ReturnType<typeof migratedSqlite>
let consentDb: ReturnType<typeof d1Database>
const db = {
  get insert() { return consentDb.insert.bind(consentDb) },
  get delete() { return consentDb.delete.bind(consentDb) },
  get batch() { return consentDb.batch.bind(consentDb) },
  select: () => {
    const query = {
      from: () => query,
      leftJoin: () => query,
      innerJoin: () => query,
      where: () => query,
      get: async () => ({ apiKey: 'owner-key', userId: 'u_owner' }),
      all: async () => [{ localSiteId: 'local', domain: 'example.com', property: 'sc-domain:example.com', owningTeamId: 1, linkedTeamId: null, upstreamTeamId: 't_owner', teamPrincipalId: 'u_owner', sitePrincipalId: 'u_owner' }],
    }
    return query
  },
}
const caller = { user: { id: 1 }, isAdmin: false, memberships: [{ teamId: 1, role: 'owner', isOwner: true }], currentTeamId: 1 }

const headers = { 'content-type': 'application/json', 'origin': 'https://requestindexing.com', 'sec-fetch-site': 'same-origin' }

// Each request reads its incoming cookie. Its session writes reach the browser
// only when its response arrives, including responses delayed by the engine.
function cookieSession(event: { context: Record<string, unknown> }): Record<string, unknown> {
  event.context.incomingSession ??= structuredClone(state.session)
  return event.context.incomingSession as Record<string, unknown>
}

function receiveCookie(event: { context: Record<string, unknown> }): void {
  if (event.context.outgoingSession)
    state.session = event.context.outgoingSession as Record<string, unknown>
}

async function startConsent(): Promise<URL> {
  const path = 'sites/s_engine/indexing/bing/authorization'
  const event = mockEvent(new Request(`https://requestindexing.com/api/_gscdump/partner/v1/${path}`, { method: 'POST', headers, body: '{}' }))
  event.context.params = { surface: 'partner', path }
  const response = await (proxy as unknown as (context: unknown) => Promise<Response>)({ event, db, caller })
  receiveCookie(event)
  expect(response.status).toBe(200)
  return new URL(state.authorizations.at(-1)!.returnUrl)
}

/** gscdump's callback sends the browser back to `returnUrl` with a handoff. */
function returnFromGscdump(returnUrl: URL, handoff = 'h-fixture'): { attempt: string, handoff: string } {
  return { attempt: returnUrl.searchParams.get('bingAttempt') ?? '', handoff }
}

async function confirmConsent(body: { attempt: string, handoff: string }): Promise<unknown> {
  const event = mockEvent(new Request('https://requestindexing.com/api/pro/gsc/bing/confirm', { method: 'POST', headers, body: JSON.stringify(body) }))
  const result = await (confirm as unknown as (context: unknown) => Promise<unknown>)({ event, db, caller, body })
  receiveCookie(event)
  return result
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return Buffer.from(digest).toString('base64url')
}

beforeEach(() => {
  sqlite = migratedSqlite()
  consentDb = d1Database(sqlite)
  Object.assign(state, { session: { id: 'browser-one', user: { id: 1 } }, rejectStart: false, authorizations: [], confirms: [], confirmResult: linked })
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { features: { bing: true } }, gscdump: { apiKey: 'partner-fixture', apiUrl: 'https://engine.test/api' } }))
  vi.stubGlobal('fetch', vi.fn(upstream))
  vi.stubGlobal('getUserSession', async (event: { context: Record<string, unknown> }) => cookieSession(event))
  vi.stubGlobal('setUserSession', async (event: { context: Record<string, unknown> }, data: Record<string, unknown>) => {
    const session = cookieSession(event)
    event.context.outgoingSession = { ...session, ...data }
    return event.context.outgoingSession
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  sqlite.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a partner Bing consent (gscdump ADR-0049)', () => {
  it('confirms once across concurrent requests from the same browser', async () => {
    const returned = returnFromGscdump(await startConsent())
    const results = await Promise.all([confirmConsent(returned), confirmConsent(returned)])
    expect(results.filter(result => (result as { bing: string }).bing === 'connected')).toHaveLength(1)
    expect(state.confirms).toHaveLength(1)
  })

  it('keeps a newer consent when an older confirm response arrives late', async () => {
    const returned = returnFromGscdump(await startConsent())
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/confirm')) {
        entered()
        await gate
      }
      return upstream(input, init)
    })
    const olderResponse = confirmConsent(returned)
    await waiting
    const newer = returnFromGscdump(await startConsent())
    release()
    expect(await olderResponse).toEqual({ bing: 'connected' })
    expect(await confirmConsent(newer)).toEqual({ bing: 'connected' })
  })

  it('rejects preview starts before calling the engine', async () => {
    const path = 'sites/s_engine/indexing/bing/authorization'
    const event = mockEvent(new Request(`https://preview.example/api/_gscdump/partner/v1/${path}`, {
      method: 'POST',
      headers: { ...headers, origin: 'https://preview.example' },
      body: '{}',
    }))
    event.context.params = { surface: 'partner', path }
    await expect((proxy as unknown as (context: unknown) => Promise<Response>)({ event, db, caller }))
      .rejects
      .toMatchObject({ statusCode: 400 })
    expect(state.authorizations).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps an accepted consent when a replacement start fails', async () => {
    const returned = returnFromGscdump(await startConsent())
    state.rejectStart = true
    const path = 'sites/s_engine/indexing/bing/authorization'
    const event = mockEvent(new Request(`https://requestindexing.com/api/_gscdump/partner/v1/${path}`, { method: 'POST', headers, body: '{}' }))
    event.context.params = { surface: 'partner', path }
    const response = await (proxy as unknown as (context: unknown) => Promise<Response>)({ event, db, caller })
    expect(response.status).toBe(403)
    expect(await confirmConsent(returned)).toEqual({ bing: 'connected' })
  })

  it('starts with a server-chosen challenge and keeps the verifier out of the authorization request', async () => {
    const returnUrl = await startConsent()
    const sent = state.authorizations[0]!
    expect(`${returnUrl.origin}${returnUrl.pathname}`).toBe('https://requestindexing.com/pro/dashboard/integrations')
    expect(returnUrl.searchParams.get('bingAttempt')).toMatch(/^[\w-]{22}$/)
    expect(await confirmConsent(returnFromGscdump(returnUrl))).toEqual({ bing: 'connected' })
    const verifier = state.confirms[0]!.body.browserVerifier
    expect(sent.browserChallenge).toBe(await challengeOf(verifier))
    expect(JSON.stringify(sent)).not.toContain(verifier)
  })

  it('confirms in the starting browser with that session\'s verifier, once', async () => {
    const returned = returnFromGscdump(await startConsent())

    expect(await confirmConsent(returned)).toEqual({ bing: 'connected' })
    const verifier = state.confirms[0]!.body.browserVerifier
    expect(state.confirms).toEqual([{
      url: '/api/partner/v1/sites/s_engine/indexing/bing/authorization/confirm',
      authorization: 'Bearer owner-key',
      body: { handoff: 'h-fixture', browserVerifier: verifier, reportAccountMismatch: true },
    }])

    // Single use: a replay of the same return finds no verifier.
    expect(await confirmConsent(returned)).toEqual({ bing: 'error', reason: 'invalid-state' })
    expect(state.confirms).toHaveLength(1)
  })

  it('fails without calling gscdump when the return reaches a browser that did not start it', async () => {
    const returned = returnFromGscdump(await startConsent())
    // The forwarded link opens in another browser, with its own session.
    state.session = { id: 'browser-two', user: { id: 1 } }

    expect(await confirmConsent(returned)).toEqual({ bing: 'error', reason: 'invalid-state' })
    expect(state.confirms).toEqual([])
  })

  it('lets only the newest authorization confirm', async () => {
    const older = returnFromGscdump(await startConsent())
    const newer = returnFromGscdump(await startConsent())

    expect(await confirmConsent(older)).toEqual({ bing: 'error', reason: 'invalid-state' })
    expect(state.confirms).toEqual([])
    expect(await confirmConsent(newer)).toEqual({ bing: 'connected' })
    expect(state.confirms).toHaveLength(1)
  })

  it.each([
    [{ ...linked, site: { ...linked.site, state: { _tag: 'verification-required', remoteSiteUrl: 'https://example.com/', verification: CNAME } } }, { bing: 'verification-required' }],
    [{ _tag: 'failed', reason: 'handoff-invalid', retryable: true }, { bing: 'error', reason: 'invalid-state' }],
    [{ _tag: 'failed', reason: 'sites-forbidden', retryable: false }, { bing: 'error', reason: 'sites-forbidden' }],
    [{ _tag: 'failed', reason: 'account-mismatch', retryable: false }, { bing: 'error', reason: 'account-mismatch' }],
  ])('maps gscdump\'s answer %j to the card\'s existing return state', async (result, outcome) => {
    state.confirmResult = result
    expect(await confirmConsent(returnFromGscdump(await startConsent()))).toEqual(outcome)
  })

  it('shows a refused confirm as a failed connection, and still spends the verifier', async () => {
    const returned = returnFromGscdump(await startConsent())
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/confirm'))
        return Response.json({ error: { code: 'forbidden', message: 'fixture', requestId: 'req_fixture', retryable: false, details: { reason: 'partner-credential-required' } } }, { status: 403 })
      return upstream(input, init)
    })

    expect(await confirmConsent(returned)).toEqual({ bing: 'error', reason: 'oauth-failed' })
    expect(await confirmConsent(returned)).toEqual({ bing: 'error', reason: 'invalid-state' })
  })

  it('refuses a cross-site confirm before it reads the session', async () => {
    const returned = returnFromGscdump(await startConsent())
    const event = mockEvent(new Request('https://requestindexing.com/api/pro/gsc/bing/confirm', { method: 'POST', headers: { ...headers, 'origin': 'https://attacker.example', 'sec-fetch-site': 'cross-site' }, body: JSON.stringify(returned) }))
    await expect((confirm as unknown as (context: unknown) => Promise<unknown>)({ event, db, caller, body: returned }))
      .rejects
      .toMatchObject({ statusCode: 403 })
    expect(await confirmConsent(returned)).toEqual({ bing: 'connected' })
  })

  it('is not served while the Bing flag is off', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: {}, gscdump: { apiKey: 'partner-fixture', apiUrl: 'https://engine.test/api' } }))
    await expect(confirmConsent({ attempt: 'AAAAAAAAAAAAAAAAAAAAAA', handoff: 'h' })).rejects.toMatchObject({ statusCode: 404 })
  })
})
