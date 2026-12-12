import type { H3Event } from 'h3'
import { createError, getQuery, getRequestHeader, mockEvent, sendRedirect, toResponse } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
// Exercise the installed sealed-session runtime.
// eslint-disable-next-line antfu/no-import-dist, antfu/no-import-node-modules-by-path
import { getUserSession, replaceUserSession, setUserSession, USER_SESSION_COOKIE_NAME } from '../../../../../../../node_modules/nuxt-auth-utils/dist/runtime/server/utils/session.js'
import callback from './callback.get'
import connect from './connect.get'

const exchange = vi.hoisted(() => vi.fn())
vi.hoisted(() => {
  ;(globalThis as { defineEventHandler?: unknown }).defineEventHandler = (handler: unknown) => handler
})
vi.mock('nuxt/internal/server-runtime-config', () => ({ useRuntimeConfig: () => ({ appSecret: 'oauth-session-test-secret-32-characters-long' }) }))
vi.mock('#layers/pro-saas/server/utils/pro-events', () => ({ recordGoogleConnectEvent: async () => {} }))
vi.mock('gscdump', async importOriginal => ({ ...await importOriginal<typeof import('gscdump')>(), exchangeAuthCodeResult: exchange }))

beforeEach(() => {
  vi.stubGlobal('getUserSession', getUserSession)
  vi.stubGlobal('setUserSession', setUserSession)
  vi.stubGlobal('replaceUserSession', replaceUserSession)
  vi.stubGlobal('getQuery', getQuery)
  vi.stubGlobal('getRequestHeader', getRequestHeader)
  vi.stubGlobal('sendRedirect', sendRedirect)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('useDrizzle', () => ({}))
  vi.stubGlobal('useRuntimeConfig', () => ({ oauth: { google: { clientId: 'client', clientSecret: 'fixture' } } }))
  exchange.mockReset()
})

function request(path: string, previous?: H3Event) {
  const headers = previous?.res.headers
  const cookie = headers?.getSetCookie().findLast(value => value.startsWith(`${USER_SESSION_COOKIE_NAME}=`))?.split(';')[0]
  const event = mockEvent(path, { headers: cookie ? { cookie } : {} })
  event.waitUntil = () => {}
  return event
}

async function pending() {
  const event = request('/seed')
  await setUserSession(event, {
    user: { id: 42, email: null, name: null, avatarUrl: null, authProvider: 'google', currentTeamId: null },
    secure: { googleOauthState: 'expected', googleOauthReturnTo: '/pro/dashboard/sites', googleOauthAttempt: 'attempt-1', googleIndexingAuth: { state: 'other-flow', returnTo: '/pro/dashboard' } },
  })
  return event
}

it('starts without inheriting the previous return path and preserves unrelated session fields', async () => {
  const event = request('/auth/integrations/gsc/connect', await pending())
  await connect(event)
  const session = await getUserSession(request('/next', event))
  expect(session.secure?.googleOauthReturnTo).toBeUndefined()
  expect(session.secure?.googleOauthState).not.toBe('expected')
  expect(session.secure?.googleOauthAttempt).not.toBe('attempt-1')
  expect(session.user?.id).toBe(42)
  expect(session.secure?.googleIndexingAuth).toEqual({ state: 'other-flow', returnTo: '/pro/dashboard' })
})

it('spends a matching state before a token exchange throws and delivers the clear on the error response', async () => {
  const event = request('/auth/integrations/gsc/callback?state=expected&code=code', await pending())
  exchange.mockRejectedValue(new Error('exchange unavailable'))
  await expect(callback(event)).rejects.toThrow('exchange unavailable')
  const response = await toResponse(createError({ statusCode: 502 }), event)
  const cookie = response.headers.getSetCookie().findLast(value => value.startsWith(`${USER_SESSION_COOKIE_NAME}=`))!.split(';')[0]!
  const session = await getUserSession(mockEvent('/next', { headers: { cookie } }))
  expect(session.secure).toEqual({ googleIndexingAuth: { state: 'other-flow', returnTo: '/pro/dashboard' } })
  expect(session.user?.id).toBe(42)
})

it('delivers the spent state on a denied consent redirect', async () => {
  const event = request('/auth/integrations/gsc/callback?state=expected&error=access_denied', await pending())
  await callback(event)
  const session = await getUserSession(request('/next', event))
  expect(session.secure).toEqual({ googleIndexingAuth: { state: 'other-flow', returnTo: '/pro/dashboard' } })
})

it('preserves the pending attempt when a mismatched callback arrives', async () => {
  const seed = await pending()
  const event = request('/auth/integrations/gsc/callback?state=stale&code=code', seed)
  await callback(event)
  expect((await getUserSession(event)).secure).toEqual((await getUserSession(seed)).secure)
  expect(exchange).not.toHaveBeenCalled()
})
