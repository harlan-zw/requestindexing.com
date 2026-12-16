import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { globbySync } from 'globby'
import { describe, expect, it } from 'vitest'
import { isRuntimeOnlyRoute, PRERENDERED_PAGE_PATHS, redirectRouteRules, RUNTIME_ONLY_ROUTE_PREFIXES, runtimeOnlyRouteRules, runtimeOnlySitemapExclude } from '../shared/routes'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('isRuntimeOnlyRoute', () => {
  it.each([
    '/dashboard',
    '/dashboard/team/setup',
    '/pro/dashboard/sites/1/indexing',
    // The sign-up door, moved off the prerendered `/get-started` page.
    '/pro/onboarding',
    '/login',
    '/login?redirect=%2Fpro%2Fdashboard%2Fsites%2Fs_example%2Findexing%2Furls',
    '/login?error=use_existing_provider&provider=github',
    '/account',
    '/admin/users',
    '/kit/buttons',
    '/team-invitations/abc',
    '/api/sites/preview',
    '/dashboard?tab=sites',
    '/dashboard#top',
  ])('treats %s as runtime only', (path) => {
    expect(isRuntimeOnlyRoute(path)).toBe(true)
  })

  it.each([
    '/',
    '/guides',
    '/tools/google-indexing-checker',
    '/comparisons/some-rival',
    '/accounts-payable',
    '/dashboards-explained',
  ])('treats %s as prerendered', (path) => {
    expect(isRuntimeOnlyRoute(path)).toBe(false)
  })
})

describe('runtimeOnlyRouteRules', () => {
  it('marks every runtime-only prefix as not prerendered', () => {
    const rules = runtimeOnlyRouteRules()

    expect(Object.keys(rules)).toHaveLength(RUNTIME_ONLY_ROUTE_PREFIXES.length)
    expect(rules['/dashboard/**']).toEqual({ prerender: false })
    expect(Object.values(rules).every(rule => rule.prerender === false)).toBe(true)
  })
})

describe('redirectRouteRules', () => {
  it('answers a moved path with a 301 the prerender never writes', () => {
    // A prerendered redirect ships as a meta refresh page that Cloudflare
    // serves with HTTP 200. `/get-started` reached production that way.
    expect(redirectRouteRules({ '/old': '/new' })).toEqual({
      '/old': { redirect: { to: '/new', statusCode: 301 }, prerender: false },
    })
  })

  it('keeps /get-started out of the prerender', () => {
    expect(redirectRouteRules()['/get-started']).toEqual({
      redirect: { to: '/pro/onboarding', statusCode: 301 },
      prerender: false,
    })
  })
})

describe('runtimeOnlySitemapExclude', () => {
  // `/login` renders `noindex` at runtime. The sitemap listed it anyway, so
  // Search Console saw a submitted URL that asks not to be indexed.
  it('keeps runtime-only pages and their children out of the sitemap', () => {
    const exclude = runtimeOnlySitemapExclude()

    expect(exclude).toContain('/login')
    expect(exclude).toContain('/login/**')
    expect(exclude).toContain('/team-invitations/**')
  })

  it('leaves marketing pages in the sitemap', () => {
    const exclude = runtimeOnlySitemapExclude()

    expect(exclude).not.toContain('/tools')
    expect(exclude).not.toContain('/guides')
  })
})

describe('guide routes', () => {
  // `apps/marketing/app/pages/[slug].vue` serves the `guides` collection at one
  // segment. A guide in a subfolder would get a two-segment path that no page
  // matches, so it would answer 404.
  it('keeps every guide one segment deep', () => {
    const guides = globbySync('**/*.md', { cwd: `${ROOT}apps/marketing/content/guides` })

    expect(guides.length).toBeGreaterThan(0)
    for (const guide of guides) {
      expect(guide).not.toContain('/')
      expect(PRERENDERED_PAGE_PATHS).toContain(`/${guide.replace(/\.md$/, '')}`)
    }
  })

  // `experimental.early404` answers an unknown path with 404 before Vue
  // renders. A root catch-all page matches every path, so Nuxt turns the
  // feature off with warning NUXT_B4019.
  it('has no root catch-all page in any layer', () => {
    const pageDirs = globbySync(['apps/*/app/pages', 'layers/*/app/pages'], { cwd: ROOT, onlyDirectories: true })

    expect(pageDirs.length).toBeGreaterThan(0)
    for (const dir of pageDirs)
      expect(readdirSync(`${ROOT}${dir}`).filter(name => name.startsWith('[...'))).toEqual([])
  })
})
