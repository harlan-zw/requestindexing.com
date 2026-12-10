import type { SiteHoldReason } from '@gscdump/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import ProFleetSiteList from './ProFleetSiteList.vue'

vi.mock('@vueuse/core', async (importOriginal) => {
  const original = await importOriginal<typeof import('@vueuse/core')>()
  const { ref } = await import('vue')
  return { ...original, useMediaQuery: () => ref(true) }
})

vi.mock('#components', async () => {
  const { defineComponent, h } = await import('vue')
  const { default: UiSyncDot } = await import('@nuxtseo/design-system/app/components/element/UiSyncDot.vue')
  return {
    UiSyncDot,
    UiIcon: defineComponent({ setup: () => () => h('span') }),
    ProSiteIdentity: defineComponent({ props: ['name'], setup: props => () => h('span', props.name) }),
    NuxtLink: defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) }),
  }
})

let app: ReturnType<typeof createApp> | undefined
let host: HTMLDivElement

afterEach(() => {
  app?.unmount()
  host?.remove()
  localStorage.clear()
})

async function render(syncStatus: 'partial' | 'pending', gridLayout = false, hold: SiteHoldReason | null = null) {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(defineComponent({
    setup: () => () => h(ProFleetSiteList, {
      sites: [{ id: 's_example', name: 'example.test', domain: 'example.test', href: '/pro/dashboard/sites/s_example', syncStatus, connected: true, hold }],
      view: 'table',
      gridLayout,
      gridExpanded: false,
      connectTo: '/pro/dashboard/integrations',
    }, {
      columns: ({ syncLabel, isSyncing }: { syncLabel: string, isSyncing: boolean }) => h('span', { 'data-syncing': String(isSyncing) }, syncLabel),
      mobile: () => h('span', { 'data-testid': 'mobile-slot' }, 'Held'),
    }),
  }))
  app.mount(host)
  await nextTick()
}

it('renders partial as an actionable resting state on a narrow screen', async () => {
  await render('partial')
  const statusLink = [...host.querySelectorAll('a')].find(link => link.textContent === 'Partially synced')
  expect(statusLink?.getAttribute('href')).toBe('/pro/dashboard/sites/s_example')
  expect(host.querySelector('.motion-safe\\:animate-pulse')).toBeNull()
  expect(host.textContent).not.toContain('Waiting to sync')
})

it('keeps pending visibly in progress', async () => {
  await render('pending')
  expect(host.textContent).toContain('Waiting to sync')
  expect(host.querySelector('.motion-safe\\:animate-pulse')).not.toBeNull()
})

it('passes a partial label and non-running state to grid columns', async () => {
  await render('partial', true)
  expect(host.querySelector('[data-syncing="false"]')?.textContent).toBe('Partially synced')
})

// The SDK reads a held Site as `pending`. A hold waits on gscdump or its owner,
// so the Site card shows the hold, never a sync that does not run.
it('hands a held Site to its hold on a narrow screen instead of a waiting sync', async () => {
  await render('pending', false, 'size_limit')
  expect(host.textContent).not.toContain('Waiting to sync')
  expect(host.querySelector('.motion-safe\\:animate-pulse')).toBeNull()
  expect(host.querySelector('[data-testid="mobile-slot"]')).not.toBeNull()
})

it('passes a held Site to grid columns as not syncing', async () => {
  await render('pending', true, 'size_unknown')
  expect(host.querySelector('[data-syncing]')?.getAttribute('data-syncing')).toBe('false')
})
