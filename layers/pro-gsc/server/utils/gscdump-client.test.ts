import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { describe, expect, it, vi } from 'vitest'
import { useGscdumpClient } from './gscdump-client'

const v1Client = vi.hoisted(() => ({
  getUserLifecycle: vi.fn(),
  listAvailableSites: vi.fn(),
  listSiteIndexingUrls: vi.fn(),
  createSite: vi.fn(),
  getRegisteredHostIdentity: vi.fn(),
  verifyRegisteredHost: vi.fn(),
  promoteRegisteredHost: vi.fn(),
}))

const createPublicV1Client = vi.hoisted(() => vi.fn(() => v1Client))

vi.mock('./gscdump-origin', () => ({
  createGscdumpPublicV1Client: createPublicV1Client,
}))

describe('useGscdumpClient', () => {
  it('lists only website properties for connecting a Site', async () => {
    const domain = { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }
    const prefix = { siteUrl: 'https://blog.example.com/', permissionLevel: 'siteOwner' }
    v1Client.listAvailableSites.mockResolvedValueOnce({
      data: {
        sites: [
          domain,
          { siteUrl: 'sc-creator-profile:x.com/example', permissionLevel: 'siteOwner' },
          prefix,
        ],
      },
    })

    expect(await useGscdumpClient().getAvailableSites('u_1')).toEqual({ sites: [domain, prefix] })
  })

  it('honors a caller-configured short identity deadline', async () => {
    v1Client.getRegisteredHostIdentity.mockImplementationOnce((_input: unknown, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('identity deadline')), { once: true })
    }))
    await expect(useGscdumpClient({ timeoutMs: 20 }).getRegisteredHostIdentity('s_1')).rejects.toThrow('identity deadline')
  })
  it('keeps the legacy sync-status operation on the canonical client', () => {
    expect(useGscdumpClient().getSiteSyncStatus).toBeTypeOf('function')
  })

  it('normalizes public v1 lifecycle data to the partner contract', async () => {
    v1Client.getUserLifecycle.mockResolvedValueOnce({
      data: {
        userId: 'user-1',
        partnerId: null,
        currentTeamId: null,
        account: {
          status: 'ready',
          grantedScopes: [],
          missingScopes: [],
          nextAction: 'none',
        },
        sites: [{
          siteId: 'site-1',
          externalSiteId: null,
          requestedUrl: 'https://example.com',
          gscPropertyUrl: null,
          permissionLevel: null,
          property: { status: 'registered', nextAction: 'none' },
          analytics: {
            status: 'ready',
            progress: { completed: 1, failed: 0, total: 1, percent: 100 },
            queryable: true,
            sourceMode: 'd1',
            syncedRange: { oldest: null, newest: null },
            nextAction: 'none',
          },
          sitemaps: { status: 'ready', discoveredCount: 1, nextAction: 'none' },
          indexing: {
            status: 'ready',
            eligible: true,
            reason: null,
            progress: { completed: 1, failed: 0, total: 1, percent: 100 },
            nextAction: 'none',
          },
          latestError: null,
          updatedAt: '2026-08-11T00:00:00.000Z',
        }],
      },
    })

    const lifecycle = await useGscdumpClient().getUserLifecycle('user-1')

    expect(lifecycle.contractVersion).toBe('2026-05-11')
    expect(lifecycle.sites[0]).toMatchObject({
      intId: null,
      catalogSiteId: null,
      lifecycleRevision: 0,
    })
  })

  it('returns an entitlement refusal from Site registration as a value', async () => {
    v1Client.createSite.mockRejectedValueOnce(new GscdumpV1Error({
      code: 'invalid_request',
      status: 409,
      message: 'The free allowance covers 3 Sites. Disconnect a Site, or use Local mode for more Sites.',
      retryable: false,
      details: { reason: 'site_allowance', limit: 3 },
    }))

    const result = await useGscdumpClient().registerSite({ userId: 'u_1', requestedUrl: 'example.com' })

    expect(result).toEqual({ _tag: 'Refused', refusal: { reason: 'site_allowance', limit: 3 } })
  })

  it('subscribes a Site only to the Site events a 4.6.0 gscdump server accepts', async () => {
    v1Client.createSite.mockResolvedValueOnce({ data: { siteId: 's_1', status: 'pending' } })

    await useGscdumpClient().registerSite({ userId: 'u_1', requestedUrl: 'example.com', webhookUrl: 'https://example.test/api/webhooks/gscdump' })

    const events = v1Client.createSite.mock.lastCall?.[0].body.webhookEvents
    expect([...events].sort()).toEqual([
      'job.failed',
      'site.analytics.ready',
      'site.auth.failed',
      'site.indexing.ready',
      'site.lifecycle.changed',
      'user.lifecycle.changed',
    ])
  })

  it('uses a long proof deadline and single attempt for verifyRegisteredHost and promoteRegisteredHost', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    createPublicV1Client.mockClear()
    v1Client.verifyRegisteredHost.mockResolvedValueOnce({ data: { version: 2, state: 'verified' } })
    v1Client.promoteRegisteredHost.mockResolvedValueOnce({ data: { version: 2, state: 'active' } })

    const identity = {
      siteId: 's_1',
      userId: 'u_1',
      teamId: 't_1',
      requestedUrl: 'https://example.com/',
      catalogSiteId: 1,
      warehouse: 'w',
      namespace: 'ns',
      version: 1,
      revision: 1,
      catalogRevision: 0,
      dataVersion: 1,
    }
    const client = useGscdumpClient()
    await client.verifyRegisteredHost('s_1', { version: 2, identity })
    await client.promoteRegisteredHost('s_1', { version: 2, identity })

    expect(timeoutSpy).toHaveBeenCalledWith(300_000)
    expect(createPublicV1Client).toHaveBeenCalledWith(undefined, expect.objectContaining({ attempts: 1 }))
    timeoutSpy.mockRestore()
  })

  it('preserves caller abort reason on getIndexingUrls instead of converting to HTTP 504', async () => {
    const controller = new AbortController()
    const abortReason = new DOMException('Client disconnected', 'AbortError')
    controller.abort(abortReason)
    v1Client.listSiteIndexingUrls.mockRejectedValueOnce(new GscdumpV1Error({
      code: 'aborted',
      message: 'Request aborted',
      retryable: false,
      details: {},
    }))

    await expect(useGscdumpClient().getIndexingUrls('s_1', { limit: 25, offset: 0 }, { signal: controller.signal }))
      .rejects
      .toBe(abortReason)
  })
})
