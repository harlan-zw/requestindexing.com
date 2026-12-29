import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { clearSiteMoveProbeCache } from '#layers/pro-gsc/app/composables/useSiteMoveProbe'

vi.mock('#components', () => ({
  NuxtLink: defineComponent({
    props: ['to', 'external', 'target'],
    setup: (props, { slots }) => () => h('a', { href: props.to, target: props.target }, slots.default?.()),
  }),
  UiAlert: defineComponent({
    props: ['title', 'description', 'status'],
    setup: (props, { slots }) => () => h('div', { 'role': 'alert', 'data-status': props.status }, [
      props.title ? h('strong', props.title) : null,
      props.description ? h('p', props.description) : null,
      slots.default?.(),
      slots.action?.(),
    ]),
  }),
  UiButton: defineComponent({
    props: ['to', 'label', 'external', 'target', 'loading'],
    emits: ['click'],
    setup: (props, { slots, emit }) => () => props.to
      ? h('a', { href: props.to, target: props.target }, props.label ?? slots.default?.())
      : h('button', { type: 'button', onClick: () => emit('click') }, props.label ?? slots.default?.()),
  }),
  UiEmptyState: defineComponent({
    props: ['title', 'description'],
    setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.default?.()]),
  }),
  UiHealthDot: defineComponent({ props: ['health'], setup: props => () => h('span', { 'data-health': props.health }) }),
  UiIcon: defineComponent({ props: ['name'], setup: props => () => h('span', { 'data-icon': props.name }) }),
  UiSyncDot: defineComponent({ props: ['status'], setup: props => () => h('span', { 'data-sync': props.status }) }),
}))

const { default: ProSiteSourceHealthBanner } = await import('./ProSiteSourceHealthBanner.vue')

const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const apps: ReturnType<typeof createApp>[] = []

function mountBanner(props: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(defineComponent({
    setup: () => () => h(ProSiteSourceHealthBanner as never, props),
  }))
  app.component('NuxtLink', defineComponent({
    props: ['to'],
    setup: (p, { slots }) => () => h('a', { href: p.to }, slots.default?.()),
  }))
  app.mount(host)
  apps.push(app)
  return host
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }
}

beforeEach(() => {
  clearSiteMoveProbeCache()
})

afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
  delete (globalThis as Record<string, unknown>).$fetch
})

describe('proSiteSourceHealthBanner with ProShellSourceGate', () => {
  it('surfaces canonical redirect site_moved banner with direct link to Site settings', async () => {
    Object.assign(globalThis, {
      $fetch: vi.fn(async (url: string) => {
        if (url.endsWith('/gsc-host-suggestion')) {
          return {
            hostSuggestion: { _tag: 'host-redirects', from: 'example.com', to: 'www.example.com' },
            siteMove: { _tag: 'CanonicalRedirect', from: 'example.com', to: 'www.example.com', status: 301 },
          }
        }
        return { hostSwitch: null }
      }),
    })

    const host = mountBanner({
      source: 'indexing',
      siteId: 'site_1',
      site: { id: 'site_1', domain: 'example.com', gscdumpSiteId: 's_engine_1' },
      gscData: {
        hasData: true,
        isComplete: true,
        oldestDate: '2026-09-01',
        newestDate: '2026-12-28',
        indexingStatus: 'ready',
        indexing: { completed: 10, total: 10 },
        readAt: NOW,
      },
      now: NOW,
      showSummary: true,
    })
    await flush()

    expect(host.textContent).toContain('example.com redirects to www.example.com')
    const link = [...host.querySelectorAll('a')].find(a => a.textContent?.includes('Switch to www.example.com'))
    expect(link?.getAttribute('href')).toBe('/pro/dashboard/sites/site_1/settings#canonical-host')
    expect(host.querySelector('[data-testid="site-source-health-summary"]')).not.toBeNull()
  })

  it('surfaces stale dataStates notice and triggers refresh on click', async () => {
    const onRefresh = vi.fn()
    const host = mountBanner({
      source: 'search-console',
      siteId: 'site_2',
      site: { id: 'site_2', domain: 'stale.example', gscdumpSiteId: 's_engine_2' },
      gscData: {
        dataStates: {
          searchConsole: {
            access: { _tag: 'linked' },
            data: {
              _tag: 'held',
              covers: { from: '2026-09-01', to: '2026-11-30' },
              lastRowAt: '2026-11-30',
              freshUntil: '2026-12-10T00:00:00.000Z',
              complete: true,
            },
            work: { _tag: 'idle' },
          },
        },
        readAt: NOW,
      },
      probeMove: false,
      now: NOW,
      onRefresh,
    })

    expect(host.textContent).toContain('Search Console data may be stale')
    const button = host.querySelector('button')
    expect(button?.textContent).toContain('Refresh status')
    button?.click()
    await nextTick()
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('surfaces property_unverified without Reconnect Google and permission_lost with Reconnect Google', () => {
    const unverifiedHost = mountBanner({
      source: 'sitemaps',
      siteId: 'site_3',
      site: { id: 'site_3', domain: 'unverified.example', gscdumpSiteId: 's_engine_3' },
      gscData: {
        permissionLost: true,
        accessLoss: 'property_unverified',
        gscPropertyUrl: 'sc-domain:unverified.example',
        readAt: NOW,
      },
      probeMove: false,
      now: NOW,
    })
    expect(unverifiedHost.textContent).toContain('Search Console property not verified')
    expect(unverifiedHost.textContent).toContain('Open Search Console')
    expect(unverifiedHost.textContent).not.toContain('Reconnect Google')

    const lostHost = mountBanner({
      source: 'sitemaps',
      siteId: 'site_4',
      site: { id: 'site_4', domain: 'lost.example', gscdumpSiteId: 's_engine_4' },
      gscData: {
        permissionLost: true,
        accessLoss: 'permission_lost',
        readAt: NOW,
      },
      probeMove: false,
      now: NOW,
    })
    expect(lostHost.textContent).toContain('Search Console access lost')
    expect(lostHost.textContent).toContain('Reconnect Google')
  })
})
