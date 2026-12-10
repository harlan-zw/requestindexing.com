import { beforeEach, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'

const fixture = vi.hoisted(() => ({
  settled: true,
  sitemapStatus: 'discovering',
  lifecycleError: false,
  sitemapError: null as Error | null,
  submissionError: null as Error | null,
  rows: [] as Record<string, unknown>[],
  changes: null as Record<string, unknown> | null,
  liveness: null as Record<string, unknown> | null,
  siteDomain: 'old.example' as string | null,
  gscdumpSiteId: 'engine-site' as string | null,
  isRefused: false,
  isAwaitingLink: false,
  siteSyncStatus: 'synced' as string | null,
}))

vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProGscdumpSitemaps: () => ({ data: ref({ sitemaps: fixture.rows, history: [], meta: { siteUrl: 'sc-domain:example.com' } }), error: ref(fixture.sitemapError), status: ref('success'), refresh: vi.fn() }),
  useProGscdumpSitemapSubmission: () => ({ data: ref({ searchEngine: 'google', gscPropertyUrl: 'sc-domain:example.com', callerCanAct: true, state: { _tag: 'no-sitemap-found', checkedOn: '2026-10-05' } }), error: ref(fixture.submissionError), status: ref('success'), refresh: vi.fn() }),
  useProGscdumpSitemapChanges: () => ({ data: ref(fixture.changes), error: ref(null), status: ref('success'), refresh: vi.fn() }),
}))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/useProGscdump', () => ({ useProGscdump: () => ({}) }))
vi.mock('#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue', () => ({ default: defineComponent({ render: () => null }) }))

Object.assign(globalThis, {
  definePageMeta: () => {},
  useSite: () => ({ siteId: ref('app-site'), gscdumpSiteId: ref(fixture.gscdumpSiteId), site: ref({ teamId: 1, domain: fixture.siteDomain, syncStatus: fixture.siteSyncStatus }), isRefused: ref(fixture.isRefused), isAwaitingLink: ref(fixture.isAwaitingLink), isLifecycleSettled: ref(fixture.settled), gscData: ref({ sitemapStatus: fixture.sitemapStatus }), gscStatusError: ref(fixture.lifecycleError), refreshGscStatus: vi.fn() }),
  useRoute: () => ({ path: '/pro/dashboard/sites/app-site/indexing/sitemaps', query: {} }),
  useProFetch: () => vi.fn(),
  useCaller: () => ({ isAdmin: ref(true) }),
  useTeamPolicy: () => ({ can: () => true }),
  useSitePeriod: () => ({ period: ref('28d'), compareMode: ref('none'), stableData: ref(false) }),
  useAsyncData: () => ({ data: ref(fixture.liveness), error: ref(null), status: ref('success'), refresh: vi.fn() }),
  formatDate: (date: string | null) => date ?? 'Unknown',
})

const { default: Sitemaps } = await import('./sitemaps.vue')

async function render() {
  const app = createSSRApp(Sitemaps)
  for (const name of ['ProPageZone', 'UiDisclosure', 'UiCard'])
    app.component(name, defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }))
  for (const name of ['UiAlert', 'UiEmptyState']) {
    app.component(name, defineComponent({
      props: ['title', 'description'],
      setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.default?.(), slots.action?.()]),
    }))
  }
  app.component('UiEntitySummary', defineComponent({
    props: ['heading', 'emphasis'],
    setup: (props, { slots }) => () => h('div', { 'data-emphasis': String(props.emphasis ?? true) }, [slots.heading?.() ?? props.heading, slots.facts?.()]),
  }))
  app.component('UiButton', defineComponent({ setup: (_, { slots }) => () => h('button', slots.default?.()) }))
  app.component('UiNavList', defineComponent({
    props: ['links'],
    setup: props => () => h('ul', (props.links as Array<{ label: string }> | undefined)?.map(link => h('li', link.label))),
  }))
  app.component('UiFactsGrid', defineComponent({
    props: ['facts'],
    setup: props => () => h('dl', (props.facts as Array<{ label: string, value?: string, status?: string }> | undefined)?.map(fact =>
      h('div', { 'data-fact': fact.label, 'data-status': fact.status ?? '' }, `${fact.label}: ${fact.value ?? ''}`),
    )),
  }))
  app.component('UiDataList', defineComponent({
    props: ['items'],
    setup: (props, { slots }) => () => h('div', { 'data-testid': 'recent-changes' }, (props.items as unknown[] | undefined)?.map(item => slots.default?.({ item }))),
  }))
  for (const name of ['UiSkeleton', 'UCheckbox'])
    app.component(name, defineComponent({ render: () => null }))
  return renderToString(app)
}

beforeEach(() => {
  fixture.settled = true
  fixture.sitemapStatus = 'discovering'
  fixture.lifecycleError = false
  fixture.sitemapError = null
  fixture.submissionError = null
  fixture.rows = []
  fixture.changes = null
  fixture.liveness = null
  fixture.siteDomain = 'old.example'
  fixture.gscdumpSiteId = 'engine-site'
  fixture.isRefused = false
  fixture.isAwaitingLink = false
  fixture.siteSyncStatus = 'synced'
})

it.each(['unknown', 'discovering', 'syncing'])('waits while authoritative sitemap collection is %s', async (status) => {
  fixture.sitemapStatus = status
  const html = await render()
  expect(html).toContain('Checking sitemap submission')
  expect(html).not.toContain('No sitemap found')
})

it('waits for the initial lifecycle read before interpreting an empty sitemap snapshot', async () => {
  fixture.settled = false
  fixture.sitemapStatus = 'ready'
  expect(await render()).toContain('Checking sitemap submission')
})

it('preserves settled missing sitemap guidance', async () => {
  fixture.sitemapStatus = 'none_found'
  expect(await render()).toContain('No sitemap found')
})

it('surfaces a failed lifecycle read instead of suggesting sitemap installation', async () => {
  fixture.lifecycleError = true
  const html = await render()
  expect(html).toContain('Sitemaps could not be loaded')
  expect(html).not.toContain('No sitemap found')
})

it('surfaces authoritative sitemap failure instead of waiting forever', async () => {
  fixture.sitemapStatus = 'failed'
  expect(await render()).toContain('Sitemaps could not be loaded')
})

it('surfaces a failed sitemap refresh with no observed rows during discovery', async () => {
  fixture.sitemapError = new Error('read failed')
  expect(await render()).toContain('Sitemaps could not be loaded')
})

it('preserves observed sitemap rows and their refresh warning during discovery', async () => {
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 1, errors: 0, warnings: 0 }]
  fixture.sitemapError = new Error('refresh failed')
  const html = await render()
  expect(html).toContain('https://example.com/sitemap.xml')
  expect(html).toContain('Latest sitemap refresh failed')
  expect(html).not.toContain('Checking sitemap submission')
})

it('preserves observed rows and surfaces lifecycle refresh failure', async () => {
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 1, errors: 0, warnings: 0 }]
  fixture.lifecycleError = true
  const html = await render()
  expect(html).toContain('https://example.com/sitemap.xml')
  expect(html).toContain('Latest sitemap refresh failed')
})

it('disambiguates colliding /sitemap.xml rail labels across subdomains and query strings', async () => {
  fixture.rows = [
    { path: 'https://alpha.example/sitemap.xml', urlCount: 10, errors: 0, warnings: 0 },
    { path: 'https://a.alpha.example/sitemap.xml', urlCount: 5, errors: 0, warnings: 0 },
    { path: 'https://blog.alpha.example/sitemap.xml', urlCount: 8, errors: 0, warnings: 0 },
    { path: 'https://alpha.example/sitemap.xml?purge1', urlCount: 10, errors: 0, warnings: 0 },
  ]
  const html = await render()
  expect(html).toContain('<li>a.alpha.example/sitemap.xml</li>')
  expect(html).toContain('<li>alpha.example/sitemap.xml</li>')
  expect(html).toContain('<li>alpha.example/sitemap.xml?purge1</li>')
  expect(html).toContain('<li>blog.alpha.example/sitemap.xml</li>')
})

it('drops primary emphasis styling on errored sitemaps', async () => {
  fixture.rows = [{ path: 'https://alpha.example/sitemap.xml', urlCount: 0, errors: 2, warnings: 0 }]
  const html = await render()
  expect(html).toContain('data-emphasis="false"')
})

it('shows Site not linked with Manage Sites for a refused Site instead of Connect Search Console', async () => {
  fixture.gscdumpSiteId = null
  fixture.isRefused = true
  fixture.siteSyncStatus = 'refused'
  const html = await render()
  expect(html).toContain('Site not linked')
  expect(html).toContain('Manage Sites')
  expect(html).not.toContain('Connect Search Console')
})

it('shows Site not linked yet with Manage Sites for an awaiting-link Site on a connected account', async () => {
  fixture.gscdumpSiteId = null
  fixture.isAwaitingLink = true
  fixture.siteSyncStatus = null
  const html = await render()
  expect(html).toContain('Site not linked yet')
  expect(html).toContain('Manage Sites')
  expect(html).not.toContain('Connect Search Console')
})

it('formats raw sitemap fetch errors and flags cross-host sitemaps', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.rows = [{ path: 'https://new.example/sitemap.xml', urlCount: 0, errors: 0, warnings: 0, lastError: 'http: HTTP 526: <none>' }]
  const errorHtml = await render()
  expect(errorHtml).toContain('Invalid or expired SSL certificate (HTTP 526)')
  expect(errorHtml).not.toContain('<none>')

  fixture.rows = [{ path: 'https://new.example/sitemap.xml', urlCount: 0, errors: 0, warnings: 0, lastError: null }]
  const crossHostHtml = await render()
  expect(crossHostHtml).toContain('These sitemaps belong to new.example instead of old.example.')
})

it('decodes percent-encoded UTF-8 paths in recent URL changes while keeping raw hrefs intact', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'example.com'
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 2, errors: 0, warnings: 0 }]
  fixture.changes = {
    added: [
      { url: 'https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95', sitemap: 'https://example.com/sitemap.xml', firstSeenAt: 1_730_000_000 },
      { url: 'https://example.com/%e1%80%80%e1%80%99%e1%80%ba%e1%80%b8', sitemap: 'https://example.com/sitemap.xml', firstSeenAt: 1_729_000_000 },
    ],
    removed: [
      { url: 'https://example.com/broken/%ZZ', sitemap: 'https://example.com/sitemap.xml', removedAt: 1_728_000_000 },
    ],
    updated: [],
    completeness: { _tag: 'complete', scannedUrls: 3 },
    generation: null,
  }
  const html = await render()
  expect(html).toContain('/애플/안녕')
  expect(html).toContain('/ကမ်း')
  expect(html).toContain('/broken/%ZZ')
  expect(html).toContain('href="https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95"')
})

it('does not show green Reachable HTTP 200 or Issue evidence when a sitemap only has lastError and zero reported issues', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'example.com'
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 0, errors: 0, warnings: 0, lastError: 'http: HTTP 404: <none>' }]
  fixture.liveness = { status: 'reachable', statusCode: 200, durationMs: 120, checkedAt: '2026-12-01T00:00:00.000Z', url: 'https://example.com/sitemap.xml' }

  const html = await render()
  expect(html).not.toContain('Reachable · HTTP 200')
  expect(html).not.toContain('data-fact="Reachability" data-status="success"')
  expect(html).not.toContain('Google reports this count.')
  expect(html).toContain('Last fetch error: HTTP 404')
})

it('shows Issue evidence only when Search Console reports errors or warnings', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'example.com'
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 10, errors: 1, warnings: 0, lastError: null }]
  const html = await render()
  expect(html).toContain('Google reports this count.')
})

it('prefers live in-host sitemaps over off-host errored sitemaps as default selection', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'www.example.com'
  fixture.rows = [
    { path: 'https://example.com/sitemap.xml', urlCount: 0, isIndex: false, errors: 0, warnings: 0, lastError: 'http: HTTP 404: <none>', lastDownloaded: '2024-06-01T00:00:00.000Z' },
    { path: 'https://www.example.com/sitemap-index.xml', urlCount: 250, isIndex: true, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-01T00:00:00.000Z' },
    { path: 'https://www.example.com/sitemap-0.xml', urlCount: 250, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-01T00:00:00.000Z' },
  ]
  const html = await render()
  expect(html).toMatch(/<h2[^>]*>https:\/\/www\.example\.com\/sitemap-index\.xml<\/h2>/)
})

it('selects a live populated sitemap over a stale empty sitemap with warnings', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'www.studio-example.de'
  fixture.rows = [
    { path: 'https://www.studio-example.de/sitemap.xml', urlCount: 0, isIndex: true, errors: 0, warnings: 1, lastError: null, lastDownloaded: '2021-01-13T00:00:00.000Z' },
    { path: 'https://www.studio-example.de/sitemap-posts.xml', urlCount: 120, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' },
  ]
  const html = await render()
  expect(html).toMatch(/<h2[^>]*>https:\/\/www\.studio-example\.de\/sitemap-posts\.xml<\/h2>/)
})

it('marks off-host sitemap reachability as not checked instead of showing the in-host HTTP 200 probe', async () => {
  fixture.sitemapStatus = 'ready'
  fixture.siteDomain = 'www.example.com'
  fixture.rows = [{ path: 'https://example.com/sitemap.xml', urlCount: 0, errors: 0, warnings: 0, lastError: 'http: HTTP 404: <none>' }]
  fixture.liveness = { status: 'reachable', statusCode: 200, durationMs: 90, checkedAt: '2026-12-01T00:00:00.000Z', url: 'https://www.example.com/sitemap.xml' }

  const html = await render()
  expect(html).toContain('Reachability: Not checked (different host)')
  expect(html).not.toContain('Reachable · HTTP 200')
  expect(html).not.toContain('Google reports this count.')
  expect(html).toContain('Last fetch error: HTTP 404')
})
