import type { PropertyPickerInput } from './property-picker'
import { describe, expect, it } from 'vitest'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'
import { apexWwwNotice, apexWwwPairs, filterPickerProperties, isPathScopedProperty, isPreviewMirrorHost, projectPropertyPicker, propertyKindLabel, propertyPickerBlocksConnect, recommendedPairRow, resolveConnectRedirectGuard, settlePairProbe, singleConnectableProperty } from './property-picker'

function loaded(data: PropertyPickerInput['data'], connectedDomains: string[] = []): PropertyPickerInput {
  return { queryStatus: 'success', data, sitesLoaded: true, connectedDomains: new Set(connectedDomains) }
}

describe('projectPropertyPicker', () => {
  // The 2026-10-01 replay: a Google account with no property saw a bare
  // address box and no word about why the list was missing.
  it('says the Google account has no property, and blocks connecting', () => {
    const state = projectPropertyPicker(loaded({ connected: true, properties: [] }))

    expect(state).toEqual({ _tag: 'NoProperties' })
    expect(propertyPickerBlocksConnect(state)).toBe(true)
  })

  it('asks for Google when the account has no gscdump connection', () => {
    expect(projectPropertyPicker(loaded({ connected: false, properties: [] }))).toEqual({ _tag: 'NotConnected' })
  })

  it('lists one row per host, the verified Domain property first', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:draft.dev', permissionLevel: 'siteUnverifiedUser' },
      ],
    }))

    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'sc-domain:example.com', domain: 'example.com', verified: true, preview: false },
        { siteUrl: 'sc-domain:draft.dev', domain: 'draft.dev', verified: false, preview: false },
      ],
    })
    expect(propertyPickerBlocksConnect(state)).toBe(false)
  })

  it('blocks connecting when every listed property is unverified', () => {
    const state = projectPropertyPicker(loaded({ connected: true, properties: [{ siteUrl: 'sc-domain:draft.dev', permissionLevel: 'siteUnverifiedUser' }] }))

    expect(propertyPickerBlocksConnect(state)).toBe(true)
  })

  it('leaves out a property the Team already connected', () => {
    const state = projectPropertyPicker(loaded(
      { connected: true, properties: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] },
      ['example.com'],
    ))

    expect(state).toEqual({ _tag: 'AllConnected' })
  })

  it('leaves out an imported URL-prefix Site without hiding its distinct www host', () => {
    const domain = connectedSiteDomain({ domain: null, property: 'https://example.com/' })!
    expect(projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/', permissionLevel: 'siteOwner' },
      ],
    }, [domain]))).toEqual({
      _tag: 'Properties',
      properties: [{ siteUrl: 'https://www.example.com/', domain: 'www.example.com', verified: true, preview: false }],
    })
  })

  it('uses the saved registered host of an imported Domain property', () => {
    const domain = connectedSiteDomain({ domain: null, property: 'sc-domain:example.com', gscdumpSiteUrl: 'www.example.com' })!
    expect(projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/', permissionLevel: 'siteOwner' },
      ],
    }, [domain]))).toEqual({
      _tag: 'Properties',
      properties: [{ siteUrl: 'sc-domain:example.com', domain: 'example.com', verified: true, preview: false }],
    })
  })

  it.each([
    ['AUTH_EXPIRED', 'Reconnect'],
    ['GSCDUMP_NOT_CONNECTED', 'Reconnect'],
    ['USER_PROVISIONING', 'Provisioning'],
    ['GSCDUMP_ERROR', 'Failed'],
  ] as const)('reads the %s answer as %s with its message', (reason, tag) => {
    const state = projectPropertyPicker(loaded({ connected: true, properties: [], error: { reason, message: 'Server words.' } }))

    expect(state).toEqual({ _tag: tag, message: 'Server words.' })
  })

  it('reads a failed request as a failed read, never as no properties', () => {
    expect(projectPropertyPicker({ queryStatus: 'error', data: null, sitesLoaded: true, connectedDomains: new Set() })._tag).toBe('Failed')
  })

  it('blocks nothing while the list loads', () => {
    const state = projectPropertyPicker({ queryStatus: 'pending', data: null, sitesLoaded: true, connectedDomains: new Set() })

    expect(state).toEqual({ _tag: 'Loading' })
    expect(propertyPickerBlocksConnect(state)).toBe(false)
  })

  it('blocks nothing while gscdump is still provisioning the account', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [],
      error: { reason: 'USER_PROVISIONING', message: 'Preparing your Search Console workspace.' },
    }))

    expect(state).toEqual({ _tag: 'Provisioning', message: 'Preparing your Search Console workspace.' })
    expect(propertyPickerBlocksConnect(state)).toBe(false)
  })

  // The 2026-10-01 replay: the realtime resync re-read the list about 3 s
  // after load, and the picker went back to "Reading your Search Console
  // properties." until the second read landed, 10 to 13 s in all.
  it('keeps the last answer on screen while a re-read runs', () => {
    const state = projectPropertyPicker({ ...loaded({ connected: true, properties: [] }), queryStatus: 'pending' })

    expect(state).toEqual({ _tag: 'NoProperties' })
  })

  it('stays loading until the Team\'s Sites answer, so a connected property never shows as connectable', () => {
    const state = projectPropertyPicker({
      ...loaded({ connected: true, properties: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] }),
      sitesLoaded: false,
    })

    expect(state).toEqual({ _tag: 'Loading' })
  })

  it('demotes ephemeral preview and staging mirrors below production hosts', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://aaa-demo.vercel.app/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://bbb-demo.lovable.app/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:zeta.example', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:unverified.example', permissionLevel: 'siteUnverifiedUser' },
      ],
    }))

    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'sc-domain:zeta.example', domain: 'zeta.example', verified: true, preview: false },
        { siteUrl: 'https://aaa-demo.vercel.app/', domain: 'aaa-demo.vercel.app', verified: true, preview: true },
        { siteUrl: 'https://bbb-demo.lovable.app/', domain: 'bbb-demo.lovable.app', verified: true, preview: true },
        { siteUrl: 'sc-domain:unverified.example', domain: 'unverified.example', verified: false, preview: false },
      ],
    })
  })
})

describe('isPreviewMirrorHost', () => {
  it.each([
    ['demo-app.vercel.app', true],
    ['demo-app.lovable.app', true],
    ['staging.example.com', true],
    ['example.com', false],
    ['draft.dev', false],
    ['vercel.app', false],
    ['lovable.app', false],
  ] as const)('classifies %s as preview=%s', (host, expected) => {
    expect(isPreviewMirrorHost(host, [])).toBe(expected)
  })

  // gscdump parity: a free host such as GitHub Pages is often the real site.
  // It is a mirror only when the same account also lists a custom domain.
  it.each([
    'studio-example.github.io',
    'studio-example.pages.dev',
    'studio-example.netlify.app',
    'studio-example.web.app',
    'studio-example.webflow.io',
    'studio-example.framer.website',
    'studio-example.gitlab.io',
  ])('reads a lone %s as the production site', (host) => {
    expect(isPreviewMirrorHost(host, [host])).toBe(false)
    expect(isPreviewMirrorHost(host, [host, 'other-example.github.io'])).toBe(false)
    expect(isPreviewMirrorHost(host, [host, 'studio-example.bolt.host'])).toBe(false)
  })

  it('reads a free host as a mirror when the account also lists a custom domain', () => {
    expect(isPreviewMirrorHost('studio-example.github.io', ['studio-example.github.io', 'studio-example.de'])).toBe(true)
  })

  it('keeps AI builder hosts as previews with no custom domain listed', () => {
    expect(isPreviewMirrorHost('studio-example.lovable.app', ['studio-example.lovable.app'])).toBe(true)
    expect(isPreviewMirrorHost('studio-example.bolt.host', ['studio-example.bolt.host'])).toBe(true)
  })
})

describe('preview badges in the property list', () => {
  it('lists a lone free-host property as a production site', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [{ siteUrl: 'https://studio-example.github.io/', permissionLevel: 'siteOwner' }],
    }))

    expect(state).toEqual({
      _tag: 'Properties',
      properties: [{ siteUrl: 'https://studio-example.github.io/', domain: 'studio-example.github.io', verified: true, preview: false }],
    })
  })

  // A second free host is not a custom domain, so neither reads as a mirror.
  it('lists two free-host properties as production sites', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.github.io/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://studio-example.pages.dev/', permissionLevel: 'siteOwner' },
      ],
    }))

    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://studio-example.github.io/', domain: 'studio-example.github.io', verified: true, preview: false },
        { siteUrl: 'https://studio-example.pages.dev/', domain: 'studio-example.pages.dev', verified: true, preview: false },
      ],
    })
  })

  it('badges a free-host property as a preview next to a custom domain, even one already connected', () => {
    const properties = [
      { siteUrl: 'https://studio-example.github.io/', permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
    ]

    expect(projectPropertyPicker(loaded({ connected: true, properties }))).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'sc-domain:studio-example.de', domain: 'studio-example.de', verified: true, preview: false },
        { siteUrl: 'https://studio-example.github.io/', domain: 'studio-example.github.io', verified: true, preview: true },
      ],
    })
    expect(projectPropertyPicker(loaded({ connected: true, properties }, ['studio-example.de']))).toEqual({
      _tag: 'Properties',
      properties: [{ siteUrl: 'https://studio-example.github.io/', domain: 'studio-example.github.io', verified: true, preview: true }],
    })
  })
})

describe('apex and www pairs', () => {
  const apex = { siteUrl: 'https://studio-example.de/', domain: 'studio-example.de', verified: true, preview: false }
  const www = { siteUrl: 'https://www.studio-example.de/', domain: 'www.studio-example.de', verified: true, preview: false }
  const settled = (redirects: Record<string, string> = {}) => ({ _tag: 'Settled' as const, redirects: new Map(Object.entries(redirects)) })

  it('lists the apex and its www sibling next to each other', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:studio-example.dk', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }))

    expect(state._tag === 'Properties' && state.properties.map(row => row.domain)).toEqual(['studio-example.de', 'www.studio-example.de', 'studio-example.dk'])
    expect(state._tag === 'Properties' && apexWwwPairs(state.properties)).toEqual([{ apex, www }])
  })

  it('finds no pair for one host or for unrelated subdomains', () => {
    expect(apexWwwPairs([apex])).toEqual([])
    expect(apexWwwPairs([apex, { ...www, siteUrl: 'https://blog.studio-example.de/', domain: 'blog.studio-example.de' }])).toEqual([])
  })

  it('recommends nothing until the redirect check answers', () => {
    expect(recommendedPairRow({ apex, www }, { _tag: 'Pending' })).toBeNull()
  })

  it('recommends the host the other one redirects to', () => {
    expect(recommendedPairRow({ apex, www }, settled({ 'studio-example.de': 'www.studio-example.de' }))).toEqual({ row: www, reason: 'Redirect' })
    expect(recommendedPairRow({ apex, www }, settled({ 'www.studio-example.de': 'studio-example.de' }))).toEqual({ row: apex, reason: 'Redirect' })
  })

  it('falls back to the Domain property, then to the www host, with no redirect evidence', () => {
    const domain = { ...apex, siteUrl: 'sc-domain:studio-example.de' }
    expect(recommendedPairRow({ apex: domain, www }, settled())).toEqual({ row: domain, reason: 'Fallback' })
    expect(recommendedPairRow({ apex, www }, settled())).toEqual({ row: www, reason: 'Fallback' })
  })

  it('recommends no row Google has not verified for this account', () => {
    expect(recommendedPairRow({ apex, www: { ...www, verified: false } }, settled())).toBeNull()
  })

  it('recommends nothing when the redirect check failed', () => {
    expect(recommendedPairRow({ apex, www }, { _tag: 'Failed' })).toBeNull()
  })

  describe('settlePairProbe', () => {
    const pair = { apex, www }

    it('reads two answers with no redirect as no redirect', () => {
      expect(settlePairProbe(pair, [{ _tag: 'NoRedirect' }, { _tag: 'NoRedirect' }])).toEqual(settled())
    })

    it('fails the pair when a check fails and no redirect inside the pair was found', () => {
      expect(settlePairProbe(pair, [{ _tag: 'Failed' }, { _tag: 'NoRedirect' }])).toEqual({ _tag: 'Failed' })
      expect(settlePairProbe(pair, [{ _tag: 'Failed' }, { _tag: 'Failed' }])).toEqual({ _tag: 'Failed' })
      // A redirect to a third host does not decide between the two.
      expect(settlePairProbe(pair, [{ _tag: 'Redirects', from: 'studio-example.de', to: 'studio-example.com' }, { _tag: 'Failed' }])).toEqual({ _tag: 'Failed' })
    })

    it('lets a redirect inside the pair decide when the other check failed', () => {
      expect(settlePairProbe(pair, [{ _tag: 'Redirects', from: 'studio-example.de', to: 'www.studio-example.de' }, { _tag: 'Failed' }]))
        .toEqual(settled({ 'studio-example.de': 'www.studio-example.de' }))
    })
  })

  describe('apexWwwNotice', () => {
    const lead = 'Search Console lists studio-example.de and www.studio-example.de. Request Indexing inspects only the host you connect.'

    it('asks for the host the site redirects to while no host is recommended', () => {
      expect(apexWwwNotice({ apex, www }, null)).toBe(`${lead} Connect the host your site redirects to.`)
    })

    it('names the host the other one redirects to', () => {
      expect(apexWwwNotice({ apex, www }, { row: www, reason: 'Redirect' })).toBe(`${lead} Connect www.studio-example.de, the host your site redirects to.`)
    })

    it('names the recommended host without claiming a redirect when none was found', () => {
      expect(apexWwwNotice({ apex, www }, { row: www, reason: 'Fallback' })).toBe(`${lead} Request Indexing found no permanent redirect between them. Connect www.studio-example.de.`)
    })
  })
})

describe('resolveConnectRedirectGuard', () => {
  it('suggests connecting the canonical target when a verified property covers it', () => {
    const guard = resolveConnectRedirectGuard({
      from: 'example.com',
      to: 'www.example.com',
      properties: [
        { siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/', permissionLevel: 'siteOwner' },
      ],
      connectedDomains: new Set(),
    })

    expect(guard).toEqual({
      _tag: 'connect-target',
      from: 'example.com',
      to: 'www.example.com',
      targetSiteUrl: 'https://www.example.com/',
    })
  })

  it('prefers a Domain property when it covers a migrated or www target', () => {
    const guard = resolveConnectRedirectGuard({
      from: 'demo.blogspot.com',
      to: 'www.customblog.example',
      properties: [
        { siteUrl: 'https://demo.blogspot.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:customblog.example', permissionLevel: 'siteOwner' },
      ],
      connectedDomains: new Set(),
    })

    expect(guard).toEqual({
      _tag: 'connect-target',
      from: 'demo.blogspot.com',
      to: 'www.customblog.example',
      targetSiteUrl: 'sc-domain:customblog.example',
    })
  })

  it('reports already-connected when the canonical target is already in the Team', () => {
    const guard = resolveConnectRedirectGuard({
      from: 'example.com',
      to: 'www.example.com',
      properties: [{ siteUrl: 'https://www.example.com/', permissionLevel: 'siteOwner' }],
      connectedDomains: new Set(['www.example.com']),
    })

    expect(guard).toEqual({
      _tag: 'already-connected',
      from: 'example.com',
      to: 'www.example.com',
    })
  })

  it('asks to verify the canonical target when no verified property covers it', () => {
    const guard = resolveConnectRedirectGuard({
      from: 'demo.blogspot.com',
      to: 'www.customblog.example',
      properties: [{ siteUrl: 'https://demo.blogspot.com/', permissionLevel: 'siteOwner' }],
      connectedDomains: new Set(),
    })

    expect(guard).toEqual({
      _tag: 'verify-target',
      from: 'demo.blogspot.com',
      to: 'www.customblog.example',
    })

    // An apex URL-prefix property does not cover its www sibling in Search Console.
    expect(resolveConnectRedirectGuard({
      from: 'example.com',
      to: 'www.example.com',
      properties: [{ siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' }],
      connectedDomains: new Set(),
    })).toEqual({
      _tag: 'verify-target',
      from: 'example.com',
      to: 'www.example.com',
    })

    // HTTP-only, subdirectory-scoped, or non-default-port properties do not cover https://www.example.com/.
    expect(resolveConnectRedirectGuard({
      from: 'example.com',
      to: 'www.example.com',
      properties: [
        { siteUrl: 'http://www.example.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/blog/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com:8443/', permissionLevel: 'siteOwner' },
      ],
      connectedDomains: new Set(),
    })).toEqual({
      _tag: 'verify-target',
      from: 'example.com',
      to: 'www.example.com',
    })
  })
})

describe('propertyKindLabel', () => {
  it.each([
    ['sc-domain:example.com', 'Domain'],
    ['https://example.com/', 'URL prefix'],
    ['http://sub.example.com/blog/', 'URL prefix'],
  ] as const)('labels %s as %s', (siteUrl, label) => {
    expect(propertyKindLabel(siteUrl)).toBe(label)
  })
})

describe('filterPickerProperties', () => {
  const properties = [
    { siteUrl: 'sc-domain:alorair.com', domain: 'alorair.com', verified: true, preview: false },
    { siteUrl: 'https://shop.alorair.com/', domain: 'shop.alorair.com', verified: true, preview: false },
    { siteUrl: 'sc-domain:northwind.co', domain: 'northwind.co', verified: false, preview: false },
  ]

  it('returns all properties when the query is blank', () => {
    expect(filterPickerProperties(properties, '   ')).toEqual(properties)
  })

  it('matches by domain, raw property URL, or type label case-insensitively', () => {
    expect(filterPickerProperties(properties, 'NORTHWIND').map(p => p.domain)).toEqual(['northwind.co'])
    expect(filterPickerProperties(properties, 'url prefix').map(p => p.domain)).toEqual(['shop.alorair.com'])
    expect(filterPickerProperties(properties, 'sc-domain:alorair').map(p => p.domain)).toEqual(['alorair.com'])
    expect(filterPickerProperties(properties, 'no-such-domain')).toEqual([])
  })
})

describe('singleConnectableProperty', () => {
  function rows(properties: Array<{ siteUrl: string, permissionLevel: string }>) {
    const state = projectPropertyPicker(loaded({ connected: true, properties }))
    return state._tag === 'Properties' ? state.properties : []
  }

  it('leads with the one verified host, even when Google lists it as Domain and URL prefix', () => {
    expect(singleConnectableProperty(rows([
      { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
    ]))).toMatchObject({ siteUrl: 'sc-domain:studio-example.de', domain: 'studio-example.de' })
  })

  it('leads with the one verified host when the other rows are unverified', () => {
    expect(singleConnectableProperty(rows([
      { siteUrl: 'sc-domain:draft-example.dev', permissionLevel: 'siteUnverifiedUser' },
      { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteFullUser' },
    ]))?.domain).toBe('studio-example.de')
  })

  it('leads with nothing for an apex and www pair, so the Recommended badge decides', () => {
    expect(singleConnectableProperty(rows([
      { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
    ]))).toBeNull()
  })

  it('leads with nothing next to a verified preview mirror, or with only a preview', () => {
    expect(singleConnectableProperty(rows([
      { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://studio-example.pages.dev/', permissionLevel: 'siteOwner' },
    ]))).toBeNull()
    expect(singleConnectableProperty(rows([
      { siteUrl: 'https://studio-example.lovable.app/', permissionLevel: 'siteOwner' },
    ]))).toBeNull()
  })

  it('leads with nothing when no row is verified', () => {
    expect(singleConnectableProperty(rows([
      { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteUnverifiedUser' },
    ]))).toBeNull()
  })
})

describe('path-scoped URL-prefix properties', () => {
  it.each([
    ['https://studio-example.de/blog/', true],
    ['http://studio-example.de/blog', true],
    ['https://studio-example.de/', false],
    ['sc-domain:studio-example.de', false],
  ] as const)('reads %s as path-scoped: %s', (siteUrl, expected) => {
    expect(isPathScopedProperty(siteUrl)).toBe(expected)
  })

  it.each([
    ['root first', ['https://studio-example.de/', 'https://studio-example.de/blog/']],
    ['path first', ['https://studio-example.de/blog/', 'https://studio-example.de/']],
  ])('keeps the root URL-prefix property over a path-scoped one for the same host (%s)', (_order, siteUrls) => {
    const state = projectPropertyPicker(loaded({ connected: true, properties: siteUrls.map(siteUrl => ({ siteUrl, permissionLevel: 'siteOwner' })) }))
    expect(state).toMatchObject({ _tag: 'Properties', properties: [{ siteUrl: 'https://studio-example.de/' }] })
  })

  it('keeps an unverified whole-host property over a verified folder property for the same host', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteUnverifiedUser' },
      ],
    }))
    expect(state).toMatchObject({ _tag: 'Properties', properties: [{ siteUrl: 'https://studio-example.de/', verified: false }] })
  })

  it('blocks connecting and leads with nothing when only folder properties exist', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [{ siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' }],
    }))
    expect(state._tag).toBe('Properties')
    expect(propertyPickerBlocksConnect(state)).toBe(true)
    expect(state._tag === 'Properties' && singleConnectableProperty(state.properties)).toBeNull()
  })

  it('leads with the lone whole-host property when a folder property sits beside it', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:agency-example.com', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state._tag === 'Properties' && state.properties.map(p => p.domain)).toEqual(['agency-example.com', 'studio-example.de'])
    expect(state._tag === 'Properties' && singleConnectableProperty(state.properties)?.domain).toBe('agency-example.com')
  })

  it('does not pair or recommend a folder property as an apex/www sibling', () => {
    const folderApex = { siteUrl: 'https://studio-example.de/blog/', domain: 'studio-example.de', verified: true, preview: false, folderOnly: true as const }
    const wwwRoot = { siteUrl: 'https://www.studio-example.de/', domain: 'www.studio-example.de', verified: true, preview: false }
    expect(apexWwwPairs([folderApex, wwwRoot])).toEqual([])
    expect(recommendedPairRow({ apex: folderApex, www: wwwRoot }, { _tag: 'Settled', redirects: new Map([['www.studio-example.de', 'studio-example.de']]) })).toBeNull()
  })

  it('keeps a subdomain folder row connectable when a verified Domain property covers its host', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://blog.example.com/docs/', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://blog.example.com/docs/', domain: 'blog.example.com', verified: true, preview: false },
        { siteUrl: 'sc-domain:example.com', domain: 'example.com', verified: true, preview: false },
      ],
    })
    expect(propertyPickerBlocksConnect(state)).toBe(false)
  })

  it('marks a subdomain folder row unverified when its covering Domain property is unverified', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteUnverifiedUser' },
        { siteUrl: 'https://blog.example.com/docs/', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://blog.example.com/docs/', domain: 'blog.example.com', verified: false, preview: false },
        { siteUrl: 'sc-domain:example.com', domain: 'example.com', verified: false, preview: false },
      ],
    })
    expect(propertyPickerBlocksConnect(state)).toBe(true)
  })

  it('keeps a subdomain connectable when a verified Domain property covers an unverified root row', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://blog.example.com/', permissionLevel: 'siteUnverifiedUser' },
        { siteUrl: 'https://blog.example.com/docs/', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://blog.example.com/', domain: 'blog.example.com', verified: true, preview: false },
        { siteUrl: 'sc-domain:example.com', domain: 'example.com', verified: true, preview: false },
      ],
    })
    expect(propertyPickerBlocksConnect(state)).toBe(false)
  })

  it('does not treat an apex URL-prefix property as covering an unverified www sibling', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteUnverifiedUser' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://studio-example.de/', domain: 'studio-example.de', verified: true, preview: false },
        { siteUrl: 'https://www.studio-example.de/', domain: 'www.studio-example.de', verified: false, preview: false },
      ],
    })
  })

  it('keeps a verified URL-prefix property over an unverified Domain property for the same host', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteUnverifiedUser' },
        { siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'https://example.com/', domain: 'example.com', verified: true, preview: false },
      ],
    })
  })

  it('keeps a verified http property over an unverified https property for the same host', () => {
    const state = projectPropertyPicker(loaded({
      connected: true,
      properties: [
        { siteUrl: 'https://example.com/', permissionLevel: 'siteUnverifiedUser' },
        { siteUrl: 'http://example.com/', permissionLevel: 'siteOwner' },
      ],
    }))
    expect(state).toEqual({
      _tag: 'Properties',
      properties: [
        { siteUrl: 'http://example.com/', domain: 'example.com', verified: true, preview: false },
      ],
    })
  })
})
