import type { RouteLocationRaw } from 'vue-router'
import { GscdumpV1Error } from '@gscdump/sdk/v1'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterLink } from 'vue-router'
import ProGscReadError from './ProGscReadError.vue'

const sync = ref<{
  oldestDate: string | null
  newestDate: string | null
  permissionLost?: boolean
  queryable: boolean
} | null>(null)
const statusError = ref(false)

vi.mock('../../composables/useProGscStatus', () => ({
  useProGscStatus: () => ({ data: sync, hasError: statusError }),
}))

vi.mock('#components', () => ({
  UiAlert: defineComponent({
    props: ['title', 'description'],
    setup: (props, { slots }) => () => h('section', { role: 'alert' }, [
      h('p', props.title),
      h('p', props.description),
      slots.action?.(),
    ]),
  }),
  UiButton: defineComponent({
    props: ['to', 'external'],
    setup: (props, { slots }) => () => props.external
      ? h('a', { href: props.to }, slots.default?.())
      : h(RouterLink, { to: props.to }, slots.default),
  }),
}))

const reportPath = '/pro/dashboard/sites/s_example/search-console'
const reportQuery = { period: '3m', compare: 'previous', searchType: 'web' }
const coverageError = new GscdumpV1Error({
  code: 'invalid_request',
  status: 409,
  message: 'Search Console history is incomplete.',
  details: { reason: 'coverage-incomplete' },
  retryable: false,
})
const availableDates = { oldestDate: '2026-11-21', newestDate: '2026-11-25', queryable: true }
let unmount: (() => void) | undefined

afterEach(() => {
  unmount?.()
  sync.value = null
  statusError.value = false
})

async function mountReport(error: unknown, currentQuery: RouteLocationRaw = { path: reportPath, query: reportQuery }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{
      path: '/pro/dashboard/sites/:id/search-console',
      component: ProGscReadError,
    }],
  })
  await router.push(currentQuery)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(() => h(ProGscReadError, { error }))
  app.use(router)
  app.mount(host)
  unmount = () => {
    app.unmount()
    host.remove()
  }
  return { host, router }
}

it('offers covered Search Console dates without changing the current report until clicked', async () => {
  const { host, router } = await mountReport(coverageError)
  expect(host.textContent).toContain('Search Console history is not available for the selected dates.')
  expect(host.querySelector('a')).toBeNull()
  expect(router.currentRoute.value.query).toEqual(reportQuery)

  sync.value = availableDates
  await nextTick()
  const link = host.querySelector('a')!
  expect(link.textContent).toContain('View available dates')
  expect(router.currentRoute.value.query).toEqual(reportQuery)

  const navigation = new Promise<void>(resolve => router.afterEach(() => resolve()))
  link.click()
  await navigation

  expect(router.currentRoute.value.query).toEqual({
    ...reportQuery,
    period: 'custom:2026-11-21:2026-11-25',
    compare: 'none',
  })
})

it.each([
  { ...availableDates, queryable: false },
  { ...availableDates, permissionLost: true },
  { ...availableDates, oldestDate: null },
  { ...availableDates, oldestDate: '2026-11-31' },
  { ...availableDates, oldestDate: '2026-11-26' },
])('withholds the action without readable calendar dates ($oldestDate, $newestDate)', async (status) => {
  sync.value = status
  const { host } = await mountReport(coverageError)

  expect(host.querySelector('a')).toBeNull()
})

it('withholds the action when the lifecycle read fails', async () => {
  sync.value = availableDates
  statusError.value = true
  const { host } = await mountReport(coverageError)

  expect(host.querySelector('a')).toBeNull()
})

it('does not offer the same selection again when it still cannot load', async () => {
  sync.value = availableDates
  const { host } = await mountReport(coverageError, {
    path: reportPath,
    query: { period: 'custom:2026-11-21:2026-11-25', compare: 'none' },
  })

  expect(host.querySelector('a')).toBeNull()
})

it('keeps a different conflict on the existing failure path', async () => {
  sync.value = availableDates
  const { host } = await mountReport(new GscdumpV1Error({
    code: 'invalid_request',
    status: 409,
    message: 'This report conflicts with another request.',
    details: {},
    retryable: false,
  }))

  expect(host.textContent).toContain('Search Console figures cannot be read right now')
  expect(host.querySelector('a')).toBeNull()
})

it('keeps Reconnect Search Console available for an authentication failure', async () => {
  sync.value = availableDates
  const { host, router } = await mountReport({ statusCode: 401, message: 'Unauthorized' })
  const link = host.querySelector('a')!

  expect(link.textContent).toContain('Reconnect Search Console')
  expect(link.getAttribute('href')).toBe(`/auth/integrations/gsc/connect?returnTo=${encodeURIComponent(router.currentRoute.value.fullPath)}`)
})
