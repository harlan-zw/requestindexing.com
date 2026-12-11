// A Site gscdump holds for its size has no registered host identity. Since
// gscdump.com #2002 the identity read names the hold in the entitlement
// refusal shape. Before, every identity failure answered the same 503, so
// IndexNow and Watched URL reads failed with no reason.

import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { createApp, createError, defineEventHandler, toWebHandler } from 'h3'
import { createFetch } from 'ofetch'
import { describe, expect, it } from 'vitest'
import { parseGscdumpError } from '#layers/pro-gsc/app/composables/_gscdump-error'
import { holdMessage } from '#layers/pro-gsc/shared/entitlement-copy'
import { assertRegisteredGscSiteScope } from './registered-site-scope'

const linkedSites = [{ localSiteId: 'local', domain: 'https://studio-example.de', property: 'sc-domain:studio-example.de', principalIds: ['u_studio'], upstreamTeamId: 't_studio' }]

function refusedIdentity(details: Record<string, unknown>, retryable = false) {
  return async () => {
    throw new GscdumpV1Error({ code: 'service_unavailable', message: 'gscdump holds this Site, so it has no registered host identity.', status: 503, retryable, details })
  }
}

describe('assertRegisteredGscSiteScope', () => {
  it.each(['size_limit', 'sitemap_limit', 'size_unknown', 'size_pending'] as const)('names the %s hold when gscdump holds the Site', async (hold) => {
    // gscdump retries only `size_pending`, after its next size measurement.
    const details = hold === 'size_pending' ? { reason: 'site_held', hold, retryAfterSeconds: 600 } : { reason: 'site_held', hold }
    await expect(assertRegisteredGscSiteScope('s_studio', linkedSites, refusedIdentity(details, hold === 'size_pending'))).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: 'gsc_site_held',
      data: { code: 'gsc_site_held', hold, details: { reason: 'site_held', hold } },
    })
  })

  it('reads the hold from an identity failure already rethrown as an H3 error', async () => {
    const rethrown = createError({ statusCode: 503, data: { code: 'service_unavailable', details: { reason: 'site_held', hold: 'size_limit' } } })
    await expect(assertRegisteredGscSiteScope('s_studio', linkedSites, async () => {
      throw rethrown
    })).rejects.toMatchObject({ statusCode: 409, statusMessage: 'gsc_site_held', data: { hold: 'size_limit' } })
  })

  // Before gscdump.com #2002 a held Site answered `catalog-unavailable`.
  it.each([
    { reason: 'catalog-unavailable' },
    { reason: 'catalog-pending', retryAfterSeconds: 120 },
    { reason: 'site_held', hold: 'size_from_a_newer_engine' },
    { reason: 'site_held' },
  ])('keeps the unavailable answer for %o', async (details) => {
    await expect(assertRegisteredGscSiteScope('s_studio', linkedSites, refusedIdentity(details))).rejects.toMatchObject({
      statusCode: 503,
      statusMessage: 'gsc_site_scope_unavailable',
    })
  })

  it('reaches the browser as the canonical hold message through an app route', async () => {
    const app = createApp()
    app.use('/api/held', defineEventHandler(() => assertRegisteredGscSiteScope('s_studio', linkedSites, refusedIdentity({ reason: 'site_held', hold: 'size_limit' }))))
    const handler = toWebHandler(app)
    const $fetch = createFetch({ fetch: ((input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init))) as typeof fetch })
    const failure = await $fetch('https://requestindexing.test/api/held').catch((error: unknown) => error)

    expect(parseGscdumpError(failure)).toMatchObject({
      code: 'REFUSED',
      refusal: { reason: 'site_held', hold: 'size_limit' },
      message: holdMessage('size_limit'),
      retry: false,
    })
  })
})
