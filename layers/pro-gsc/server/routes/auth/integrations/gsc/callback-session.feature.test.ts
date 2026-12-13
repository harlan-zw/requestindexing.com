import type { H3Event } from 'h3'
import { createError, getQuery, mockEvent } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addLogSink, removeLogSink } from '~~/shared/logging'
import callback from './callback.get'

vi.mock('nuxt/internal/server-runtime-config', () => ({ useRuntimeConfig: () => ({ appSecret: 'test-google-session-secret-32-characters-long' }) }))

const state = vi.hoisted(() => ({
  session: {} as Record<string, unknown>,
  query: {} as Record<string, unknown>,
  exchange: vi.fn(),
  setUserSession: vi.fn(),
  replaceUserSession: vi.fn(),
  record: vi.fn(async () => undefined),
}))
vi.hoisted(() => {
  ;(globalThis as { defineEventHandler?: unknown }).defineEventHandler = (handler: unknown) => handler
})
vi.mock('#layers/pro-saas/server/utils/pro-events', () => ({ recordGoogleConnectEvent: state.record }))
vi.mock('gscdump', async importOriginal => ({
  ...await importOriginal<typeof import('gscdump')>(),
  exchangeAuthCodeResult: state.exchange,
}))

beforeEach(() => {
  state.query = { code: 'code', state: 'expected' }
  vi.stubGlobal('getQuery', () => state.query)
  vi.stubGlobal('useDrizzle', () => ({}))
  vi.stubGlobal('getUserSession', async () => state.session)
  vi.stubGlobal('setUserSession', state.setUserSession)
  vi.stubGlobal('replaceUserSession', state.replaceUserSession)
  vi.stubGlobal('useRuntimeConfig', () => ({ oauth: { google: { clientId: 'client', clientSecret: 'secret' } } }))
  vi.stubGlobal('getRequestHeader', () => 'request.test')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('sendRedirect', (_event: unknown, location: string) => location)
  state.exchange.mockReset()
  state.setUserSession.mockReset()
  state.replaceUserSession.mockReset()
  state.record.mockClear()
})

// The callback records a stop after the response, through `waitUntil`.
const event = { waitUntil: (work: Promise<unknown>) => work } as never
const WIZARD = '/pro/dashboard/onboarding?step=sites'
const pending = { accountPublicId: 'u_42', googleOauthState: 'expected', googleOauthReturnTo: WIZARD, googleOauthAttempt: 'attempt-1' }

describe('search Console callback session boundary', () => {
  const alert = vi.fn()
  beforeEach(() => {
    alert.mockClear()
    addLogSink(alert)
  })
  afterEach(() => removeLogSink(alert))

  it.each([
    [{ state: 'old', code: 'private' }, 'state_expired'],
    [{ state: 'expected', error: 'invalid_scope' }, 'provider'],
  ])('reports failed connections without including Google data', async (query, reason) => {
    state.session = { user: { id: 42 }, secure: pending }
    state.query = query
    await callback(event)
    expect(alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'google.gsc_connection_failed',
      ctx: { reason },
      error: null,
    }))
  })

  it('returns a browser-readable legacy state as failed, before token exchange, and records nothing', async () => {
    state.session = { user: { id: 42 }, googleOauthState: 'expected' }
    expect(await callback(event)).toBe('/pro/dashboard?error=gsc_connect_failed')
    expect(alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'google.gsc_connection_failed',
      ctx: { reason: 'session_expired' },
    }))
    expect(state.exchange).not.toHaveBeenCalled()
    expect(state.record).not.toHaveBeenCalled()
  })

  it('keeps the pending attempt when a stale tab returns, so the newer tab can finish', async () => {
    state.query = { code: 'code', state: 'older-tab' }
    state.session = { user: { id: 42 }, secure: pending }
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_failed')
    expect(state.setUserSession).not.toHaveBeenCalled()
    expect(state.replaceUserSession).not.toHaveBeenCalled()
    expect(state.record).not.toHaveBeenCalled()
  })

  it('records nothing for a Google error without this session\'s state', async () => {
    state.query = { error: 'access_denied' }
    state.session = { user: { id: 42 }, secure: pending }
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_failed')
    expect(state.record).not.toHaveBeenCalled()
  })

  it('returns a denied consent screen to the page that asked, as cancelled, against its attempt', async () => {
    state.query = { error: 'access_denied', state: 'expected' }
    state.session = { user: { id: 42 }, secure: pending }
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_cancelled')
    expect(state.exchange).not.toHaveBeenCalled()
    expect(alert).not.toHaveBeenCalled()
    expect(state.record).toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connect_cancelled', 'attempt-1', undefined)
  })

  it('keeps each tab’s return page and attempt through cancellation', async () => {
    vi.stubGlobal('getQuery', (event: H3Event) => getQuery(event))
    vi.stubGlobal('setUserSession', async (_event: unknown, patch: object) => Object.assign(state.session, patch))
    state.session = { user: { id: 42 }, secure: { accountPublicId: 'u_42' } }
    const { default: start } = await import('./connect.get')
    const cookies = new Map<string, string>()
    const visit = async (path: string, handler: typeof start | typeof callback) => {
      const request = mockEvent(path, { headers: { cookie: [...cookies.values()].join('; ') } })
      const result = await handler(Object.assign(request, { waitUntil: (work: Promise<unknown>) => work }))
      for (const item of request.res.headers.getSetCookie())
        cookies.set(item.split('=')[0]!, item.split(';')[0]!)
      return String(result)
    }
    const open = async (page: string) => new URL(await visit(`/connect?returnTo=/pro/dashboard/${page}`, start)).searchParams.get('state')
    const cancel = (id: string | null) => visit(`/callback?state=${id}&error=access_denied`, callback)
    const first = await open('sites')
    const second = await open('integrations')
    expect(await cancel(first)).toBe('/pro/dashboard/sites?error=gsc_connect_cancelled')
    expect(await cancel(first)).toContain('error=gsc_connect_failed')
    expect(await cancel(second)).toBe('/pro/dashboard/integrations?error=gsc_connect_cancelled')
    const attempts = state.record.mock.calls.map(args => (args as unknown[])[3])
    expect(attempts.slice(2)).toEqual(attempts.slice(0, 2))
  })

  it('returns another Google error as failed and records its code only', async () => {
    state.query = { error: 'invalid_scope', state: 'expected' }
    state.session = { user: { id: 42 }, secure: pending }
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_failed')
    expect(state.record).toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connect_failed', 'attempt-1', { reason: 'invalid_scope' })
  })

  it('returns a failed token exchange to the page that asked, as failed', async () => {
    state.session = { user: { id: 42 }, secure: pending }
    state.exchange.mockResolvedValue({ ok: false, error: new Error('invalid_grant') })
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_failed')
    expect(state.record).toHaveBeenCalledWith(expect.anything(), 42, 'gsc_connect_failed', 'attempt-1', { reason: 'token_exchange' })
  })

  it('reads secure state and returns a refused grant to its secure return path', async () => {
    state.session = { user: { id: 42 }, secure: pending }
    state.exchange.mockResolvedValue({ ok: true, value: { accessToken: 'token', scope: 'email' } })
    expect(await callback(event)).toBe('/pro/dashboard/onboarding?step=connect&error=gsc_scope_missing')
    expect(state.exchange).toHaveBeenCalledWith('code', 'client', 'secret', 'https://request.test/auth/integrations/gsc/callback')
    expect(state.record).toHaveBeenCalledWith(expect.anything(), 42, 'gsc_scope_missing', 'attempt-1', undefined)
  })
})
