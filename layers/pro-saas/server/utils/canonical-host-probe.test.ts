import { describe, expect, it, vi } from 'vitest'
import { probeCanonicalHost, probeCanonicalHostRedirect, probeSiteMoveRedirect } from './canonical-host-probe'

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

  it('ignores temporary redirects, cross-domain redirects, broken 4xx/5xx targets, private hosts, and network errors', async () => {
    const tempFetch = vi.fn(async () => response(302, { location: 'https://www.example.com/' }))
    expect(await probeCanonicalHostRedirect('example.com', { fetch: tempFetch })).toBeNull()

    const crossFetch = vi.fn(async () => response(301, { location: 'https://other.org/' }))
    expect(await probeCanonicalHostRedirect('example.com', { fetch: crossFetch })).toBeNull()

    const brokenFetch = vi.fn(async (url: string) =>
      url === 'https://example.com/' ? response(308, { location: 'https://www.example.com/' }) : response(500),
    )
    expect(await probeCanonicalHostRedirect('example.com', { fetch: brokenFetch })).toBeNull()

    const errFetch = vi.fn(async () => {
      throw new TypeError('dns failed')
    })
    expect(await probeCanonicalHostRedirect('127.0.0.1', { fetch: errFetch })).toBeNull()
    expect(errFetch).not.toHaveBeenCalled()
    expect(await probeCanonicalHostRedirect('example.com', { fetch: errFetch })).toBeNull()
  })

  it('normalizes URL-prefixed and sc-domain inputs for legacy imported sites', async () => {
    const redirectFetch = vi.fn(async (url: string) =>
      url === 'https://freebench.org/' ? response(308, { location: 'https://www.freebench.org/' }) : response(200),
    )
    expect(await probeCanonicalHostRedirect('https://freebench.org/', { fetch: redirectFetch })).toEqual({
      _tag: 'host-redirects',
      from: 'freebench.org',
      to: 'www.freebench.org',
    })
    expect(await probeCanonicalHostRedirect('sc-domain:freebench.org', { fetch: redirectFetch })).toEqual({
      _tag: 'host-redirects',
      from: 'freebench.org',
      to: 'www.freebench.org',
    })
  })

  it('detects a migrated Blogger blogspot host permanently redirecting to a custom domain', async () => {
    const migratedFetch = vi.fn(async (url: string) => {
      if (url === 'https://demo.blogspot.com/')
        return response(301, { location: 'https://www.customblog.example/' })
      return response(200)
    })

    expect(await probeCanonicalHostRedirect('demo.blogspot.com', { fetch: migratedFetch })).toEqual({
      _tag: 'host-redirects',
      from: 'demo.blogspot.com',
      to: 'www.customblog.example',
    })

    // Regional blogspot redirects (blogspot.com -> blogspot.co.uk) are not custom domain migrations.
    const regionalFetch = vi.fn(async (url: string) => {
      if (url === 'https://demo.blogspot.com/')
        return response(301, { location: 'https://demo.blogspot.co.uk/' })
      return response(200)
    })
    expect(await probeCanonicalHostRedirect('demo.blogspot.com', { fetch: regionalFetch })).toBeNull()
  })

  it('degrades cleanly when publicFetch rejects private DNS/egress errors', async () => {
    const ssrfError = Object.assign(new Error('Blocked private IPv4: 127.0.0.1'), { statusCode: 422 })
    const egressError = Object.assign(new Error('Public egress unavailable'), { code: 'PUBLIC_EGRESS_UNAVAILABLE' })

    expect(await probeCanonicalHostRedirect('example.com', { fetch: vi.fn().mockRejectedValue(ssrfError) })).toBeNull()
    expect(await probeCanonicalHostRedirect('example.com', { fetch: vi.fn().mockRejectedValue(egressError) })).toBeNull()
    expect(await probeCanonicalHostRedirect('metadata.google.internal', { fetch: vi.fn() })).toBeNull()
  })
})

// The pair badge on Connect a Site must tell "no redirect" from "could not
// see": a blocked, broken, or unreachable host is the second.
describe('probeCanonicalHost', () => {
  it('answers Redirects for a permanent redirect to the sibling host', async () => {
    const fetchFn = vi.fn(async (url: string) => url === 'https://studio-example.de/' ? response(308, { location: 'https://www.studio-example.de/' }) : response(200))
    expect(await probeCanonicalHost('studio-example.de', { fetch: fetchFn })).toEqual({
      _tag: 'Redirects',
      redirect: { _tag: 'host-redirects', from: 'studio-example.de', to: 'www.studio-example.de' },
    })
  })

  it('answers NoRedirect only when the host serves its own page', async () => {
    expect(await probeCanonicalHost('studio-example.de', { fetch: vi.fn(async () => response(200)) })).toEqual({ _tag: 'NoRedirect' })
    const samePath = vi.fn(async (url: string) => url === 'https://studio-example.de/' ? response(301, { location: 'https://studio-example.de/de/' }) : response(200))
    expect(await probeCanonicalHost('studio-example.de', { fetch: samePath })).toEqual({ _tag: 'NoRedirect' })
  })

  // A redirect the probe does not follow hides where the host ends up. Read
  // as "no redirect", it made the picker recommend the redirecting host.
  it.each([
    ['a 302 to the sibling', response(302, { location: 'https://studio-example.de/' })],
    ['a 307 to the sibling', response(307, { location: 'https://studio-example.de/' })],
    ['a 303 to the sibling', response(303, { location: 'https://studio-example.de/' })],
    ['a permanent redirect to another domain', response(301, { location: 'https://other-example.org/' })],
    ['a permanent redirect with no location', response(308)],
  ])('answers Unknown for %s', async (_, answer) => {
    expect(await probeCanonicalHost('www.studio-example.de', { fetch: vi.fn(async () => answer.clone()) })).toEqual({ _tag: 'Unknown' })
  })

  it('answers Unknown when the host refuses, fails, or cannot be reached', async () => {
    expect(await probeCanonicalHost('studio-example.de', { fetch: vi.fn(async () => response(403)) })).toEqual({ _tag: 'Unknown' })
    expect(await probeCanonicalHost('studio-example.de', { fetch: vi.fn(async () => response(503)) })).toEqual({ _tag: 'Unknown' })
    const broken = vi.fn(async (url: string) => url === 'https://studio-example.de/' ? response(308, { location: 'https://www.studio-example.de/' }) : response(500))
    expect(await probeCanonicalHost('studio-example.de', { fetch: broken })).toEqual({ _tag: 'Unknown' })
    expect(await probeCanonicalHost('studio-example.de', { fetch: vi.fn().mockRejectedValue(new TypeError('fetch failed')) })).toEqual({ _tag: 'Unknown' })
    const egressError = Object.assign(new Error('Public egress unavailable'), { code: 'PUBLIC_EGRESS_UNAVAILABLE' })
    expect(await probeCanonicalHost('studio-example.de', { fetch: vi.fn().mockRejectedValue(egressError) })).toEqual({ _tag: 'Unknown' })
  })

  it('answers Unknown when the hop limit stops the check before the chain ends', async () => {
    const loop = vi.fn(async (url: string) => url === 'https://studio-example.de/'
      ? response(308, { location: 'https://www.studio-example.de/' })
      : response(308, { location: 'https://studio-example.de/' }))
    expect(await probeCanonicalHost('studio-example.de', { fetch: loop })).toEqual({ _tag: 'Unknown' })
  })
})

describe('probeSiteMoveRedirect', () => {
  it('classifies permanent apex <-> www redirect as CanonicalRedirect with status code', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url === 'https://example.com/' ? response(301, { location: 'https://www.example.com/' }) : response(200),
    )
    expect(await probeSiteMoveRedirect('example.com', { fetch: fetchFn })).toEqual({
      _tag: 'CanonicalRedirect',
      from: 'example.com',
      to: 'www.example.com',
      status: 301,
    })
  })

  it('classifies permanent cross-domain redirect to a live destination as DomainMoved', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url === 'https://old-brand.example/' ? response(308, { location: 'https://new-brand.example/' }) : response(200),
    )
    expect(await probeSiteMoveRedirect('old-brand.example', { fetch: fetchFn })).toEqual({
      _tag: 'DomainMoved',
      from: 'old-brand.example',
      to: 'new-brand.example',
      status: 308,
    })
  })

  it('guards against redirect loops back to the source host', async () => {
    const loopFetch = vi.fn(async (url: string) =>
      url === 'https://old-brand.example/'
        ? response(301, { location: 'https://new-brand.example/' })
        : response(301, { location: 'https://old-brand.example/' }),
    )
    expect(await probeSiteMoveRedirect('old-brand.example', { fetch: loopFetch })).toEqual({ _tag: 'Unknown' })
  })

  it('rejects temporary redirects and dead destinations', async () => {
    const tempFetch = vi.fn(async () => response(302, { location: 'https://new-brand.example/' }))
    expect(await probeSiteMoveRedirect('old-brand.example', { fetch: tempFetch })).toEqual({ _tag: 'Unknown' })

    const deadTargetFetch = vi.fn(async (url: string) =>
      url === 'https://old-brand.example/' ? response(301, { location: 'https://dead-brand.example/' }) : response(404),
    )
    expect(await probeSiteMoveRedirect('old-brand.example', { fetch: deadTargetFetch })).toEqual({ _tag: 'Unknown' })
  })

  it('follows multi-hop permanent redirect chains to the final 2xx destination host', async () => {
    const chainFetch = vi.fn(async (url: string) => {
      if (url === 'https://demo.blogspot.com/')
        return response(301, { location: 'https://custom.example/' })
      if (url === 'https://custom.example/')
        return response(308, { location: 'https://www.custom.example/' })
      return response(200)
    })
    expect(await probeSiteMoveRedirect('demo.blogspot.com', { fetch: chainFetch })).toEqual({
      _tag: 'DomainMoved',
      from: 'demo.blogspot.com',
      to: 'www.custom.example',
      status: 301,
    })
  })

  it('rejects mixed permanent-to-temporary redirect chains', async () => {
    const mixedFetch = vi.fn(async (url: string) => {
      if (url === 'https://old-brand.example/')
        return response(301, { location: 'https://mid.example/' })
      if (url === 'https://mid.example/')
        return response(302, { location: 'https://new-brand.example/' })
      return response(200)
    })
    expect(await probeSiteMoveRedirect('old-brand.example', { fetch: mixedFetch })).toEqual({ _tag: 'Unknown' })
  })

  it('returns NoRedirect when the host serves 2xx directly', async () => {
    expect(await probeSiteMoveRedirect('example.com', { fetch: vi.fn(async () => response(200)) })).toEqual({ _tag: 'NoRedirect' })
  })
})
