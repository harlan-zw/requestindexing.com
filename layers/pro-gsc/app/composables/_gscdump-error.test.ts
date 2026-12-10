import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { describe, expect, it } from 'vitest'
import { refusalMessage } from '../../shared/entitlement-copy'
import { isGscdumpError, parseGscdumpError } from './_gscdump-error'

describe('parseGscdumpError', () => {
  it('explains ad blocker and connection causes on an online network failure', () => {
    const sdkError = new GscdumpV1Error({
      code: 'network_error',
      message: 'partner.sites.indexing.diagnostics.get: network request failed',
      retryable: true,
      details: { attempts: 3 },
      cause: new TypeError('Failed to fetch'),
    })

    expect(parseGscdumpError(sdkError, { online: true })).toEqual({
      code: 'NETWORK',
      retry: true,
      message: 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site.',
    })

    expect(parseGscdumpError(new TypeError('Failed to fetch'), { online: true })).toEqual({
      code: 'NETWORK',
      retry: true,
      message: 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site.',
    })
  })

  it('classifies Nuxt createError-wrapped transport failures with synthetic 500 as NETWORK', () => {
    const nuxtWrapped = Object.assign(new Error('partner.sites.indexing.diagnostics.get: network request failed'), {
      statusCode: 500,
      status: 500,
      cause: new TypeError('Failed to fetch'),
    })

    expect(parseGscdumpError(nuxtWrapped, { online: true })).toEqual({
      code: 'NETWORK',
      retry: true,
      message: 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site.',
    })

    expect(parseGscdumpError({
      statusCode: 500,
      message: 'partner.sites.indexing.diagnostics.get: network request failed',
    }, { online: true })).toEqual({
      code: 'NETWORK',
      retry: true,
      message: 'Could not reach Request Indexing. Check your connection, or pause ad blockers and privacy extensions for this site.',
    })

    expect(parseGscdumpError({
      statusCode: 500,
      message: 'Internal error',
      data: { code: 'internal_error', message: 'Internal error' },
    }, { online: true })).toMatchObject({
      code: 'SERVER',
      status: 500,
    })
  })

  it('reports offline state when navigator is offline', () => {
    expect(parseGscdumpError(new TypeError('Failed to fetch'), { online: false })).toEqual({
      code: 'NETWORK',
      retry: true,
      message: 'You are offline. Reconnect to the internet, then retry.',
    })
  })
  it('classifies 403 gsc_site_host_mismatch as HOST_MISMATCH, never AUTH', () => {
    const h3Error = {
      statusCode: 403,
      statusMessage: 'gsc_site_host_mismatch',
      data: {
        code: 'gsc_site_host_mismatch',
        expectedHost: 'www.alpha.example',
        registeredHost: 'alpha.example',
      },
    }

    const parsed = parseGscdumpError(h3Error)
    expect(isGscdumpError(parsed)).toBe(true)
    expect(parsed).toMatchObject({
      code: 'HOST_MISMATCH',
      retry: false,
      status: 403,
      message: 'Search Console tracks alpha.example, while this Site uses www.alpha.example.',
    })
    expect(parsed.message).not.toContain('Authentication failed')
  })

  it('classifies 409 gsc_site_held as the hold refusal, with or without its details', () => {
    const withoutDetails = parseGscdumpError({ statusCode: 409, statusMessage: 'gsc_site_held', data: { code: 'gsc_site_held', hold: 'size_pending' } })
    expect(withoutDetails).toMatchObject({ code: 'REFUSED', refusal: { reason: 'site_held', hold: 'size_pending' }, status: 409, retry: false })
    expect(withoutDetails.message).toBe(refusalMessage({ reason: 'site_held', hold: 'size_pending' }))
    expect(parseGscdumpError({ statusCode: 409, statusMessage: 'gsc_site_held', data: { code: 'gsc_site_held', hold: 'size_from_a_newer_engine' } }).code).not.toBe('REFUSED')
  })

  it('classifies bare 403 gsc_site_host_mismatch without host details as HOST_MISMATCH', () => {
    const parsed = parseGscdumpError({
      statusCode: 403,
      statusMessage: 'gsc_site_host_mismatch',
    })

    expect(parsed).toMatchObject({
      code: 'HOST_MISMATCH',
      retry: false,
      status: 403,
      message: 'Search Console is linked to another host.',
    })
  })
})
