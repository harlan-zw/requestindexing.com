import type { MockInstance } from 'vitest'
import type { SiteFleetRow } from '~~/layers/core/app/types'
import type { BingIntegrationRow } from '#layers/pro-gsc/app/utils/bing-integration-view'
import { provideProShellOnboardingSteps } from '@nuxtseo/pro-shell/app/composables/useProShellOnboarding'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, onMounted, ref, Suspense, toValue, watch } from 'vue'
import { DASHBOARD_CARD_STEPS } from '#layers/pro-saas/shared/onboarding'
import Dashboard from './index.vue'

const engine = vi.hoisted(() => ({ daily: vi.fn(), indexing: vi.fn(), cardIndexNow: vi.fn() }))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({
  useProGscdump: () => ({ queryAnalyticsReportDetail: engine.daily, getSiteIndexing: engine.indexing }),
}))
const sites = ref<SiteFleetRow[]>([])
const rosterStatus = ref<'success' | 'pending' | 'error'>('success')
const rosterError = ref<Error | null>(null)
const invalidation = ref<Record<string, number>>({})
const bingRows = ref<BingIntegrationRow[]>([])
const visible = ref(false)
const setupIndexNowError = ref(false)
vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  return { ...actual, useElementVisibility: () => visible }
})
vi.mock('#layers/pro-gsc/app/internal/composables/useGscInvalidation', () => ({ useGscInvalidationMap: () => invalidation }))
vi.mock('~~/layers/core/app/composables/fetch', () => ({ fetchSites: async () => ({
  data: computed(() => ({ sites: sites.value })),
  status: rosterStatus,
  error: rosterError,
  refresh: vi.fn(),
}) }))
vi.mock('~~/layers/core/app/composables/events', () => ({ useJobListener: () => {} }))
vi.mock('#layers/pro-saas/app/composables/useNoSearchConsoleProperty', () => ({ useNoSearchConsoleProperty: () => ref(false) }))
vi.mock('#layers/pro-gsc/app/components/overview/ProOverviewOnboardingCard.vue', () => ({ default: defineComponent(() => () => h('aside', { 'data-onboarding': true })) }))
vi.mock('#layers/pro-gsc/app/components/overview/ProOverviewSetupOffers.vue', () => ({ default: defineComponent(() => () => null) }))
// The setup card runs the shell's real `dashboard-card` flow over the steps
// the host provides. Only the Nuxt seams the flow imports are stood in for.
vi.mock('nuxt/app', () => ({
  tryUseNuxtApp: () => null,
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
  useAppConfig: () => ({}),
}))
vi.mock('#layers/pro-saas/app/components/pro/ProNoPropertyNotice.vue', () => ({ default: defineComponent(() => () => null) }))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/useProGscdumpBing', () => ({
  useProBingIntegration: () => ({ rows: bingRows }),
}))
vi.mock('#layers/indexing/app/composables/useSiteSubmissions', () => ({
  useIndexNowConnection: (engineId: () => string | undefined) => {
    const data = ref()
    const error = ref<unknown>(null)
    const status = ref('idle')
    watch(engineId, async (id) => {
      if (!id)
        return
      status.value = 'pending'
      await Promise.resolve(engine.cardIndexNow(id)).then((result) => {
        data.value = result
        status.value = 'success'
      }, (cause: unknown) => {
        error.value = cause
        status.value = 'error'
      })
    }, { immediate: true })
    return { data, error, status }
  },
}))
vi.mock('#layers/pro-gsc/app/composables/useProSetupSiteReads', async importOriginal => ({
  ...await importOriginal<typeof import('#layers/pro-gsc/app/composables/useProSetupSiteReads')>(),
  useProSetupSiteReads: (engineId: () => string | undefined) => ({
    indexNowRead: computed(() => {
      if (!engineId())
        return { _tag: 'checking' }
      return setupIndexNowError.value ? { _tag: 'read-failed' } : { _tag: 'ready', value: { _tag: 'connected' } }
    }),
  }),
}))
vi.mock('#components', async () => {
  const { default: UiSkeleton } = await import('@nuxtseo/design-system/app/components/element/UiSkeleton.vue')
  const passthrough = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) })
  const button = defineComponent({ props: ['label'], setup: props => () => h('button', props.label) })
  const link = defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) })
  return { NuxtLink: link, UiButton: button, UiIcon: passthrough, UiTooltip: passthrough, UiSparkline: passthrough, UiSkeleton, UiFavicon: passthrough, UiSourceLogos: passthrough, UiSparkColumns: passthrough }
})
const sessionState = ref<Record<string, unknown>>({ gscdumpConnected: true, gscdumpAccountStatus: null })
Object.assign(globalThis, {
  computed,
  ref,
  watch,
  onMounted,
  toValue,
  definePageMeta: () => {},
  useRoute: () => ({ query: {} }),
  useUserSession: () => ({ session: sessionState }),
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const apps: ReturnType<typeof createApp>[] = []
async function flush() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}
async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    setup() {
      provideProShellOnboardingSteps(DASHBOARD_CARD_STEPS)
      return () => h(Suspense, null, { default: () => h(Dashboard) })
    },
  })
  app.component('ProSavedPageResume', defineComponent({ render: () => null }))
  app.component('UiAlert', defineComponent({ props: ['title'], setup: (props, { slots }) => () => h('div', { role: 'alert' }, [props.title, slots.default?.(), slots.action?.()]) }))
  for (const name of ['UiButton', 'UiLoadingState', 'UiCard'])
    app.component(name, defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }))
  app.mount(host)
  apps.push(app)
  await flush()
  return host
}
function site(siteId: string, gscdumpSiteId = `s_${siteId}`): SiteFleetRow {
  return { siteId, gscdumpSiteId, domain: `${siteId}.example`, property: `sc-domain:${siteId}.example`, syncStatus: 'synced', syncedRange: { oldest: '2026-01-01', newest: '2026-10-23' }, permissionLost: false, hold: null } as SiteFleetRow
}
function daily(clicks: number) {
  return { daily: [{ date: '2026-10-23', clicks, impressions: 100, position: 3 }] }
}
const indexing = { summary: { indexedPercent: 80, notIndexed: 20 } }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-26T12:00:00Z'))
  sites.value = [site('a'), site('b')]
  sessionState.value = { gscdumpConnected: true, gscdumpAccountStatus: null }
  rosterStatus.value = 'success'
  rosterError.value = null
  invalidation.value = {}
  bingRows.value = []
  visible.value = false
  setupIndexNowError.value = false
  engine.daily.mockReset()
  engine.indexing.mockReset()
  engine.cardIndexNow.mockReset()
})
let warnings: MockInstance<typeof console.warn>
beforeEach(() => {
  warnings = vi.spyOn(console, 'warn')
})
afterEach(() => {
  const renderWarnings = warnings.mock.calls.map(([message]) => String(message)).filter(message => /Failed to resolve component|no <Suspense> boundary/.test(message))
  warnings.mockRestore()
  expect(renderWarnings).toEqual([])
})

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('dashboard reads publish independently', () => {
  it('opens the supported source reports with the local Site id', async () => {
    bingRows.value = [{ _tag: 'verify', site: sites.value[0]!, canAct: true }]
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    const card = host.querySelector('[data-site="a"]')!
    expect(card.querySelector('a[href="/pro/dashboard/sites/a/search-console"]')?.textContent).toContain('Search Console')
    expect(card.querySelector('a[href="/pro/dashboard/sites/a/indexing"]')?.textContent).toContain('20 not indexed')
    expect(card.querySelector('a[href="/pro/dashboard/sites/a/indexing/indexnow"]')?.textContent).toContain('IndexNow')
    expect(card.querySelector('a[href="/pro/dashboard/sites/a/indexing/indexnow"]')?.textContent).toContain('Key verified')
    expect(card.querySelector('a[href="/pro/dashboard/integrations"]')?.textContent).toContain('Bing')
    expect(host.querySelector('[data-site="b"] a[href="/pro/dashboard/sites/b/webmaster-tools"]')).toBeNull()
  })

  it('reuses the setup connection for the first linked Site and reads the other card when visible', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    await mount()
    expect(engine.cardIndexNow).not.toHaveBeenCalled()
    visible.value = true
    await flush()
    expect(engine.cardIndexNow.mock.calls).toEqual([['s_b']])
  })

  it('shows unavailable status when each kind of IndexNow connection read fails', async () => {
    setupIndexNowError.value = true
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    engine.cardIndexNow.mockRejectedValue(new Error('Connection read failed'))
    const host = await mount()

    const status = (siteId: string) => host.querySelector(`[data-site="${siteId}"] a[href="/pro/dashboard/sites/${siteId}/indexing/indexnow"]`)?.textContent
    expect(status('a')).toContain('Unavailable right now')
    expect(status('b')).not.toContain('Unavailable right now')

    visible.value = true
    await flush()
    expect(status('b')).toContain('Unavailable right now')
    expect(status('b')).not.toContain('No IndexNow key yet.')
  })

  it('keeps existing Sites and totals beside a failed roster refresh', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    rosterStatus.value = 'error'
    rosterError.value = new Error('Failed to fetch')
    await flush()
    expect(host.querySelectorAll('[data-site]')).toHaveLength(2)
    expect(host.querySelector('section')?.textContent).toContain('84')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Your Sites could not be loaded')
  })

  it('shows the error without empty-state onboarding when the first roster read fails', async () => {
    sites.value = []
    rosterStatus.value = 'error'
    rosterError.value = new Error('Failed to fetch')
    const host = await mount()
    expect(host.querySelectorAll('[data-site]')).toHaveLength(0)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Your Sites could not be loaded')
    expect(host.querySelector('[data-onboarding]')).toBeNull()
    expect(engine.daily).not.toHaveBeenCalled()
  })

  it('shows each Site early, then complete search totals while indexing waits', async () => {
    const a = deferred<ReturnType<typeof daily>>()
    const b = deferred<ReturnType<typeof daily>>()
    const pendingIndexing = deferred<typeof indexing>()
    engine.daily.mockImplementation(({ params }: { params: { siteId: string } }) => params.siteId === 's_a' ? a.promise : b.promise)
    engine.indexing.mockReturnValue(pendingIndexing.promise)
    const host = await mount()
    a.resolve(daily(42))
    await flush()
    expect(host.querySelector('[data-site="a"]')?.textContent).toContain('42 clicks')
    expect(host.querySelector('section')?.textContent).not.toContain('42')
    b.resolve(daily(8))
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('50')
    expect(host.querySelectorAll('.ui-skeleton')).toHaveLength(4)
    pendingIndexing.resolve(indexing)
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('80%')
    expect(host.querySelectorAll('.ui-skeleton')).toHaveLength(0)
  })

  it('shows complete indexing values while search totals wait', async () => {
    const pendingDaily = deferred<ReturnType<typeof daily>>()
    engine.daily.mockReturnValue(pendingDaily.promise)
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.querySelector('section')?.textContent).toContain('80%')
    expect(host.querySelectorAll('section .ui-skeleton')).toHaveLength(8)
    pendingDaily.resolve(daily(42))
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('84')
  })

  it('keeps complete values during realtime refresh and ignores older responses', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    const older = deferred<ReturnType<typeof daily>>()
    const newer = deferred<ReturnType<typeof daily>>()
    engine.daily.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    invalidation.value = { s_a: 1 }
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('84')
    expect(host.querySelectorAll('.ui-skeleton')).toHaveLength(0)
    invalidation.value = { s_a: 2 }
    await flush()
    newer.resolve(daily(50))
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('92')
    older.resolve(daily(1))
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('92')
  })

  it('settles a failed Site without hiding successful reads', async () => {
    engine.daily.mockResolvedValueOnce(daily(42)).mockRejectedValueOnce(new Error('Search read failed'))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.querySelector('section')?.textContent).toContain('42')
    expect(host.querySelector('section')?.textContent).toContain('Search Console data for 1 Site did not load')
    expect(host.querySelectorAll('.ui-skeleton')).toHaveLength(0)
  })

  it('keeps successful data and exposes a failed background refresh', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    engine.daily.mockRejectedValueOnce(new Error('Refresh unavailable'))
    invalidation.value = { s_a: 1 }
    await flush()
    expect(host.querySelector('[data-site="a"]')?.textContent).toContain('42 clicks')
    expect(host.querySelector('section')?.textContent).toContain('84')
    expect(host.querySelector('section')?.textContent).toContain('Search Console data could not refresh. Previous values remain visible. Retry to read them again.')
    engine.daily.mockResolvedValue(daily(50))
    host.querySelector('section button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(host.querySelector('section')?.textContent).toContain('100')
    expect(host.querySelector('section')?.textContent).not.toContain('could not refresh')
  })

  it('does not publish an old engine identity after a Site is relinked', async () => {
    const older = deferred<ReturnType<typeof daily>>()
    engine.daily.mockReturnValueOnce(older.promise).mockResolvedValue(daily(8))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    sites.value = [site('a', 's_relinked'), site('b')]
    await flush()
    expect(engine.daily).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-site="a"]')?.textContent).toContain('8 clicks')
    older.resolve(daily(42))
    await flush()
    expect(host.querySelector('[data-site="a"]')?.textContent).toContain('8 clicks')
  })

  it.each(['reauth_required', 'refresh_missing'] as const)('hides the Connect Search Console card when %s is handled by the reconnect banner', async (accountStatus) => {
    sessionState.value = { gscdumpConnected: true, gscdumpAccountStatus: accountStatus }
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.querySelector('[data-onboarding]')).toBeNull()
  })

  // The 2026-12 partner audit: Sites that lost Search Console access gave the
  // home no reconnect prompt, so their sync stopped unseen.
  it('names each Site that lost Search Console access above the Site cards', async () => {
    sites.value = [{ ...site('a'), permissionLost: true, accessLoss: 'permission_lost' }, site('b')]
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    const alert = [...host.querySelectorAll('[role="alert"]')].find(node => node.textContent?.includes('lost Search Console access'))
    expect(alert?.textContent).toContain('1 Site lost Search Console access')
    expect(alert?.textContent).toContain('a.example')
    expect(alert?.textContent).not.toContain('b.example')
    expect(alert?.textContent).toContain('Reconnect Google')
  })

  it('shows no access prompt when every Site has access', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.textContent).not.toContain('lost Search Console access')
  })

  it('leaves lost access to the reconnect banner when the whole grant is dead', async () => {
    sessionState.value = { gscdumpConnected: true, gscdumpAccountStatus: 'reauth_required' }
    sites.value = [{ ...site('a'), permissionLost: true, accessLoss: 'permission_lost' }]
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.textContent).not.toContain('lost Search Console access')
  })

  it('keeps the Connect Search Console card for a never-connected account with Sites', async () => {
    sessionState.value = { gscdumpConnected: false, gscdumpAccountStatus: null }
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.querySelector('[data-onboarding]')).not.toBeNull()
  })

  it('disambiguates www. vs apex Site labels on Dashboard cards', async () => {
    sites.value = [
      { ...site('apex'), domain: 'alpha.example', property: 'sc-domain:alpha.example' },
      { ...site('www'), domain: 'www.alpha.example', property: 'https://www.alpha.example/' },
    ]
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockResolvedValue(indexing)
    const host = await mount()
    expect(host.querySelector('[data-site="apex"] h3')?.textContent?.trim()).toBe('alpha.example')
    expect(host.querySelector('[data-site="www"] h3')?.textContent?.trim()).toBe('www.alpha.example')
  })

  it('shows All indexed only when inspection coverage is complete, and shows partial counts instead during partial inspection', async () => {
    engine.daily.mockResolvedValue(daily(42))
    engine.indexing.mockImplementation(({ params }: { params: { siteId: string } }) => {
      if (params.siteId === 's_a') {
        return Promise.resolve({
          summary: { indexed: 10, indexedPercent: 100, notIndexed: 0 },
          meta: { indexingStatus: 'complete', inspectedCount: 10, sitemapTotal: 10 },
        })
      }
      if (params.siteId === 's_b') {
        return Promise.resolve({
          summary: { indexed: 16, indexedPercent: 100, notIndexed: 0 },
          meta: { indexingStatus: 'partial', inspectedCount: 16, sitemapTotal: 114 },
        })
      }
      return Promise.resolve({ summary: { indexed: 0, indexedPercent: 0, notIndexed: 0 } })
    })
    const host = await mount()
    expect(host.querySelector('[data-site="a"] a[href="/pro/dashboard/sites/a/indexing"]')?.textContent).toContain('All indexed')
    const partialCell = host.querySelector('[data-site="b"] a[href="/pro/dashboard/sites/b/indexing"]')?.textContent
    expect(partialCell).toContain('16 indexed')
    expect(partialCell).not.toContain('All indexed')
    expect(partialCell).not.toContain('not indexed')
  })
})
