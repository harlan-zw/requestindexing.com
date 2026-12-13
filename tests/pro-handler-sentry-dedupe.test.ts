import type { H3Event } from 'h3'
import { createError, defineEventHandler, H3Error } from 'h3'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { useGscdumpClient } from '../layers/pro-gsc/server/utils/gscdump-client'
import { assertRegisteredGscSiteScope } from '../layers/pro-gsc/server/utils/registered-site-scope'
import { defineProApiHandler } from '../layers/pro-saas/server/utils/handler'
import { logger } from '../shared/server/logger'

vi.mock('../layers/pro-saas/server/utils/get-caller', () => ({
  getCaller: vi.fn(),
  requireCaller: vi.fn(),
}))
vi.mock('../layers/pro-saas/server/utils/require-current-team', () => ({
  requireCurrentTeam: vi.fn(),
}))
vi.mock('../layers/pro-saas/server/utils/require-site-access', () => ({
  requireSiteAccess: vi.fn(),
}))

const { captureException, captureMessage, scopeSpies } = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  scopeSpies: {
    setTag: vi.fn(),
    setContext: vi.fn(),
    setFingerprint: vi.fn(),
    setLevel: vi.fn(),
  },
}))

// evlog-sentry-drain captures through `@sentry/cloudflare`. The SDK is not
// initialized under vitest, so the module is mocked at the seam the drain
// uses and `withScope` runs its callback synchronously.
vi.mock('@sentry/cloudflare', () => ({
  captureException,
  captureMessage,
  withScope: (fn: (scope: typeof scopeSpies) => void) => fn(scopeSpies),
}))

vi.stubGlobal('defineEventHandler', defineEventHandler)
vi.stubGlobal('setResponseHeader', vi.fn())
vi.stubGlobal('createError', createError)

vi.spyOn(console, 'error').mockImplementation(() => {})

// Mirrors both Nitro `error` hooks: Cloudflare checks `__sentry_captured__` on
// the thrown error itself (`@sentry/core` `isAlreadyCaptured`), while
// `@sentry/nuxt` checks `error.cause`.
const nitroErrorHookCapture = vi.fn()
const cloudflareErrorHookCapture = vi.fn()
async function sentryCaptureErrorHook(error: unknown): Promise<void> {
  if (error instanceof H3Error) {
    if (error.statusCode >= 300 && error.statusCode < 500)
      return
    if ('cause' in error && typeof error.cause === 'object' && error.cause !== null && '__sentry_captured__' in error.cause)
      return
  }
  nitroErrorHookCapture()
}
function cloudflareNitroErrorHook(error: unknown): void {
  if (error instanceof H3Error && error.statusCode >= 300 && error.statusCode < 500)
    return
  if (typeof error === 'object' && error !== null && (error as { __sentry_captured__?: boolean }).__sentry_captured__)
    return
  cloudflareErrorHookCapture()
}

beforeAll(async () => {
  // The drain plugin registers its Sentry sink via the nitro plugin global;
  // resolve that global to a direct call so importing runs the registration.
  vi.stubGlobal('defineNitroPlugin', (fn: () => void) => fn())
  await import('../layers/pro-saas/server/plugins/evlog-sentry-drain')
})

function makeEvent(): H3Event {
  return { context: {} } as unknown as H3Event
}

describe('unhandled 500 Sentry dedupe', () => {
  it('reports an unhandled 500 to Sentry exactly once, through the log sink', async () => {
    captureException.mockClear()
    nitroErrorHookCapture.mockClear()
    cloudflareErrorHookCapture.mockClear()

    const handler = defineProApiHandler(() => {
      throw new Error('db exploded')
    })

    const thrown = await handler(makeEvent()).catch((e: unknown) => e)

    expect(thrown).toBeInstanceOf(H3Error)
    expect((thrown as H3Error).statusCode).toBe(500)
    await sentryCaptureErrorHook(thrown)
    cloudflareNitroErrorHook(thrown)

    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(cloudflareErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).toHaveBeenCalledTimes(1)
    const [captured] = captureException.mock.calls[0] ?? []
    expect(captured).toMatchObject({ message: 'db exploded' })
  })

  it.each([
    ['string', 'boom'],
    ['null', null],
  ] as const)('reports an unhandled 500 from a %s throw to Sentry exactly once', async (_label, thrownValue) => {
    captureException.mockClear()
    captureMessage.mockClear()
    nitroErrorHookCapture.mockClear()
    cloudflareErrorHookCapture.mockClear()

    const handler = defineProApiHandler(() => {
      throw thrownValue
    })

    const thrown = await handler(makeEvent()).catch((e: unknown) => e)

    expect(thrown).toBeInstanceOf(H3Error)
    expect((thrown as H3Error).statusCode).toBe(500)
    await sentryCaptureErrorHook(thrown)
    cloudflareNitroErrorHook(thrown)

    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(cloudflareErrorHookCapture).not.toHaveBeenCalled()
    // The sink reports the failure exactly once, via the exception or the
    // message seam; the nitro hook adds no second capture.
    const sinkReports = captureException.mock.calls.length + captureMessage.mock.calls.length
    expect(sinkReports).toBe(1)
  })
})

// gscdump answers its registered-host read with this while a new Team catalog
// waits for its first read cutover (gscdump.com registered-host.get.ts).
function catalogPending(): Response {
  return Response.json({
    error: {
      code: 'service_unavailable',
      message: 'Registered host identity is unavailable.',
      requestId: 'req_catalog_pending',
      retryable: true,
      details: { reason: 'catalog-pending', retryAfterSeconds: 120 },
    },
  }, { status: 503 })
}

describe('registered host identity Sentry dedupe', () => {
  it('returns not found without reporting an absent registration', async () => {
    captureException.mockClear()
    captureMessage.mockClear()
    nitroErrorHookCapture.mockClear()
    vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { apiKey: 'gsd_test', apiUrl: 'https://gscdump.test/api' } }))
    vi.stubGlobal('fetch', async () => Response.json({
      error: { code: 'site_not_found', message: 'Site not found', requestId: 'req_missing_site', retryable: false, details: {} },
    }, { status: 404 }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const linkedSites = [{ localSiteId: 'local', domain: 'example.com', property: 'sc-domain:example.com', principalIds: ['u_owner'], upstreamTeamId: null }]
    const gscdump = useGscdumpClient({ attempts: 1 })

    const thrown = await assertRegisteredGscSiteScope('s_engine', linkedSites, id => gscdump.getRegisteredHostIdentity(id)).catch((e: unknown) => e)

    expect(thrown).toMatchObject({ statusCode: 404, statusMessage: 'not_found' })
    await sentryCaptureErrorHook(thrown)
    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).not.toHaveBeenCalled()
    expect(captureMessage).not.toHaveBeenCalled()
  })

  // Normal onboarding window (~31 s after a new Site connects): gscdump
  // answers 503 `catalog-pending` while the Team catalog settles. Propagate the
  // retryable 503 and warn locally without filing a Sentry issue from either
  // the log sink or the Nitro/Cloudflare error hooks.
  it('propagates 503 catalog-pending with a warning and zero Sentry captures', async () => {
    captureException.mockClear()
    captureMessage.mockClear()
    nitroErrorHookCapture.mockClear()
    cloudflareErrorHookCapture.mockClear()
    vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { apiKey: 'gsd_test', apiUrl: 'https://gscdump.test/api' } }))
    vi.stubGlobal('fetch', async () => catalogPending())
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const linkedSites = [{ localSiteId: 'local', domain: 'example.com', property: 'sc-domain:example.com', principalIds: ['u_owner'], upstreamTeamId: null }]
    const gscdump = useGscdumpClient({ attempts: 1 })
    const handler = defineProApiHandler(() => assertRegisteredGscSiteScope('s_engine', linkedSites, id => gscdump.getRegisteredHostIdentity(id)))

    const thrown = await handler(makeEvent()).catch((e: unknown) => e)

    expect(thrown).toMatchObject({
      statusCode: 503,
      statusMessage: 'gsc_site_scope_unavailable',
      data: {
        retryable: true,
        retryAfterSeconds: 120,
        details: { reason: 'catalog-pending', retryAfterSeconds: 120 },
      },
    })
    expect(warnSpy).toHaveBeenCalledTimes(1)
    await sentryCaptureErrorHook(thrown)
    cloudflareNitroErrorHook(thrown)
    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(cloudflareErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).not.toHaveBeenCalled()
    expect(captureMessage).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('suppresses Sentry for 503 catalog-pending already wrapped as an H3 error', async () => {
    captureException.mockClear()
    captureMessage.mockClear()
    nitroErrorHookCapture.mockClear()
    cloudflareErrorHookCapture.mockClear()
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const linkedSites = [{ localSiteId: 'local', domain: 'example.com', property: 'sc-domain:example.com', principalIds: ['u_owner'], upstreamTeamId: null }]
    const wrapped = createError({
      statusCode: 503,
      data: { code: 'service_unavailable', details: { reason: 'catalog-pending', retryAfterSeconds: 120 } },
    })

    const thrown = await assertRegisteredGscSiteScope('s_engine', linkedSites, async () => {
      throw wrapped
    }).catch((e: unknown) => e)

    expect(thrown).toMatchObject({
      statusCode: 503,
      statusMessage: 'gsc_site_scope_unavailable',
      data: {
        retryable: true,
        retryAfterSeconds: 120,
        details: { reason: 'catalog-pending', retryAfterSeconds: 120 },
      },
    })
    expect(warnSpy).toHaveBeenCalledTimes(1)
    await sentryCaptureErrorHook(thrown)
    cloudflareNitroErrorHook(thrown)
    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(cloudflareErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).not.toHaveBeenCalled()
    expect(captureMessage).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it.each([
    {
      label: '503 catalog-unavailable',
      status: 503,
      code: 'service_unavailable',
      details: { reason: 'catalog-unavailable' },
      retryable: true,
      expectedReason: 'catalog-unavailable',
    },
    {
      label: 'bare 503 outage without reason',
      status: 503,
      code: 'service_unavailable',
      details: {},
      retryable: true,
      expectedReason: undefined,
    },
    {
      label: '500 upstream error',
      status: 500,
      code: 'internal_error',
      details: {},
      retryable: false,
      expectedReason: undefined,
    },
    {
      label: '401 unauthorized error',
      status: 401,
      code: 'unauthorized',
      details: {},
      retryable: false,
      expectedReason: undefined,
    },
  ])('reports an unexpected $label identity failure to Sentry once', async ({ status, code, details, retryable, expectedReason }) => {
    captureException.mockClear()
    scopeSpies.setContext.mockClear()
    nitroErrorHookCapture.mockClear()
    cloudflareErrorHookCapture.mockClear()
    vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { apiKey: 'gsd_test', apiUrl: 'https://gscdump.test/api' } }))
    vi.stubGlobal('fetch', async () => Response.json({
      error: {
        code,
        message: 'Registered host identity is unavailable.',
        requestId: 'req_upstream_failure',
        retryable,
        details,
      },
    }, { status }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const linkedSites = [{ localSiteId: 'local', domain: 'example.com', property: 'sc-domain:example.com', principalIds: ['u_owner'], upstreamTeamId: null }]
    const gscdump = useGscdumpClient({ attempts: 1 })

    const thrown = await assertRegisteredGscSiteScope('s_engine', linkedSites, id => gscdump.getRegisteredHostIdentity(id)).catch((e: unknown) => e)

    expect(thrown).toMatchObject({ statusCode: 503, statusMessage: 'gsc_site_scope_unavailable' })
    await sentryCaptureErrorHook(thrown)
    cloudflareNitroErrorHook(thrown)
    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(cloudflareErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).toHaveBeenCalledTimes(1)
    expect(scopeSpies.setContext).toHaveBeenCalledWith('ctx', {
      gscdumpSiteId: 's_engine',
      status,
      code,
      reason: expectedReason,
      retryable,
      requestId: 'req_upstream_failure',
    })
  })

  // gscdump.com #2002: a held Site answers the identity read with its hold.
  // A hold is an expected state, so it is a 409 refusal and no error report.
  it('refuses a held Site with its hold and reports nothing', async () => {
    captureException.mockClear()
    captureMessage.mockClear()
    nitroErrorHookCapture.mockClear()
    vi.stubGlobal('useRuntimeConfig', () => ({ gscdump: { apiKey: 'gsd_test', apiUrl: 'https://gscdump.test/api' } }))
    vi.stubGlobal('fetch', async () => Response.json({
      error: {
        code: 'service_unavailable',
        message: 'gscdump holds this Site, so it has no registered host identity.',
        requestId: 'req_site_held',
        retryable: true,
        details: { reason: 'site_held', hold: 'size_pending', retryAfterSeconds: 600 },
      },
    }, { status: 503 }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const linkedSites = [{ localSiteId: 'local', domain: 'studio-example.de', property: 'sc-domain:studio-example.de', principalIds: ['u_owner'], upstreamTeamId: null }]
    const gscdump = useGscdumpClient({ attempts: 1 })

    const thrown = await assertRegisteredGscSiteScope('s_engine', linkedSites, id => gscdump.getRegisteredHostIdentity(id)).catch((e: unknown) => e)

    expect(thrown).toMatchObject({ statusCode: 409, statusMessage: 'gsc_site_held', data: { hold: 'size_pending' } })
    await sentryCaptureErrorHook(thrown)
    expect(nitroErrorHookCapture).not.toHaveBeenCalled()
    expect(captureException).not.toHaveBeenCalled()
    expect(captureMessage).not.toHaveBeenCalled()
  })
})
