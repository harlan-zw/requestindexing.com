import type { H3Event } from 'h3'
import { mockEvent } from 'nitro/h3'
import { getQuery, sendRedirect, setCookie } from 'nuxt/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({
  provider: vi.fn(),
  failGoogle: undefined as ((event: H3Event, error: Error) => unknown) | undefined,
}))
vi.mock('../../utils/auth/finalize', () => ({
  signInOrCreate: vi.fn(),
  attachIdentityToCurrentSession: vi.fn(),
}))

vi.mock('nuxt/internal/server-app-config', () => ({ default: { proSaas: { features: { googleSignIn: true, githubSignIn: true } } } }))
vi.stubGlobal('defineOAuthGitHubEventHandler', () => boundary.provider)
vi.stubGlobal('defineOAuthGoogleEventHandler', (options: { onError: NonNullable<typeof boundary.failGoogle> }) => {
  boundary.failGoogle = options.onError
  return boundary.provider
})

function request(provider: string, query: string, cookie?: string) {
  const headers = cookie === undefined ? undefined : { cookie: `nuxt-auth-state=${cookie}` }
  const event = mockEvent(`/auth/${provider}${query}`, { headers })
  event.context.params = { provider }
  return event
}

// A provider boundary stands in for token exchange. The route must refuse
// an invalid browser transaction before that boundary sees the event.
beforeEach(() => {
  boundary.provider.mockReset().mockImplementation((event: H3Event) => {
    if (getQuery(event).code === 'failed-code')
      return boundary.failGoogle!(event, new Error('Google token exchange failed'))
    if (getQuery(event).code)
      return 'provider-callback'
    setCookie(event, 'nuxt-auth-state', 'new-state', { httpOnly: true, path: '/' })
    return sendRedirect(event, 'https://provider.example.test/authorize?state=new-state')
  })
})

describe.each(['google', 'github'])('%s browser OAuth transaction', (provider) => {
  it('starts a normal sign-in without inheriting an abandoned account link', async () => {
    const { default: route } = await import('./[provider].get')
    const event = request(provider, '')
    event.req.headers.set('cookie', 'auth-intent=link; auth-redirect=%2Fpro%2Fdashboard%2Fintegrations')
    await route(event)
    expect(event.res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^auth-intent=;/))
    expect(event.res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^auth-redirect=;/))
  })

  it.each([
    ['?code=dummy', undefined],
    ['?code=', undefined],
    ['?code=&state=', ''],
    ['?code=dummy&state=', ''],
    ['?code=dummy&state=expected', undefined],
    ['?code=dummy', 'expected'],
    ['?code=dummy&state=wrong', 'expected'],
    ['?code=dummy&state=expected&state=other', 'expected'],
  ])('refuses an invalid transaction before provider exchange: %s', async (query, cookie) => {
    const { default: route } = await import('./[provider].get')
    const event = request(provider, query, cookie)

    await expect(route(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(boundary.provider).not.toHaveBeenCalled()
    expect(event.res.headers.getSetCookie()).toEqual([])
  })

  it('passes a matching browser transaction to the provider', async () => {
    const { default: route } = await import('./[provider].get')
    const event = request(provider, '?code=dummy&state=expected', 'expected')

    expect(await route(event)).toBe('provider-callback')
    expect(boundary.provider).toHaveBeenCalledWith(event)
  })

  it('starts a fresh transaction without requiring callback state', async () => {
    const { default: route } = await import('./[provider].get')
    const event = request(provider, '')

    await route(event)
    expect(event.res.headers.get('location')).toBe('https://provider.example.test/authorize?state=new-state')
    expect(event.res.headers.get('set-cookie')).toContain('nuxt-auth-state=new-state;')
  })
})

describe('sign-in retry with Google', () => {
  it.each([
    { name: 'cancelled sign-in', query: '?error=access_denied&state=new-state', calls: 1 },
    { name: 'failed token exchange', query: '?code=failed-code&state=new-state', calls: 2 },
  ])('returns to login with the original app link after $name', async ({ query, calls }) => {
    const { default: route } = await import('./[provider].get')
    const target = '/pro/dashboard/integrations?provider=google#search-console'
    const start = request('google', `?redirect=${encodeURIComponent(target)}`)
    await route(start)

    const callback = request('google', query)
    callback.req.headers.set('cookie', start.res.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; '))
    await route(callback)

    const retry = new URL(callback.res.headers.get('location')!, 'https://requestindexing.com')
    expect(retry.pathname).toBe('/login')
    expect(retry.searchParams.get('redirect')).toBe(target)
    expect(retry.searchParams.get('error')).toBe('Google sign-in did not finish. Try again.')
    expect(callback.res.headers.getSetCookie()).toEqual(expect.arrayContaining([
      expect.stringMatching(/^auth-redirect=;/),
      expect.stringMatching(/^nuxt-auth-state=;/),
    ]))
    expect(boundary.provider).toHaveBeenCalledTimes(calls)
  })

  it.each(['//other.example', '//['])('ignores an unsafe saved destination when Google returns an error: %s', async (destination) => {
    const { default: route } = await import('./[provider].get')
    const cancel = request('google', '?error=access_denied', 'expected')
    cancel.req.headers.append('cookie', `auth-redirect=${encodeURIComponent(destination)}`)
    await route(cancel)

    const retry = new URL(cancel.res.headers.get('location')!, 'https://requestindexing.com')
    expect(retry.pathname).toBe('/login')
    expect(retry.searchParams.has('redirect')).toBe(false)
    expect(boundary.provider).not.toHaveBeenCalled()
  })

  it('preserves the sign-in URL when clearing stale OAuth state', async () => {
    const { default: route } = await import('./[provider].get')
    const query = '?redirect=%2Fpro%2Fdashboard%2Fintegrations'
    const event = request('google', query, 'stale')
    await route(event)

    expect(event.res.headers.get('location')).toBe(`/auth/google${query}`)
    expect(event.res.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^nuxt-auth-state=;.*Path=\//))
    expect(boundary.provider).not.toHaveBeenCalled()
  })
})

describe('sign-in retry with GitHub', () => {
  it('passes a GitHub provider error to the provider handler', async () => {
    const { default: route } = await import('./[provider].get')
    const event = request('github', '?error=access_denied', 'expected')

    await route(event)
    expect(boundary.provider).toHaveBeenCalledWith(event)
  })
})
