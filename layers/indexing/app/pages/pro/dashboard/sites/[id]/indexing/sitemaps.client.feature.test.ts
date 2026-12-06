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
  gscdumpSiteId: 'engine-site' as string | null,
  isRefused: false,
  isAwaitingLink: false,
  siteSyncStatus: 'synced' as string | null,
}))

vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProGscdumpSitemaps: () => ({ data: ref({ sitemaps: fixture.rows, history: [], meta: { siteUrl: 'sc-domain:example.com' } }), error: ref(fixture.sitemapError), status: ref('success'), refresh: vi.fn() }),
  useProGscdumpSitemapSubmission: () => ({ data: ref({ searchEngine: 'google', gscPropertyUrl: 'sc-domain:example.com', callerCanAct: true, state: { _tag: 'no-sitemap-found', checkedOn: '2026-10-05' } }), error: ref(fixture.submissionError), status: ref('success'), refresh: vi.fn() }),
  useProGscdumpSitemapChanges: () => ({ data: ref(null), error: ref(null), status: ref('success'), refresh: vi.fn() }),
}))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/useProGscdump', () => ({ useProGscdump: () => ({}) }))
vi.mock('#layers/pro-gsc/app/components/pro/ProDateRangePicker.vue', () => ({ default: defineComponent({ render: () => null }) }))

Object.assign(globalThis, {
  definePageMeta: () => {},
  useSite: () => ({ siteId: ref('app-site'), gscdumpSiteId: ref(fixture.gscdumpSiteId), site: ref({ teamId: 1, domain: 'old.example', syncStatus: fixture.siteSyncStatus }), isRefused: ref(fixture.isRefused), isAwaitingLink: ref(fixture.isAwaitingLink), isLifecycleSettled: ref(fixture.settled), gscData: ref({ sitemapStatus: fixture.sitemapStatus }), gscStatusError: ref(fixture.lifecycleError), refreshGscStatus: vi.fn() }),
  useRoute: () => ({ path: '/pro/dashboard/sites/app-site/indexing/sitemaps', query: {} }),
  useProFetch: () => vi.fn(),
  useCaller: () => ({ isAdmin: ref(true) }),
  useTeamPolicy: () => ({ can: () => true }),
  useSitePeriod: () => ({ period: ref('28d'), compareMode: ref('none'), stableData: ref(false) }),
  useAsyncData: () => ({ data: ref(null), error: ref(null), status: ref('success'), refresh: vi.fn() }),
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
  for (const name of ['UiFactsGrid', 'UiDataList', 'UiSkeleton', 'UCheckbox'])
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
