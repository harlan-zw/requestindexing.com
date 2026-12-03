import { describe, expect, it, vi } from 'vitest'
import { probeCanonicalHostRedirect } from './canonical-host-probe'

function response(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, headers })
}

describe('probeCanonicalHostRedirect', () => {
  it('returns host-redirects when apex permanently redirects to www', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === 'https://freebench.org/')
        return response(308, { location: 'https://www.freebench.org/' })
      return response(200)
    })

    expect(await probeCanonicalHostRedirect('freebench.org', { fetch: fetchFn })).toEqual({
      _tag: 'host-redirects',
      from: 'freebench.org',
      to: 'www.freebench.org',
    })
  })

  it('falls back to GET when HEAD returns 405', async () => {
    const fetchFn = vi.fn(async (url: string, init: { method: 'HEAD' | 'GET' }) => {
      if (url === 'https://example.com/' && init.method === 'HEAD')
        return response(405)
      if (url === 'https://example.com/' && init.method === 'GET')
        return response(301, { location: 'https://www.example.com/' })
      return response(200)
    })

    expect(await probeCanonicalHostRedirect('example.com', { fetch: fetchFn })).toEqual({
      _tag: 'host-redirects',
      from: 'example.com',
      to: 'www.example.com',
    })
  })

  it('ignores temporary redirects, cross-domain redirects, private hosts, and network errors', async () => {
    const tempFetch = vi.fn(async () => response(302, { location: 'https://www.example.com/' }))
    expect(await probeCanonicalHostRedirect('example.com', { fetch: tempFetch })).toBeNull()

    const crossFetch = vi.fn(async () => response(301, { location: 'https://other.org/' }))
    expect(await probeCanonicalHostRedirect('example.com', { fetch: crossFetch })).toBeNull()

    const errFetch = vi.fn(async () => {
      throw new TypeError('dns failed')
    })
    expect(await probeCanonicalHostRedirect('127.0.0.1', { fetch: errFetch })).toBeNull()
    expect(errFetch).not.toHaveBeenCalled()
    expect(await probeCanonicalHostRedirect('example.com', { fetch: errFetch })).toBeNull()
  })
})
