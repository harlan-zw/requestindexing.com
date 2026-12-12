// Search Console attempts use separate sealed cookies. Legacy attempts and
// Indexing API state use the sealed `secure` session.
// `setUserSession` deep-merges into the stored session with `defu`, which skips
// `undefined` and `null` and merges nested objects. So `{ key: undefined }`
// left the state in place, and a new start without `returnTo` kept the last
// flow's return path.
//
// Each workflow runs the real routes over nuxt-auth-utils' real session module
// and reads the sealed cookie the browser gets back on both redirects and
// thrown errors.

import type { H3Event } from 'h3'
import { createError, getQuery, getRequestHeader, getRequestURL, H3, sendRedirect } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '~~/layers/core/server/db/schema'
import { migratedSqlite, proDatabase, seedUser } from '~~/tests/utils/pro-database'
// Exercise the installed sealed-session runtime. The package only exports its Nuxt module.
// eslint-disable-next-line antfu/no-import-dist, antfu/no-import-node-modules-by-path
import publicSession from '../node_modules/nuxt-auth-utils/dist/runtime/server/api/session.get.js'
// eslint-disable-next-line antfu/no-import-dist, antfu/no-import-node-modules-by-path
import { getUserSession, replaceUserSession, setUserSession, USER_SESSION_COOKIE_NAME } from '../node_modules/nuxt-auth-utils/dist/runtime/server/utils/session.js'

const h = vi.hoisted(() => ({
  exchange: vi.fn(),
  fetch: vi.fn(),
  register: vi.fn(),
  update: vi.fn(),
  grant: vi.fn(),
  record: vi.fn(async () => undefined),
}))

vi.hoisted(() => {
  ;(globalThis as { defineEventHandler?: unknown }).defineEventHandler = (handler: unknown) => handler
})

vi.mock('nuxt/internal/server-runtime-config', () => ({
  useRuntimeConfig: () => ({
    appSecret: 'oauth-session-state-fixture-app-secret-0123456789',
    session: { name: 'nuxt-auth-session' },
    oauth: { google: { clientId: 'google-client', clientSecret: 'google-secret' } },
  }),
}))
vi.mock('ofetch', () => ({ $fetch: h.fetch }))
vi.mock('gscdump', async importOriginal => ({
  ...await importOriginal<typeof import('gscdump')>(),
  exchangeAuthCodeResult: h.exchange,
}))
vi.mock('#layers/pro-saas/server/utils/pro-events', () => ({ recordGoogleConnectEvent: h.record }))
vi.mock('#layers/pro-gsc/server/utils/gscdump-client', () => ({ useGscdumpClient: () => ({ registerUser: h.register, updateUserTokens: h.update }) }))
vi.mock('#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding', () => ({ scheduleGscdumpOnboardingReconcile: () => undefined }))
vi.mock('#layers/pro-gsc/server/utils/gscdump-account-status', () => ({ forgetGscdumpAccountStatus: async () => undefined }))
vi.mock('#layers/pro-gsc/server/utils/site-registration-refusal', () => ({ releaseRefusedSites: async () => undefined }))
vi.mock('~~/layers/core/server/app/utils/auth', () => ({
  authenticateUser: async () => ({ userId: 42, email: 'owner@example.test' }),
}))
vi.mock('~~/layers/indexing/server/utils/google-indexing', () => ({
  googleIndexingClient: () => ({ clientId: 'indexing-client', clientSecret: 'indexing-secret' }),
  gscdumpUserIdFor: async () => 'u_owner',
  toGoogleSubmissionError: (error: unknown) => { throw error },
}))
vi.mock('#layers/pro-gsc/server/utils/gscdump-origin', () => ({
  createGscdumpPublicV1Client: () => ({ updateUserIndexingApiGrant: h.grant }),
}))

const { default: gscConnect } = await import('../layers/pro-gsc/server/routes/auth/integrations/gsc/connect.get')
const { default: gscCallback } = await import('../layers/pro-gsc/server/routes/auth/integrations/gsc/callback.get')
const { default: googleIndexing } = await import('../layers/core/server/routes/auth/google-indexing.get')

const USER = { id: 42, email: 'owner@example.test', name: 'Owner', avatarUrl: null, authProvider: 'google', currentTeamId: 42 }

type SessionData = Record<string, unknown> & { secure?: Record<string, unknown> }
type Handler = (event: H3Event) => unknown

function sessionCookieOf(setCookie: string[]): string | undefined {
  const prefix = `${USER_SESSION_COOKIE_NAME}=`
  const match = setCookie.findLast(value => value.startsWith(prefix) && !value.startsWith(`${prefix};`))
  return match?.split(';')[0]
}

async function sealSession(data: SessionData): Promise<string> {
  const app = new H3().get('/', async (event) => {
    await replaceUserSession(event, data)
    return 'ok'
  })
  const response = await app.request(new Request('https://requestindexing.test/'))
  const cookie = sessionCookieOf(response.headers.getSetCookie())
  if (!cookie)
    throw new Error('Failed to seal test session')
  return cookie
}

async function readSession(cookie: string): Promise<SessionData> {
  const app = new H3().get('/', event => getUserSession(event))
  const response = await app.request(new Request('https://requestindexing.test/', { headers: { cookie } }))
  return await response.json() as SessionData
}

async function readPublicSession(cookie: string): Promise<Record<string, unknown>> {
  const app = new H3().get('/api/_auth/session', event => publicSession(event))
  const response = await app.request(new Request('https://requestindexing.test/api/_auth/session', { headers: { cookie } }))
  return await response.json() as Record<string, unknown>
}

/** One browser keeps each cookie set by the routes. */
function browser(cookie: string) {
  const cookies = new Map([[cookie.split('=')[0]!, cookie]])
  return {
    get cookie() { return cookie },
    async visit(handler: Handler, url: string) {
      const target = new URL(url, 'https://requestindexing.test')
      const app = new H3().get(target.pathname, (event) => {
        ;(event as unknown as { waitUntil: (work: Promise<unknown>) => void }).waitUntil = () => {}
        return handler(event)
      })
      const response = await app.request(target, { headers: { cookie: [...cookies.values()].join('; '), host: 'requestindexing.test' } })
      for (const item of response.headers.getSetCookie())
        cookies.set(item.split('=')[0]!, item.split(';')[0]!)
      const next = sessionCookieOf(response.headers.getSetCookie())
      if (next)
        cookie = next
      return response
    },
    async secure() {
      return (await readSession(cookie)).secure ?? {}
    },
    async publicData() {
      return readPublicSession(cookie)
    },
  }
}

async function signedIn(secure: Record<string, unknown>) {
  return browser(await sealSession({ user: USER, secure: { keep: 'unrelated', ...secure } }))
}

beforeEach(() => {
  vi.resetAllMocks()
  const sqlite = migratedSqlite()
  seedUser(sqlite, 42)
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('setUserSession', setUserSession)
  vi.stubGlobal('replaceUserSession', replaceUserSession)
  vi.stubGlobal('getQuery', getQuery)
  vi.stubGlobal('getRequestHeader', getRequestHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('sendRedirect', sendRedirect)
  vi.stubGlobal('useRuntimeConfig', () => ({
    appSecret: 'oauth-session-state-fixture-app-secret-0123456789',
    session: { name: USER_SESSION_COOKIE_NAME },
    oauth: { google: { clientId: 'google-client', clientSecret: 'google-secret' } },
  }))
  vi.stubGlobal('useDrizzle', () => proDatabase(sqlite))
  vi.stubGlobal('schema', schema)
  vi.stubGlobal('emitFirstProEvent', async () => false)
  vi.stubGlobal('useGscdumpClient', () => ({ registerUser: h.register, updateUserTokens: h.update }))
  h.record.mockResolvedValue(undefined)
  h.grant.mockResolvedValue(undefined)
  h.register.mockResolvedValue({ userId: 'u_owner', apiKey: 'gsd_key' })
  h.fetch.mockResolvedValue({ id: 'google-42', email: 'owner@example.test', name: 'Owner' })
  h.exchange.mockResolvedValue({ ok: false, error: new Error('invalid_grant') })
})

describe('google Search Console OAuth state', () => {
  it('requires sign-in again before an older session can start a grant', async () => {
    const tab = await signedIn({})
    const response = await tab.visit(gscConnect as Handler, '/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fonboarding%3Fstep%3Dsites')
    const location = new URL(response.headers.get('location')!, 'https://requestindexing.test')
    expect(location.pathname).toBe('/auth/google')
    expect(location.searchParams.get('redirect')).toContain('step=connect')
    expect(h.record).not.toHaveBeenCalled()
  })

  it('keeps a newer verification grant when an earlier read request returns last', async () => {
    const tab = await signedIn({ accountPublicId: 'u_42' })
    const start = async (scope: string) => {
      const response = await tab.visit(gscConnect as Handler, `/auth/integrations/gsc/connect?scope=${scope}`)
      return new URL(response.headers.get('location')!).searchParams.get('state')
    }
    const read = await start('read')
    const verify = await start('verify')
    const finish = (state: string | null) => tab.visit(gscCallback as Handler, `/auth/integrations/gsc/callback?code=good&state=${state}`)
    const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345 }
    h.exchange.mockResolvedValueOnce({
      ok: true,
      value: { ...tokens, scope: 'email https://www.googleapis.com/auth/webmasters https://www.googleapis.com/auth/siteverification' },
    }).mockResolvedValueOnce({
      ok: true,
      value: { ...tokens, scope: 'email https://www.googleapis.com/auth/webmasters.readonly' },
    })
    expect((await finish(verify)).headers.get('location')).toBe('/pro/dashboard')
    const earlier = await finish(read)
    expect(h.update).not.toHaveBeenCalled()
    expect(earlier.headers.get('location')).toContain('error=gsc_connect_failed')
    expect(h.register).toHaveBeenCalledOnce()
  })

  it('does not hand a partial verification grant to Search Console', async () => {
    const tab = await signedIn({ accountPublicId: 'u_42' })
    const start = await tab.visit(gscConnect as Handler, '/auth/integrations/gsc/connect?scope=verify&returnTo=%2Fpro%2Fdashboard%2Fsites%3Fgsc_scope_granted%3Dverify')
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    h.exchange.mockResolvedValue({
      ok: true,
      value: { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345, scope: 'email https://www.googleapis.com/auth/webmasters' },
    })
    const response = await tab.visit(gscCallback as Handler, `/auth/integrations/gsc/callback?code=good&state=${state}`)
    expect(response.headers.get('location')).toContain('error=gsc_scope_missing')
    expect(response.headers.get('location')).not.toContain('gsc_scope_granted')
    expect(h.register).not.toHaveBeenCalled()
  })

  it('forgets the return path of an earlier connect and keeps state out of the browser session', async () => {
    const tab = await signedIn({ accountPublicId: 'u_42' })

    const first = await tab.visit(gscConnect as Handler, '/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Faccount')
    const firstState = new URL(first.headers.get('location')!).searchParams.get('state')
    expect(await tab.publicData()).not.toHaveProperty('googleOauthState')
    expect(await tab.publicData()).not.toHaveProperty('googleOauthReturnTo')
    expect(await tab.publicData()).not.toHaveProperty('secure')

    const second = await tab.visit(gscConnect as Handler, '/auth/integrations/gsc/connect')
    const secondState = new URL(second.headers.get('location')!).searchParams.get('state')

    expect(await tab.secure()).toEqual({ keep: 'unrelated', accountPublicId: 'u_42' })
    expect(firstState).not.toBe(secondState)
    const cancel = (state: string | null) => tab.visit(gscCallback as Handler, `/auth/integrations/gsc/callback?error=access_denied&state=${state}`)
    expect((await cancel(firstState)).headers.get('location')).toBe('/pro/dashboard/account?error=gsc_connect_cancelled')
    expect((await cancel(firstState)).headers.get('location')).toContain('error=gsc_connect_failed')
    expect((await cancel(secondState)).headers.get('location')).toBe('/pro/dashboard?error=gsc_connect_cancelled')
  })

  it('clears state, return path, and attempt when Google returns an error', async () => {
    const tab = await signedIn({
      accountPublicId: 'u_42',
      googleOauthState: 'gsc-state',
      googleOauthReturnTo: '/pro/dashboard/account',
      googleOauthAttempt: 'attempt-1',
    })

    const response = await tab.visit(gscCallback as Handler, '/auth/integrations/gsc/callback?error=access_denied&state=gsc-state')

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/pro/dashboard/account?error=gsc_connect_cancelled')
    expect(await tab.secure()).toEqual({ keep: 'unrelated', accountPublicId: 'u_42' })
  })

  it('spends state once it matches, even when token exchange throws an error', async () => {
    const tab = await signedIn({
      accountPublicId: 'u_42',
      googleOauthState: 'gsc-state',
      googleOauthReturnTo: '/pro/dashboard/account',
      googleOauthAttempt: 'attempt-1',
    })
    h.exchange.mockRejectedValue(createError({ statusCode: 502, statusMessage: 'Upstream error' }))

    const response = await tab.visit(gscCallback as Handler, '/auth/integrations/gsc/callback?code=one-time&state=gsc-state')

    expect(response.headers.get('location')).toContain('error=gsc_connect_failed')
    expect(await tab.secure()).toEqual({ keep: 'unrelated', accountPublicId: 'u_42' })
  })

  it('clears state, return path, and attempt on a successful grant', async () => {
    const tab = await signedIn({
      accountPublicId: 'u_42',
      googleOauthState: 'gsc-state',
      googleOauthReturnTo: '/pro/dashboard/account',
      googleOauthAttempt: 'attempt-1',
    })
    h.exchange.mockResolvedValue({
      ok: true,
      value: { accessToken: 'access', refreshToken: 'refresh', expiresAt: 12345, scope: 'email https://www.googleapis.com/auth/webmasters' },
    })

    const response = await tab.visit(gscCallback as Handler, '/auth/integrations/gsc/callback?code=good&state=gsc-state')

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/pro/dashboard/account')
    expect(await tab.secure()).toEqual({ keep: 'unrelated', accountPublicId: 'u_42' })
  })

  it('leaves the pending attempt intact when a callback arrives with another state', async () => {
    const pending = {
      googleOauthState: 'gsc-state',
      googleOauthReturnTo: '/pro/dashboard/account',
      googleOauthAttempt: 'attempt-1',
    }
    const tab = await signedIn({ accountPublicId: 'u_42', ...pending })

    const response = await tab.visit(gscCallback as Handler, '/auth/integrations/gsc/callback?code=old&state=wrong-state')

    expect(response.status).toBe(302)
    expect(await tab.secure()).toEqual({ keep: 'unrelated', accountPublicId: 'u_42', ...pending })
  })
})

describe('google Indexing API OAuth state', () => {
  it('spends the state once it matches, even when token exchange fails and throws', async () => {
    const tab = await signedIn({
      googleIndexingAuth: { state: 'idx-state', returnTo: '/pro/dashboard/account' },
    })
    h.fetch.mockRejectedValue({ data: { error_description: 'Bad code' } })

    const response = await tab.visit(googleIndexing as Handler, '/auth/google-indexing?code=bad&state=idx-state')

    expect(response.status).toBe(401)
    expect(await tab.secure()).toEqual({ keep: 'unrelated' })
  })

  it('clears the state when the user cancels with matching state and keeps it on a forged cancel', async () => {
    const tab = await signedIn({
      googleIndexingAuth: { state: 'idx-state', returnTo: '/pro/dashboard/account' },
    })

    const forged = await tab.visit(googleIndexing as Handler, '/auth/google-indexing?error=access_denied&state=forged')
    expect(forged.status).toBe(302)
    expect(await tab.secure()).toEqual({
      keep: 'unrelated',
      googleIndexingAuth: { state: 'idx-state', returnTo: '/pro/dashboard/account' },
    })

    const cancelled = await tab.visit(googleIndexing as Handler, '/auth/google-indexing?error=access_denied&state=idx-state')
    expect(cancelled.status).toBe(302)
    expect(cancelled.headers.get('location')).toBe('/pro/dashboard/account')
    expect(await tab.secure()).toEqual({ keep: 'unrelated' })
  })

  it('clears the state on a successful grant', async () => {
    const tab = await signedIn({
      googleIndexingAuth: { state: 'idx-state', returnTo: '/pro/dashboard/account' },
    })
    h.fetch
      .mockResolvedValueOnce({ access_token: 'access', refresh_token: 'refresh', scope: 'https://www.googleapis.com/auth/indexing' })
      .mockResolvedValueOnce({ email: 'owner@example.test' })

    const response = await tab.visit(googleIndexing as Handler, '/auth/google-indexing?code=good&state=idx-state')

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/pro/dashboard/account')
    expect(await tab.secure()).toEqual({ keep: 'unrelated' })
  })
})
