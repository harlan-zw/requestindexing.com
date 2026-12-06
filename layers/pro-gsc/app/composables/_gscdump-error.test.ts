import { describe, expect, it } from 'vitest'
import { isGscdumpError, parseGscdumpError } from './_gscdump-error'

describe('parseGscdumpError', () => {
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
