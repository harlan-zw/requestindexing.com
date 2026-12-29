import { beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, toValue } from 'vue'
import { holdMessage } from '#layers/pro-gsc/shared/entitlement-copy'

const refresh = vi.hoisted(() => ({
  site: vi.fn(),
  status: vi.fn(),
  diagnostics: vi.fn(),
  sitemaps: vi.fn(),
  urls: vi.fn(),
  progress: vi.fn(),
  proFetch: vi.fn(),
}))

const fixture = vi.hoisted(() => ({
  site: { teamId: 1, syncStatus: 'synced' as string | null } as Record<string, unknown> | null,
  siteStatus: 'success',
  diagnostics: null as Record<string, unknown> | null,
  sitemaps: null as Record<string, unknown> | null,
  urlsResponse: { urls: [] as Record<string, unknown>[], pagination: { total: 0, hasMore: false } },
  error: null as Error | null,
  sitemapsError: null as Error | null,
  processing: 1,
  completed: 0,
  lifecyclePhase: 'discovering',
  sitemapPhase: 'discovering',
  settled: true,
  indexingStatus: 'pending',
  lifecycleError: false,
  gscdumpSiteId: 'engine-site' as string | null,
  isNotConnected: false,
  isRefused: false,
  isAwaitingLink: false,
  isPermissionLost: false,
  accessLoss: null as 'permission_lost' | 'property_unverified' | null,
  siteSyncStatus: 'synced' as string | null,
  gscSyncStatus: 'syncing' as string | null,
  daysSynced: 0,
  hold: null as string | null,
  readSiteIds: [] as unknown[],
}))

/** Record the engine Site id each read gets, then answer with its fixture. */
function read<T>(siteId: unknown, result: T): T {
  fixture.readSiteIds.push(toValue(siteId))
  return result
}

vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProGscdump: () => ({ listSiteIndexingTransitions: vi.fn() }),
  useProGscdumpIndexing: (siteId: unknown) => read(siteId, { data: ref({ meta: { indexingStatus: fixture.indexingStatus, inspectedCount: 0, sitemapTotal: 0 }, trend: [] }), status: ref('success'), error: ref(null), refresh: refresh.progress }),
  useProGscdumpIndexingDiagnostics: (siteId: unknown) => read(siteId, { data: ref(fixture.diagnostics), status: ref('success'), error: ref(fixture.error), refresh: refresh.diagnostics }),
  useProGscdumpSitemaps: (siteId: unknown) => read(siteId, { data: ref(fixture.sitemaps), status: ref(fixture.sitemapsError ? 'error' : 'success'), error: ref(fixture.sitemapsError), refresh: refresh.sitemaps }),
  useProGscdumpIndexingUrls: (siteId: unknown) => read(siteId, { data: ref(fixture.urlsResponse), status: ref('success'), error: ref(null), refresh: refresh.urls }),
}))

// The shared sections read this app's `proIndexing.copy` from app.config.
vi.mock('nuxt/app', async () => {
  const { PRO_INDEXING_COPY_OVERRIDES } = await import('../../../../../../pro-indexing')
  return { tryUseNuxtApp: () => ({}), useAppConfig: () => ({ proIndexing: { copy: PRO_INDEXING_COPY_OVERRIDES } }) }
})

// The page draws the shared `@nuxtseo/pro-indexing` panel. The real one is
// loaded below and handed out lazily, because it imports this mock itself.
const layer = vi.hoisted(() => ({ panel: null as unknown }))

vi.mock('#components', () => ({
  get IndexingDiagnosisPanel() {
    return layer.panel
  },
  IndexingCoverageTrend: defineComponent({ render: () => null }),
  IndexingCohortList: defineComponent({ render: () => null }),
  NuxtLink: defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) }),
  UiAlert: defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.action?.()]) }),
  UiCard: defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }),
  UiButton: defineComponent({ props: ['to', 'label'], setup: (props, { slots }) => () => h('a', { href: props.to }, props.label ?? slots.default?.()) }),
  UiHealthDot: defineComponent({ props: ['health'], setup: () => () => null }),
  UiIcon: defineComponent({ props: ['name'], setup: () => () => null }),
  UiSyncDot: defineComponent({ props: ['status'], setup: () => () => null }),
  UiStatusBadge: defineComponent({ props: ['label'], setup: props => () => h('span', props.label) }),
  UiSkeleton: defineComponent({ setup: () => () => h('span', 'Loading evidence') }),
  UiEmptyState: defineComponent({ setup: () => () => null }),
  ConnectSearchConsoleButton: defineComponent({ setup: () => () => h('button', 'Connect Search Console') }),
}))

// The alert reads its own status. The page only decides when it shows.
vi.mock('#layers/pro-gsc/app/components/pro/ProGscSyncAlert.vue', () => ({
  default: defineComponent({ props: ['siteId'], setup: props => () => h('div', { 'data-testid': 'sync-alert' }, `Sync alert for ${props.siteId}`) }),
}))

vi.mock('../../../../../../components/ProFirstSiteReport.vue', () => ({
  default: defineComponent({ render: () => h('div', { 'data-testid': 'first-site-report' }) }),
}))

// The offers read their own completion. The page only places them and passes
// both Site ids, which are not interchangeable.
vi.mock('#layers/pro-gsc/app/components/overview/ProSiteSetupOffers.vue', () => ({
  default: defineComponent({ props: ['siteId', 'gscdumpSiteId'], setup: props => () => h('section', `Setup offers for ${props.siteId} and ${props.gscdumpSiteId}`) }),
}))

Object.assign(globalThis, {
  definePageMeta: () => {},
  useRoute: () => ({ fullPath: '/pro/dashboard/sites/app-site/indexing' }),
  useSite: () => ({
    siteId: ref('app-site'),
    site: ref(fixture.site ? { ...fixture.site, syncStatus: fixture.siteSyncStatus } : null),
    siteStatus: ref(fixture.siteStatus),
    refreshSite: refresh.site,
    siteName: ref('alpha.example'),
    gscdumpSiteId: ref(fixture.gscdumpSiteId),
    isNotConnected: ref(fixture.isNotConnected),
    isRefused: ref(fixture.isRefused),
    isAwaitingLink: ref(fixture.isAwaitingLink),
    isPermissionLost: ref(fixture.isPermissionLost),
    isLifecycleSettled: ref(fixture.settled),
    hold: ref(fixture.hold),
    gscStatusError: ref(fixture.lifecycleError),
    refreshGscStatus: refresh.status,
    gscData: ref({ syncStatus: fixture.gscSyncStatus, daysSynced: fixture.daysSynced, sitemapStatus: fixture.sitemapPhase, indexingStatus: fixture.lifecyclePhase, permissionLost: fixture.isPermissionLost, accessLoss: fixture.accessLoss, gscPropertyUrl: 'sc-domain:alpha.example', indexing: { processing: fixture.processing, completed: fixture.completed } }),
  }),
  useTeamPolicy: () => ({ can: () => true }),
  useProFetch: () => refresh.proFetch,
  useAsyncData: () => ({ data: ref(null), error: ref(null), status: ref('success') }),
})

layer.panel = (await import('@nuxtseo/pro-indexing/app/components/IndexingDiagnosisPanel.vue')).default
const { default: Indexing } = await import('./index.vue')

async function render(interact?: (container: HTMLElement) => Promise<void>) {
  const app = createApp(Indexing)
  for (const name of ['ProPageZone', 'ProSecondaryGrid', 'UiCard'])
    app.component(name, defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }))
  app.component('UiAlert', defineComponent({
    props: ['title', 'description'],
    setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.action?.()]),
  }))
  app.component('UiButton', defineComponent({ props: ['to', 'loading', 'disabled'], setup: (props, { slots }) => () => h('button', { 'data-to': props.to, 'data-loading': props.loading ? 'true' : undefined, 'disabled': props.disabled }, slots.default?.()) }))
  app.component('ProFunnel', defineComponent({
    props: ['steps'],
    setup: props => () => h('div', { 'data-testid': 'indexing-funnel' }, (props.steps as Array<{ label: string, displayValue?: string }> | undefined)?.map(step => h('span', `${step.label}:${step.displayValue}`))),
  }))
  for (const name of ['UiSkeleton', 'UiStat', 'UiFactsGrid', 'UiProgressPercent'])
    app.component(name, defineComponent({ render: () => null }))
  const container = document.createElement('div')
  app.mount(container)
  try {
    await interact?.(container)
    return container.innerHTML
  }
  finally {
    app.unmount()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  fixture.site = { teamId: 1, syncStatus: 'synced' }
  fixture.siteStatus = 'success'
  fixture.diagnostics = { summary: { totalUrls: 0, indexed: 0, indexedPercent: 0 }, issues: [], meta: { indexingStatus: 'pending' } }
  fixture.sitemaps = { sitemaps: [], history: [] }
  fixture.urlsResponse = { urls: [], pagination: { total: 0, hasMore: false } }
  fixture.error = null
  fixture.sitemapsError = null
  fixture.processing = 1
  fixture.completed = 0
  fixture.lifecyclePhase = 'discovering'
  fixture.sitemapPhase = 'discovering'
  fixture.settled = true
  fixture.indexingStatus = 'pending'
  fixture.lifecycleError = false
  fixture.gscdumpSiteId = 'engine-site'
  fixture.isNotConnected = false
  fixture.isRefused = false
  fixture.isAwaitingLink = false
  fixture.isPermissionLost = false
  fixture.accessLoss = null
  fixture.siteSyncStatus = 'synced'
  fixture.gscSyncStatus = 'syncing'
  fixture.daysSynced = 0
  fixture.hold = null
  fixture.readSiteIds = []
})

// A held Site has no registered host identity, so the proxied engine reads
// fail. The SDK keeps only their status, which reads as "still being
// prepared". The lifecycle hold names the reason, and the page reads nothing.
it('shows only the hold card for a held Site and makes no engine read', async () => {
  fixture.hold = 'size_limit'
  fixture.error = new Error('partner.sites.indexing.diagnostics.get: response 409 did not match the v1 contract')
  const html = await render()
  expect(html).toContain('data-testid="site-hold-card"')
  expect(html).toContain(holdMessage('size_limit'))
  expect(html).not.toContain('still being prepared')
  expect(fixture.readSiteIds).toEqual(['', '', undefined, ''])
})

it('reads the engine for a Site gscdump does not hold', async () => {
  await render()
  expect(fixture.readSiteIds).toEqual(['engine-site', 'engine-site', 'engine-site', 'engine-site'])
})

it('waits for authoritative first collection instead of diagnosing an undiscovered sitemap as missing', async () => {
  const html = await render()
  expect(html).toContain('Waiting for indexing data')
  // A connected Site is never asked to connect Search Console again. The
  // Sitemap is the one control that moves this state.
  expect(html).not.toContain('Connect Search Console')
  expect(html).toContain('data-to="/pro/dashboard/sites/app-site/indexing/sitemaps"')
  expect(html).toContain('Review sitemap')
  expect(html).not.toContain('Fix the sitemap signal')
})

it('explains on the overview when every active sitemap belongs to another host', async () => {
  fixture.site = { teamId: 1, syncStatus: 'synced', domain: 'studio-example.de' }
  fixture.lifecyclePhase = 'checking'
  fixture.sitemapPhase = 'ready'
  fixture.sitemaps = {
    sitemaps: [
      { path: 'https://www.studio-example.de/sitemap_index.xml', urlCount: 0, isIndex: true, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' },
      { path: 'https://www.studio-example.de/page-sitemap.xml', urlCount: 0, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' },
    ],
    history: [],
  }
  const html = await render()
  expect(html).toContain('Sitemaps point to www.studio-example.de')
  expect(html).toContain('These sitemaps belong to www.studio-example.de instead of studio-example.de.')
  // One cause on the page: no waiting card and no URL preview of sitemaps
  // that hold no URL of this host.
  expect(html).not.toContain('Waiting for indexing data')
  expect(html).not.toContain('first-site-report')
  expect(html).toContain('View sitemaps')
})

it('keeps the diagnosis when a cross-host Site already has inspected URLs', async () => {
  fixture.site = { teamId: 1, syncStatus: 'synced', domain: 'studio-example.de' }
  fixture.lifecyclePhase = 'checking'
  fixture.sitemapPhase = 'ready'
  fixture.sitemaps = {
    sitemaps: [{ path: 'https://www.studio-example.de/page-sitemap.xml', urlCount: 0, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' }],
    history: [],
  }
  fixture.urlsResponse = { urls: [{ url: 'https://studio-example.de/', verdict: 'PASS' }], pagination: { total: 1, hasMore: false } }
  const html = await render()
  expect(html).toContain('Sitemaps point to www.studio-example.de')
  expect(html).toContain('data-pro-indexing-section="diagnosis"')
})

// gscdump parity: a Site whose first sync failed said only "Waiting for
// indexing data", with no word of the failure.
it('shows the sync failure in place of the waiting card when the first sync failed', async () => {
  fixture.gscSyncStatus = 'error'
  const html = await render()
  expect(html).toContain('Sync alert for app-site')
  expect(html).not.toContain('Waiting for indexing data')
  expect(html).not.toContain('first-site-report')
})

it('shows the sync failure above retained data when a later sync failed', async () => {
  fixture.gscSyncStatus = 'error'
  fixture.daysSynced = 30
  const html = await render()
  expect(html).toContain('Sync alert for app-site')
  expect(html).toContain('Waiting for indexing data')
})

it('shows no sync failure while the sync runs', async () => {
  expect(await render()).not.toContain('sync-alert')
})

it('shows no cross-host warning when the sitemaps are on the Site host', async () => {
  fixture.site = { teamId: 1, syncStatus: 'synced', domain: 'www.studio-example.de' }
  fixture.lifecyclePhase = 'checking'
  fixture.sitemapPhase = 'ready'
  fixture.sitemaps = {
    sitemaps: [{ path: 'https://www.studio-example.de/page-sitemap.xml', urlCount: 0, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' }],
    history: [],
  }
  const html = await render()
  expect(html).not.toContain('Sitemaps point to')
  expect(html).toContain('Waiting for indexing data')
})

// A blocking alert names what stops the page, so it comes before the Setup
// offers, never under them.
it('shows the cross-host and sync failure alerts above the Setup offers', async () => {
  fixture.site = { teamId: 1, syncStatus: 'synced', domain: 'studio-example.de' }
  fixture.gscSyncStatus = 'error'
  fixture.sitemapPhase = 'ready'
  fixture.sitemaps = {
    sitemaps: [{ path: 'https://www.studio-example.de/page-sitemap.xml', urlCount: 0, isIndex: false, errors: 0, warnings: 0, lastError: null, lastDownloaded: '2026-12-09T00:00:00.000Z' }],
    history: [],
  }
  const html = await render()
  const offers = html.indexOf('Setup offers for app-site')
  expect(offers).toBeGreaterThan(-1)
  expect(html.indexOf('Sitemaps point to www.studio-example.de')).toBeGreaterThan(-1)
  expect(html.indexOf('Sitemaps point to www.studio-example.de')).toBeLessThan(offers)
  expect(html.indexOf('Sync alert for app-site')).toBeGreaterThan(-1)
  expect(html.indexOf('Sync alert for app-site')).toBeLessThan(offers)
})

it('shows the Site setup offers on the landing page of a one-Site Team', async () => {
  expect(await render()).toContain('Setup offers for app-site and engine-site')
})

it('waits for authoritative first collection before diagnostics exist', async () => {
  fixture.diagnostics = null
  const html = await render()
  expect(html).toContain('Waiting for indexing data')
  expect(html).not.toContain('Indexing evidence is unavailable')
})

it('keeps a failed evidence read visible during first collection', async () => {
  fixture.diagnostics = null
  fixture.error = new Error('network failed')
  expect(await render()).toContain('Indexing diagnosis failed to load')
})

it('keeps a failed lifecycle read visible when required evidence has not arrived', async () => {
  fixture.diagnostics = null
  fixture.lifecycleError = true
  expect(await render()).toContain('Indexing coverage failed to load')
})

it.each(['ready', 'no_urls'])('offers sitemap recovery once collection settles as %s with no sitemap', async (phase) => {
  fixture.processing = 0
  fixture.lifecyclePhase = phase
  fixture.sitemapPhase = 'none_found'
  const html = await render()
  expect(html).toContain('No sitemap is submitted in Search Console')
  expect(html).toContain('Review sitemap')
})

it.each(['waiting_for_sitemaps', 'discovering', 'checking'])('honors authoritative %s despite completed job counters', async (phase) => {
  fixture.lifecyclePhase = phase
  fixture.completed = 1
  fixture.processing = 0
  const html = await render()
  expect(html).toContain('Waiting for indexing data')
  expect(html).not.toContain('No sitemap is submitted')
})

it('waits for the first lifecycle read before diagnosing an empty discovery snapshot', async () => {
  fixture.settled = false
  const html = await render()
  expect(html).toContain('Loading evidence')
  expect(html).not.toContain('No sitemap is submitted')
})

it('retains observed partial evidence and its refresh error while discovery continues', async () => {
  fixture.lifecyclePhase = 'waiting_for_sitemaps'
  fixture.completed = 1
  fixture.indexingStatus = 'partial'
  fixture.diagnostics = { summary: { totalUrls: 1, indexed: 0, indexedPercent: 0 }, issues: [{ type: 'unknown_to_google', count: 1 }], meta: { indexingStatus: 'partial' } }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 1, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  fixture.error = new Error('refresh failed')
  const html = await render()
  expect(html).toContain('Why pages stop')
  expect(html).toContain('Indexing diagnosis failed to load')
  expect(html).not.toContain('Waiting for indexing data')
})

it('offers a status refresh for failed sitemap collection with no inspected evidence', async () => {
  fixture.lifecyclePhase = 'no_urls'
  fixture.sitemapPhase = 'failed'
  fixture.completed = 2
  fixture.processing = 0
  const html = await render()
  expect(html).toContain('Latest sitemap collection failed')
  expect(html).toContain('Sitemap collection failed. Refresh status to check for changes.')
  expect(html).not.toContain('failed to load')
  expect(html).not.toContain('Retry')
  expect(html).not.toContain('No sitemap is submitted')
  expect(html).not.toContain('Waiting for indexing data')
})

it('retains observed coverage and warns when the authoritative sitemap source fails', async () => {
  fixture.lifecyclePhase = 'ready'
  fixture.sitemapPhase = 'failed'
  fixture.indexingStatus = 'partial'
  fixture.diagnostics = { summary: { totalUrls: 1, indexed: 0, indexedPercent: 0 }, issues: [{ type: 'unknown_to_google', count: 1 }], meta: { indexingStatus: 'partial' } }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 1, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  const html = await render()
  expect(html).toContain('Why pages stop')
  expect(html).toContain('Latest sitemap collection failed')
  expect(html).toContain('Showing the last available indexing evidence. Refresh status to check for changes.')
  expect(html).not.toContain('failed to load')
})

it('keeps observed coverage without inferring sitemap absence from a failed empty source', async () => {
  fixture.lifecyclePhase = 'no_urls'
  fixture.sitemapPhase = 'failed'
  fixture.indexingStatus = 'partial'
  fixture.diagnostics = { summary: { totalUrls: 1, indexed: 1, indexedPercent: 100 }, issues: [], meta: { indexingStatus: 'partial' } }
  const html = await render()
  expect(html).toContain('The inspected sample looks indexed')
  expect(html).toContain('View inspected URLs')
  expect(html).toContain('Latest sitemap collection failed')
  expect(html).not.toContain('No sitemap is submitted')
})

it.each([false, true])('distinguishes collection failure from a failed read (read error: %s) and only refreshes evidence', async (readFailed) => {
  fixture.lifecyclePhase = 'ready'
  fixture.sitemapPhase = 'failed'
  fixture.indexingStatus = 'complete'
  fixture.diagnostics = { summary: { totalUrls: 2, indexed: 1, indexedPercent: 50 }, issues: [{ type: 'unknown_to_google', count: 1 }], meta: { indexingStatus: 'complete' } }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 2, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  fixture.sitemapsError = readFailed ? new Error('Sitemap request failed') : null
  const label = readFailed ? 'Retry loading' : 'Refresh status'
  const html = await render(async (container) => {
    const action = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.trim() === label)
    expect(action).toBeDefined()
    action!.click()
    await nextTick()
  })
  expect(html).toContain(readFailed ? 'Sitemap evidence failed to load' : 'Latest sitemap collection failed')
  expect(html).not.toContain(readFailed ? 'Latest sitemap collection failed' : 'Sitemap evidence failed to load')
  expect(html).toContain('Showing the last available indexing evidence')
  // The retained diagnosis still renders, with its site-wide indexed line.
  expect(html).toContain('Make these URLs discoverable')
  expect(html).toContain('1 of 2 inspected URLs indexed site-wide.')
  for (const read of [refresh.status, refresh.diagnostics, refresh.sitemaps, refresh.urls, refresh.progress])
    expect(read).toHaveBeenCalledExactlyOnceWith()
  expect(refresh.proFetch).not.toHaveBeenCalled()
})

it('keeps a sitemap transport failure visible without retained sitemap evidence', async () => {
  fixture.sitemaps = null
  fixture.sitemapsError = new Error('Sitemap request failed')
  const html = await render()
  expect(html).toContain('Sitemap evidence failed to load')
  expect(html).toContain('Could not reach Request Indexing.')
  expect(html).toContain('Retry loading')
  expect(html).not.toContain('Latest sitemap collection failed')
})

it('hides the 5-URL First Site sample once full indexing diagnosis data is ready', async () => {
  // While waiting for first collection, the First Site report stays visible.
  expect(await render()).toContain('data-testid="first-site-report"')

  // Once bulk inspection diagnosis is ready, the diagnosis leads without the redundant 5-URL sample.
  fixture.lifecyclePhase = 'ready'
  fixture.sitemapPhase = 'ready'
  fixture.indexingStatus = 'partial'
  fixture.diagnostics = { summary: { totalUrls: 252, indexed: 77, indexedPercent: 31 }, issues: [{ type: 'unknown_to_google', count: 174 }], meta: { indexingStatus: 'partial' } }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 320, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  const html = await render()
  expect(html).toContain('77 of 252 inspected URLs indexed site-wide.')
  expect(html).not.toContain('data-testid="first-site-report"')
})

it('shows a Site not linked refusal notice with Manage Sites instead of Connect Search Console for a refused Site', async () => {
  fixture.gscdumpSiteId = null
  fixture.isNotConnected = true
  fixture.isRefused = true
  fixture.siteSyncStatus = 'refused'
  fixture.diagnostics = null
  fixture.sitemaps = null
  const html = await render()
  expect(html).toContain('Site not linked')
  expect(html).toContain('Manage Sites')
  expect(html).toContain('data-to="/pro/dashboard/sites"')
  expect(html).not.toContain('Connect Search Console')
  expect(html).not.toContain('Search Console is not connected')
})

it('shows Waiting to link with Manage Sites instead of Connect Search Console when the account is already connected', async () => {
  fixture.gscdumpSiteId = null
  fixture.isNotConnected = true
  fixture.isRefused = false
  fixture.isAwaitingLink = true
  fixture.siteSyncStatus = null
  fixture.diagnostics = null
  fixture.sitemaps = null
  const html = await render()
  expect(html).toContain('Waiting to link')
  expect(html).toContain('Site not linked yet')
  expect(html).toContain('Manage Sites')
  expect(html).toContain('data-to="/pro/dashboard/sites"')
  expect(html).not.toContain('Connect Search Console')
  expect(html).not.toContain('Search Console is not connected')
})

it('renders Search Console access lost with Reconnect Google when permission is lost', async () => {
  fixture.isPermissionLost = true
  fixture.accessLoss = 'permission_lost'
  const html = await render()
  expect(html).toContain('Search Console access lost')
  expect(html).toContain('Reconnect Google')
  expect(html).toContain('data-to="/auth/integrations/gsc/connect?returnTo=')
  expect(html).toContain('Check again')
})

it('sends an unverified property to Search Console with no reconnect', async () => {
  fixture.isPermissionLost = true
  fixture.accessLoss = 'property_unverified'
  const html = await render()
  expect(html).toContain('Search Console property not verified')
  expect(html).toContain('Open Search Console')
  expect(html).not.toContain('Reconnect Google')
})

it('renders no access prompt for a healthy Site', async () => {
  const html = await render()
  expect(html).not.toContain('Search Console access lost')
  expect(html).not.toContain('Search Console property not verified')
})

it('renders the full 4-stage funnel from site-wide diagnostics stages even when over 500 URLs exist', async () => {
  fixture.lifecyclePhase = 'ready'
  fixture.sitemapPhase = 'ready'
  fixture.indexingStatus = 'complete'
  fixture.diagnostics = {
    summary: { totalUrls: 1997, indexed: 1200, indexedPercent: 60 },
    issues: [{ type: 'crawled_not_indexed', count: 500 }],
    stages: { inspected: 1997, crawled: 1850, indexable: 1700, indexed: 1200 },
    meta: { indexingStatus: 'complete' },
  }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 1997, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  fixture.urlsResponse = { urls: Array.from({ length: 500 }, () => ({ verdict: 'PASS' })), pagination: { total: 1997, hasMore: true } }

  const html = await render()
  expect(html).toContain('data-testid="indexing-funnel"')
  expect(html).toContain('Inspected:1,997')
  expect(html).toContain('Crawled:1,850')
  expect(html).toContain('Indexable:1,700')
  expect(html).toContain('Indexed:1,200')
  expect(html).not.toContain('needs all inspected rows')
})

it('replaces raw row-cap jargon with plain-English copy when site-wide stages are absent on >500 URL sites', async () => {
  fixture.lifecyclePhase = 'ready'
  fixture.sitemapPhase = 'ready'
  fixture.indexingStatus = 'complete'
  fixture.diagnostics = {
    summary: { totalUrls: 1997, indexed: 1200, indexedPercent: 60 },
    issues: [{ type: 'crawled_not_indexed', count: 500 }],
    meta: { indexingStatus: 'complete' },
  }
  fixture.sitemaps = { sitemaps: [{ path: 'https://example.com/sitemap.xml', urlCount: 1997, lastDownloaded: new Date().toISOString(), isIndex: false, errors: 0, warnings: 0 }], history: [] }
  fixture.urlsResponse = { urls: Array.from({ length: 500 }, () => ({ verdict: 'PASS' })), pagination: { total: 1997, hasMore: true } }

  const html = await render()
  expect(html).not.toContain('needs all inspected rows')
  expect(html).not.toContain('500 of 1,997 are loaded')
  expect(html).toContain('Stage breakdown is waiting for a site-wide summary.')
})

it('shows ad-blocker guidance and escalates copy after a failed manual retry', async () => {
  fixture.diagnostics = null
  fixture.error = new TypeError('Failed to fetch')

  const html = await render(async (container) => {
    expect(container.innerHTML).toContain('ad blockers and privacy extensions')
    const retryButton = container.querySelector('button')
    expect(retryButton?.textContent?.trim()).toBe('Retry loading')
    retryButton?.click()
    await nextTick()
    await Promise.resolve()
    await nextTick()
  })

  expect(refresh.diagnostics).toHaveBeenCalledTimes(1)
  expect(html).toContain('AdGuard')
  expect(html).toContain('The retry could not reach Request Indexing.')
})

it('shows loading state while Site lookup is pending and retries Site lookup when missing', async () => {
  fixture.site = null
  fixture.siteStatus = 'pending'
  fixture.gscdumpSiteId = null
  fixture.settled = false
  fixture.diagnostics = null
  fixture.sitemaps = null

  const loadingHtml = await render()
  expect(loadingHtml).toContain('aria-busy="true"')
  expect(loadingHtml).not.toContain('Indexing evidence is unavailable')

  fixture.siteStatus = 'error'
  await render(async (container) => {
    const retryButton = container.querySelector('button')
    expect(retryButton?.textContent?.trim()).toBe('Retry')
    retryButton?.click()
    await nextTick()
    await Promise.resolve()
    await nextTick()
  })

  expect(refresh.site).toHaveBeenCalledTimes(1)
})
