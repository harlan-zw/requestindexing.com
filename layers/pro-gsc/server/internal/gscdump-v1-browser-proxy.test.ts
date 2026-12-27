import type { Caller } from '#layers/pro-saas/shared/caller'
import { describe, expect, it } from 'vitest'
import {
  extractSiteIndexingEvidenceObservation,
  isSiteIndexingEvidenceOperation,
  resolveGscdumpV1ProxyOperation,
  selectGscdumpV1ProxyBody,
  selectGscdumpV1ProxyTarget,
  selectGscdumpV1SiteAccess,
} from './gscdump-v1-browser-proxy'

function makeCaller(overrides: Partial<Caller> = {}): Caller {
  return {
    user: { id: 1, email: null, name: null, avatarUrl: null, providers: [], createdAt: null },
    memberships: [],
    currentTeamId: null,
    isAdmin: false,
    ...overrides,
  }
}

describe('resolveGscdumpV1ProxyOperation', () => {
  it.each([
    ['GET', 'watched', 'partner.sites.indexing.watched.list', false],
    ['POST', 'watched', 'partner.sites.indexing.watched.add', true],
    ['POST', 'watched/remove', 'partner.sites.indexing.watched.remove', true],
  ])('authorizes Watched URLs %s %s against the Site', (method, path, id, requiresWrite) => {
    const resolved = resolveGscdumpV1ProxyOperation(method, 'partner', `sites/s_site-1/indexing/${path}`)
    expect(resolved?.operation.id).toBe(id)
    expect(resolved && selectGscdumpV1ProxyTarget(resolved, 'u_me')).toMatchObject({ _tag: 'site', siteId: 's_site-1', requiresWrite })
  })

  it('resolves an allowlisted operation by method, surface, and path', () => {
    const resolved = resolveGscdumpV1ProxyOperation('GET', 'partner', 'sites/s_site-1/indexing')
    expect(resolved?.operation.id).toBe('partner.sites.indexing.get')
    expect(resolved?.params).toEqual({ siteId: 's_site-1' })
  })

  it('resolves the grouped analytics rows read every sparkline uses', () => {
    const resolved = resolveGscdumpV1ProxyOperation('POST', 'analytics', 'sites/s_site-1/rows')
    expect(resolved?.operation.id).toBe('analytics.rows.query')
  })

  // Every Bing surface is behind `NUXT_PUBLIC_FEATURES_BING`. With the flag
  // off the pages do not exist, so the relay must not carry their calls either.
  it.each([
    ['GET', 'sites/s_site-1/bing/data'],
    ['GET', 'sites/s_site-1/bing/data/totals'],
    ['GET', 'sites/s_site-1/indexing/bing/connection'],
    ['POST', 'sites/s_site-1/indexing/bing/connection/verify'],
    ['GET', 'sites/s_site-1/indexing/bing/evidence'],
    ['POST', 'sites/s_site-1/indexing/bing/link'],
    ['POST', 'sites/s_site-1/indexing/bing/authorization'],
    ['POST', 'sites/s_site-1/indexing/bing/sitemaps'],
    ['GET', 'users/u_1/indexing/bing/sites'],
  ])('rejects Bing %s %s while the flag is off', (method, path) => {
    expect(resolveGscdumpV1ProxyOperation(method, 'partner', path)).toBeNull()
    expect(resolveGscdumpV1ProxyOperation(method, 'partner', path, { bing: false })).toBeNull()
  })

  it.each([
    ['GET', 'sites/s_site-1/bing/data', 'partner.sites.bing.data.get'],
    ['GET', 'sites/s_site-1/bing/data/totals', 'partner.sites.bing.data.totals.get'],
    ['GET', 'sites/s_site-1/indexing/bing/connection', 'partner.sites.indexing.bing.connection.get'],
    ['POST', 'sites/s_site-1/indexing/bing/connection/verify', 'partner.sites.indexing.bing.connection.verify'],
    ['GET', 'sites/s_site-1/indexing/bing/evidence', 'partner.sites.indexing.bing.evidence.list'],
    ['POST', 'sites/s_site-1/indexing/bing/link', 'partner.sites.indexing.bing.link.create'],
    ['POST', 'sites/s_site-1/indexing/bing/authorization', 'partner.sites.indexing.bing.authorization.create'],
    ['POST', 'sites/s_site-1/indexing/bing/sitemaps', 'partner.sites.indexing.bing.sitemaps.submit'],
    ['GET', 'users/u_1/indexing/bing/sites', 'partner.users.indexing.bing.sites.list'],
  ])('resolves Bing %s %s while the flag is on', (method, path, id) => {
    expect(resolveGscdumpV1ProxyOperation(method, 'partner', path, { bing: true })?.operation.id).toBe(id)
  })

  it.each([
    ['GET', 'partner.sites.sitemaps.submission.get'],
    ['POST', 'partner.sites.sitemaps.submission.create'],
  ])('routes Sitemap submission %s through Site ownership without the Bing flag', (method, id) => {
    const resolved = resolveGscdumpV1ProxyOperation(method, 'partner', 'sites/s_site-1/sitemaps/submission')
    expect(resolved?.operation.id).toBe(id)
    expect(resolved && selectGscdumpV1ProxyTarget(resolved, 'u_me')).toMatchObject({ _tag: 'site', siteId: 's_site-1', requiresWrite: method === 'POST' })
  })

  it.each([
    ['GET', 'connection', 'partner.sites.indexing.indexnow.connection.get'],
    ['POST', 'connection', 'partner.sites.indexing.indexnow.connection.configure'],
    ['POST', 'connection/verify', 'partner.sites.indexing.indexnow.connection.verify'],
    ['POST', 'connection/switch-host', 'partner.sites.indexing.indexnow.connection.switch_host'],
    ['POST', 'submissions', 'partner.sites.indexing.indexnow.submissions.create'],
    ['GET', 'submissions', 'partner.sites.indexing.indexnow.submissions.list'],
    ['PATCH', 'automatic-sending', 'partner.sites.indexing.indexnow.automatic_sending.update'],
  ])('routes IndexNow %s %s through site ownership checks', (method, path, id) => {
    const operation = resolveGscdumpV1ProxyOperation(method, 'partner', `sites/s_site-1/indexing/indexnow/${path}`)
    expect(operation?.operation.id).toBe(id)
    expect(operation && selectGscdumpV1ProxyTarget(operation, 'u_me')).toMatchObject({ _tag: 'site', siteId: 's_site-1', requiresWrite: method !== 'GET' })
  })

  it('reads Google Submission receipts through site ownership checks', () => {
    const operation = resolveGscdumpV1ProxyOperation('GET', 'partner', 'sites/s_site-1/indexing/google/submissions')
    expect(operation?.operation.id).toBe('partner.sites.indexing.google.submissions.list')
    expect(operation && selectGscdumpV1ProxyTarget(operation, 'u_me')).toMatchObject({ _tag: 'site', siteId: 's_site-1' })
  })

  it('reads generative AI performance through the same Site ownership check', () => {
    const operation = resolveGscdumpV1ProxyOperation('GET', 'partner', 'sites/s_site-1/generative-ai')
    expect(operation && selectGscdumpV1ProxyTarget(operation, 'u_me')).toEqual({
      _tag: 'site',
      siteId: 's_site-1',
      requiresWrite: false,
      path: 'sites/s_site-1/generative-ai',
    })
  })

  // Creating a Google Submission and handing over a grant take the partner
  // key, so the browser never reaches them with its own user key.
  it.each([
    ['POST', 'sites/s_site-1/indexing/google/submissions'],
    ['GET', 'users/u_me/indexing/google/grant'],
    ['PATCH', 'users/u_me/indexing/google/grant'],
    ['DELETE', 'users/u_me/indexing/google/grant'],
  ])('rejects %s %s', (method, path) => {
    expect(resolveGscdumpV1ProxyOperation(method, 'partner', path)).toBeNull()
  })

  it('rejects a path with no matching operation', () => {
    expect(resolveGscdumpV1ProxyOperation('GET', 'partner', 'users/u_1')).toBeNull()
  })

  it('rejects a real registry operation that is not on the browser allowlist', () => {
    // `partner.sites.delete` (DELETE /sites/{siteId}) exists in the frozen
    // v1 registry but was never added to the browser allowlist.
    expect(resolveGscdumpV1ProxyOperation('DELETE', 'partner', 'sites/s_site-1')).toBeNull()
  })

  it('rejects a method mismatch on an otherwise-valid path', () => {
    expect(resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing')).toBeNull()
  })

  it('rejects path traversal in a path parameter', () => {
    expect(resolveGscdumpV1ProxyOperation('GET', 'partner', 'sites/../secrets/indexing')).toBeNull()
  })
})

describe('selectGscdumpV1ProxyTarget', () => {
  const flags = { bing: true }

  it('checks a Site read against the Site, with no write needed', () => {
    const operation = resolveGscdumpV1ProxyOperation('GET', 'partner', 'sites/s_site-1/indexing/bing/evidence', flags)!
    expect(selectGscdumpV1ProxyTarget(operation, 'u_me')).toEqual({
      _tag: 'site',
      siteId: 's_site-1',
      requiresWrite: false,
      path: 'sites/s_site-1/indexing/bing/evidence',
    })
  })

  // Linking, authorizing, verifying, and submitting change Bing state for the
  // Site, so a Team viewer must be refused before gscdump is asked.
  it.each([
    'sites/s_site-1/indexing/bing/link',
    'sites/s_site-1/indexing/bing/authorization',
    'sites/s_site-1/indexing/bing/sitemaps',
    'sites/s_site-1/indexing/bing/connection/verify',
  ])('needs write access on the Site for POST %s', (path) => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', path, flags)!
    expect(selectGscdumpV1ProxyTarget(operation, 'u_me')).toEqual({ _tag: 'site', siteId: 's_site-1', requiresWrite: true, path })
  })

  it('refuses a Team viewer who tries to link Bing for a Team Site', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/link', flags)!
    const target = selectGscdumpV1ProxyTarget(operation, 'u_me')
    const viewer = makeCaller({
      memberships: [{ teamId: 7, teamName: 'Team', role: 'viewer', isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    })
    expect(target._tag === 'site' && selectGscdumpV1SiteAccess(viewer, { teamIds: [7] }, target.requiresWrite))
      .toEqual({ _tag: 'forbidden' })
  })

  // The browser never learns its gscdump user id. Whatever id it sends, the
  // upstream path names the caller's own stored id.
  it('sends the Bing fleet read upstream as the caller\'s own gscdump user', () => {
    const operation = resolveGscdumpV1ProxyOperation('GET', 'partner', 'users/u_someone-else/indexing/bing/sites', flags)!
    expect(selectGscdumpV1ProxyTarget(operation, 'u_me')).toEqual({ _tag: 'self', path: 'users/u_me/indexing/bing/sites' })
  })

  it('refuses a user operation when the caller has no gscdump user', () => {
    const operation = resolveGscdumpV1ProxyOperation('GET', 'partner', 'users/u_someone-else/indexing/bing/sites', flags)!
    expect(selectGscdumpV1ProxyTarget(operation, null)).toEqual({ _tag: 'self-missing' })
  })

  it('forwards an operation with no Site or user as it came', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'realtime', 'tickets')!
    expect(selectGscdumpV1ProxyTarget(operation, 'u_me')).toEqual({ _tag: 'caller', path: 'tickets' })
  })
})

describe('selectGscdumpV1ProxyBody', () => {
  const flags = { bing: true }
  const context = { origin: 'https://requestindexing.com' }
  const bingConsent = { attempt: 'AAAAAAAAAAAAAAAAAAAAAA', browserChallenge: 'B'.repeat(43) }

  // Where Microsoft returns the browser is host policy. The browser cannot
  // choose it, so an open redirect through gscdump's allowlist is impossible.
  // The server also commits this browser to the consent (gscdump ADR-0049):
  // the return URL names the attempt, and the challenge comes from the
  // verifier the server stores for this browser session.
  it.each([undefined, null, {}])('sends the Integrations return URL and the browser challenge for a Bing authorization body of %j', (raw) => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/authorization', flags)!
    expect(selectGscdumpV1ProxyBody(operation, raw, { ...context, bingConsent })).toEqual({
      _tag: 'Ok',
      body: {
        returnUrl: 'https://requestindexing.com/pro/dashboard/integrations?bingAttempt=AAAAAAAAAAAAAAAAAAAAAA',
        browserChallenge: bingConsent.browserChallenge,
      },
    })
  })

  it('refuses a Bing authorization the server did not bind to this browser', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/authorization', flags)!
    expect(selectGscdumpV1ProxyBody(operation, {}, context)).toEqual({ _tag: 'Err' })
  })

  it.each([
    { returnUrl: 'https://nuxtseo.com/pro' },
    { browserChallenge: 'C'.repeat(43) },
  ])('refuses a Bing authorization body that names its own %j', (raw) => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/authorization', flags)!
    expect(selectGscdumpV1ProxyBody(operation, raw, { ...context, bingConsent })).toEqual({ _tag: 'Err' })
  })

  it('keeps the confirm off the browser proxy, because the verifier stays on the server', () => {
    expect(resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/authorization/confirm', flags)).toBeNull()
  })

  it('sends the request origin for a realtime ticket and refuses a chosen one', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'realtime', 'tickets')!
    expect(selectGscdumpV1ProxyBody(operation, {}, context)).toEqual({ _tag: 'Ok', body: { origin: 'https://requestindexing.com' } })
    expect(selectGscdumpV1ProxyBody(operation, { origin: 'https://attacker.example' }, context)).toEqual({ _tag: 'Err' })
  })

  it('trims outer whitespace and rejects interior whitespace on live inspectSiteUrls requests', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/inspect')!
    expect(selectGscdumpV1ProxyBody(operation, { urls: ['  https://clinic-example.org/discussion-topic  '] }, context))
      .toEqual({ _tag: 'Ok', body: { urls: ['https://clinic-example.org/discussion-topic'] } })
    expect(selectGscdumpV1ProxyBody(operation, { urls: ['https://clinic-example.org/discussion topic'] }, context))
      .toEqual({ _tag: 'Err' })
    expect(selectGscdumpV1ProxyBody(operation, { urls: ['https://clinic-example.org/discussion\ttopic'] }, context))
      .toEqual({ _tag: 'Err' })
  })

  it('passes any other body through for the schema to parse', () => {
    const operation = resolveGscdumpV1ProxyOperation('POST', 'partner', 'sites/s_site-1/indexing/bing/sitemaps', flags)!
    expect(selectGscdumpV1ProxyBody(operation, { url: 'https://example.com/sitemap.xml' }, context))
      .toEqual({ _tag: 'Ok', body: { url: 'https://example.com/sitemap.xml' } })
  })
})

describe('selectGscdumpV1SiteAccess', () => {
  it('treats a missing site as not found', () => {
    expect(selectGscdumpV1SiteAccess(makeCaller(), null, false)).toEqual({ _tag: 'site_not_found' })
  })

  it('allows the owning team\'s owner to read', () => {
    const caller = makeCaller({
      memberships: [{ teamId: 42, teamName: 'Personal', role: 'owner', isOwner: true, isPersonal: true, firstVisitDismissedAt: null }],
    })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [42] }, false)).toEqual({ _tag: 'allowed' })
  })

  it('hides existence from a caller with no team access', () => {
    const caller = makeCaller({ memberships: [] })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [7] }, false)).toEqual({ _tag: 'site_not_found' })
  })

  it('allows a team viewer to read', () => {
    const caller = makeCaller({
      memberships: [{ teamId: 7, teamName: 'Team', role: 'viewer', isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [7] }, false)).toEqual({ _tag: 'allowed' })
  })

  it('forbids a team viewer from writing', () => {
    const caller = makeCaller({
      memberships: [{ teamId: 7, teamName: 'Team', role: 'viewer', isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [7] }, true)).toEqual({ _tag: 'forbidden' })
  })

  it('allows a team editor to write', () => {
    const caller = makeCaller({
      memberships: [{ teamId: 7, teamName: 'Team', role: 'editor', isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [7] }, true)).toEqual({ _tag: 'allowed' })
  })

  it('does not grant access via an unrelated team the caller belongs to', () => {
    const caller = makeCaller({
      memberships: [{ teamId: 5, teamName: 'Other team', role: 'admin', isOwner: false, isPersonal: false, firstVisitDismissedAt: null }],
    })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [7] }, false)).toEqual({ _tag: 'site_not_found' })
  })

  it('lets an admin caller bypass membership entirely', () => {
    const caller = makeCaller({ isAdmin: true })
    expect(selectGscdumpV1SiteAccess(caller, { teamIds: [] }, true)).toEqual({ _tag: 'allowed' })
  })
})

describe('site indexing evidence observation', () => {
  it('recognizes only the Site indexing evidence read operations', () => {
    expect(isSiteIndexingEvidenceOperation('partner.sites.indexing.get')).toBe(true)
    expect(isSiteIndexingEvidenceOperation('partner.sites.indexing.diagnostics.get')).toBe(true)
    expect(isSiteIndexingEvidenceOperation('partner.sites.indexing.urls.list')).toBe(true)
    expect(isSiteIndexingEvidenceOperation('partner.sites.sitemaps.get')).toBe(false)
  })

  it('extracts positive inspection counts and ignores empty snapshots', () => {
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.diagnostics.get', { summary: { totalUrls: 42 } }))
      .toEqual({ count: 42, source: 'diagnostics' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.diagnostics.get', { data: { summary: { totalUrls: 15 } }, meta: { requestId: 'req_1' } }))
      .toEqual({ count: 15, source: 'diagnostics' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.diagnostics.get', { summary: { totalUrls: 0 } }))
      .toBeNull()

    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.urls.list', { urls: [{ url: 'https://example.com/' }] }))
      .toEqual({ count: 1, source: 'urls' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.urls.list', { data: { urls: [{ url: 'https://example.com/' }] } }))
      .toEqual({ count: 1, source: 'urls' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.urls.list', { urls: [] }))
      .toBeNull()

    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.get', { meta: { inspectedCount: 12 } }))
      .toEqual({ count: 12, source: 'overview' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.get', { data: { meta: { inspectedCount: 12 } }, meta: { requestId: 'req_1' } }))
      .toEqual({ count: 12, source: 'overview' })
    expect(extractSiteIndexingEvidenceObservation('partner.sites.indexing.get', { meta: { inspectedCount: 0 } }))
      .toBeNull()

    expect(extractSiteIndexingEvidenceObservation('partner.sites.sitemaps.get', { sitemaps: [{}] }))
      .toBeNull()
  })
})
