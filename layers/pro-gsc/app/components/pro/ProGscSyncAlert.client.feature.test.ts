import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'

const state = vi.hoisted(() => ({ refresh: vi.fn(), recover: vi.fn() }))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump', () => ({ useProGscdump: () => ({ recoverSitePermission: state.recover }) }))
vi.mock('#layers/pro-saas/app/composables/useSite', () => ({ useSite: () => ({ site: { value: { gscdumpSiteId: 's_example' } } }) }))

const { default: Alert } = await import('./ProGscSyncAlert.vue')
let app: ReturnType<typeof createApp> | undefined

function mount(hasError: boolean, hasSyncError: boolean, data: Record<string, unknown> = { lastError: 'Provider rejected collection', daysSynced: 30 }) {
  vi.stubGlobal('useRoute', () => ({ fullPath: '/pro/dashboard/sites/local/indexing' }))
  vi.stubGlobal('useProGscStatus', () => ({
    data: ref(data),
    refresh: state.refresh,
    fetchStatus: ref('success'),
    isNotConnected: ref(false),
    isTokenRevoked: ref(false),
    isPermissionLost: ref(false),
    hasError: ref(hasError),
    hasSyncError: ref(hasSyncError),
  }))
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(Alert, { siteId: 'local' })
  app.component('ProAlert', defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('section', [h('h2', props.title), h('p', props.description), slots.default?.(), slots.action?.()]) }))
  app.component('UButton', defineComponent({ props: ['to'], setup: (props, { slots }) => () => props.to ? h('a', { href: props.to }, slots.default?.()) : h('button', slots.default?.()) }))
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  document.body.innerHTML = ''
  state.refresh.mockReset()
  state.recover.mockReset()
  vi.unstubAllGlobals()
})

it('offers a status check when reading status fails', async () => {
  const host = mount(true, false)
  expect(host.textContent).toContain('Search Console status unavailable')
  expect(host.textContent).toContain('Retry status check')
  host.querySelector('button')!.click()
  await nextTick()
  expect(state.refresh).toHaveBeenCalledOnce()
  expect(state.recover).not.toHaveBeenCalled()
})

it('surfaces collection failure with a status refresh, without claiming a restart', async () => {
  const host = mount(false, true)
  expect(host.textContent).toContain('Search Console collection failed')
  expect(host.textContent).toContain('Provider rejected collection')
  expect(host.textContent).toContain('Refresh status')
  host.querySelector('button')!.click()
  await nextTick()
  expect(state.refresh).toHaveBeenCalledOnce()
  expect(state.recover).not.toHaveBeenCalled()
})

// The 2026-12 gscdump comparison: a Site whose first sync failed showed the
// engine code, or nothing on its page.
it('says the first sync could not finish, with no engine code, and offers Reconnect Google', async () => {
  const host = mount(false, true, { syncStatus: 'error', lastError: 'registered-host-onboarding-failed', daysSynced: 0 })
  expect(host.querySelector('h2')?.textContent).toBe('The first sync could not finish')
  expect(host.textContent).toContain('Refresh status to check for changes. If the sync still fails, reconnect Google.')
  expect(host.textContent).not.toContain('registered-host-onboarding-failed')
  const reconnect = [...host.querySelectorAll('a')].find(link => link.textContent === 'Reconnect Google')
  expect(reconnect?.getAttribute('href')).toBe('/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fsites%2Flocal%2Findexing')
  host.querySelector('button')!.click()
  await nextTick()
  expect(state.refresh).toHaveBeenCalledOnce()
})

function mountAccess(data: Record<string, unknown>) {
  vi.stubGlobal('useRoute', () => ({ fullPath: '/pro/dashboard/sites/local/indexing' }))
  vi.stubGlobal('useProGscStatus', () => ({
    data: ref(data),
    refresh: state.refresh,
    fetchStatus: ref('success'),
    isNotConnected: ref(false),
    isTokenRevoked: ref(false),
    isPermissionLost: ref(!!data.permissionLost),
    hasError: ref(false),
    hasSyncError: ref(data.syncStatus === 'error'),
  }))
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(Alert, { siteId: 'local' })
  app.component('ProAlert', defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('section', [h('h2', props.title), h('p', props.description), slots.default?.(), slots.action?.()]) }))
  app.component('UiAlert', defineComponent({ props: ['title', 'description'], setup: (props, { slots }) => () => h('section', [h('h2', props.title), h('p', props.description), slots.default?.(), slots.action?.()]) }))
  app.component('UiButton', defineComponent({ props: ['to'], emits: ['click'], setup: (props, { slots, emit }) => () => props.to ? h('a', { href: props.to }, slots.default?.()) : h('button', { onClick: () => emit('click') }, slots.default?.()) }))
  app.mount(host)
  return host
}

// The 2026-12 partner audit: Sites that lost Search Console access showed no
// way to reconnect, so their sync stopped with nothing to act on.
it('offers Reconnect Google when the Site lost permission', async () => {
  state.recover.mockResolvedValue({ success: false, message: 'Still no access.' })
  const host = mountAccess({ syncStatus: 'error', permissionLost: true, accessLoss: 'permission_lost', gscPropertyUrl: 'sc-domain:alpha.example', daysSynced: 30 })
  expect(host.querySelector('h2')?.textContent).toBe('Search Console access lost')
  const reconnect = [...host.querySelectorAll('a')].find(link => link.textContent?.trim() === 'Reconnect Google')
  expect(reconnect?.getAttribute('href')).toBe('/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fsites%2Flocal%2Findexing')
  expect(host.textContent).not.toContain('Search Console collection failed')
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(state.refresh).toHaveBeenCalledOnce())
  // Check again asks gscdump to re-check the property, then re-reads.
  expect(state.recover).toHaveBeenCalledWith({ params: { siteId: 's_example' } }, true)
})

it('sends an unverified property to Search Console, not to a reconnect', () => {
  const host = mountAccess({ syncStatus: 'error', permissionLost: true, accessLoss: 'property_unverified', gscPropertyUrl: 'sc-domain:alpha.example', daysSynced: 30 })
  expect(host.querySelector('h2')?.textContent).toBe('Search Console property not verified')
  const labels = [...host.querySelectorAll('a')].map(link => link.textContent?.trim())
  expect(labels).toContain('Open Search Console')
  expect(labels).not.toContain('Reconnect Google')
})

it('shows no access prompt for a healthy Site', () => {
  const host = mountAccess({ syncStatus: 'synced', permissionLost: false, accessLoss: null, lastError: null, daysSynced: 30 })
  expect(host.textContent).not.toContain('Search Console access lost')
  expect(host.textContent).not.toContain('Reconnect Google')
})
