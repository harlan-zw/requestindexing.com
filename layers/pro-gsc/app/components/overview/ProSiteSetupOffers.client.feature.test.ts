import { resolveProShellCopy } from '@nuxtseo/pro-shell/shared/copy'
import { selectSetupOffers } from '@nuxtseo/pro-shell/shared/setup-offers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, toValue, watch } from 'vue'
import { PRO_SHELL_COPY_OVERRIDES } from '#layers/pro-saas/app/pro-shell'
import SiteSetupOffers from './ProSiteSetupOffers.vue'

const engine = vi.hoisted(() => ({ indexNow: vi.fn(), watched: vi.fn(), openFeedback: vi.fn(), canWrite: true }))
const client = {
  getSiteIndexNowConnection: ({ params }: { params: { siteId: string } }) => engine.indexNow(params.siteId),
  listSiteWatchedUrls: ({ params }: { params: { siteId: string } }) => engine.watched(params.siteId),
}

vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (_key: unknown, siteId: () => string | undefined, fn: (id: string, gscdump: typeof client) => Promise<unknown>) => {
    const data = ref<unknown>(null)
    const error = ref<unknown>(null)
    const status = ref('idle')
    watch(() => toValue(siteId), async (id) => {
      error.value = null
      if (!id) {
        data.value = null
        status.value = 'success'
        return
      }
      status.value = 'pending'
      await fn(id, client).then((value) => {
        data.value = value
        status.value = 'success'
      }, (failure: unknown) => {
        error.value = failure
        status.value = 'error'
      })
    }, { immediate: true })
    return { data, error, status }
  },
}))
vi.mock('#layers/pro-saas/app/composables/useProFeedback', () => ({
  useProFeedback: () => ({ open: engine.openFeedback }),
}))
vi.mock('@nuxtseo/pro-shell/app/composables/useProShellCopy', () => ({
  useProShellCopy: () => resolveProShellCopy(PRO_SHELL_COPY_OVERRIDES),
}))
vi.mock('@nuxtseo/pro-shell/app/composables/useProShellSetupDismissals', () => ({
  useProShellSetupDismissals: () => ({ dismissedKeys: ref(new Set<string>()), dismiss: vi.fn() }),
}))
vi.mock('@nuxtseo/pro-shell/app/components/ProShellSetupOffers.vue', () => ({
  default: defineComponent({
    props: ['offers', 'dismissed', 'loading'],
    emits: ['dismiss', 'run'],
    setup: (props, { emit }) => () => props.loading
      ? h('p', { 'data-loading': true })
      : h('nav', selectSetupOffers(props.offers, props.dismissed).map(offer =>
          offer.action._tag === 'Run'
            ? h('button', { 'type': 'button', 'data-offer': offer.key, 'onClick': () => emit('run', offer) }, offer.title)
            : h('a', { 'data-offer': offer.key, 'href': offer.action.to }, offer.title))),
  }),
}))

Object.assign(globalThis, {
  computed,
  ref,
  useCaller: () => ({ caller: ref({ currentTeamId: 1 }), isAdmin: ref(false) }),
  useTeamPolicy: () => ({ can: () => engine.canWrite }),
})

const apps: ReturnType<typeof createApp>[] = []
async function mount(props: { siteId: string, gscdumpSiteId: string | null }) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ setup: () => () => h(SiteSetupOffers, props) })
  app.mount(host)
  apps.push(app)
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
    await nextTick()
  }
  return host
}

const INDEXNOW_PENDING = { _tag: 'disconnected', host: 'example.com' }
const INDEXNOW_VERIFIED = { _tag: 'connected', host: 'example.com', keyLocation: 'https://example.com/k.txt', verifiedAt: '2026-10-20T00:00:00.000Z', automaticSending: { _tag: 'off' } }
const WATCHING_NONE = { watched: [], limit: 50, cadenceDays: 7, meta: { siteUrl: 'sc-domain:example.com' } }
const WATCHING_ONE = { ...WATCHING_NONE, watched: [{ url: 'https://example.com/' }] }

function setupOffers(host: HTMLElement) {
  return [...host.querySelectorAll('[data-offer]')].map(el => [el.getAttribute('data-offer'), el.getAttribute('href') ?? 'run'])
}

beforeEach(() => {
  engine.canWrite = true
  engine.indexNow.mockReset()
  engine.watched.mockReset()
  engine.openFeedback.mockReset()
})
afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  document.body.innerHTML = ''
})

describe('site overview setup offers', () => {
  it('shows Site offers before Beta feedback and opens feedback with improvement intent', async () => {
    engine.indexNow.mockResolvedValue({ _tag: 'disconnected', host: 'a.example' })
    engine.watched.mockResolvedValue({ watched: [], limit: 50, cadenceDays: 7, meta: { siteUrl: 'sc-domain:a.example' } })
    const host = await mount({ siteId: 'site_a', gscdumpSiteId: 's_engine_a' })
    const keys = [...host.querySelectorAll('[data-offer]')].map(el => el.getAttribute('data-offer'))
    expect(keys).toEqual(['indexnow', 'watched-urls', 'beta-feedback'])

    host.querySelector<HTMLButtonElement>('button[data-offer="beta-feedback"]')!.click()
    expect(engine.openFeedback).toHaveBeenCalledWith({ intent: 'improvement' })
  })

  it('suppresses the IndexNow setup offer for a blogspot.com host', async () => {
    engine.indexNow.mockResolvedValue({ _tag: 'disconnected', host: 'demo.blogspot.com' })
    engine.watched.mockResolvedValue({ watched: [], limit: 50, cadenceDays: 7, meta: { siteUrl: 'https://demo.blogspot.com/' } })
    const host = await mount({ siteId: 'site_blog', gscdumpSiteId: 's_engine_blog' })
    const keys = [...host.querySelectorAll('[data-offer]')].map(el => el.getAttribute('data-offer'))
    expect(keys).toEqual(['watched-urls', 'beta-feedback'])
  })

  it('still shows the Beta feedback CTA when the Site is not linked yet', async () => {
    const host = await mount({ siteId: 'site_a', gscdumpSiteId: null })
    const keys = [...host.querySelectorAll('[data-offer]')].map(el => el.getAttribute('data-offer'))
    expect(keys).toEqual(['beta-feedback'])
  })

  it('reads by the gscdump id and links by the app id', async () => {
    engine.indexNow.mockResolvedValue(INDEXNOW_PENDING)
    engine.watched.mockResolvedValue(WATCHING_NONE)
    const host = await mount({ siteId: 's_app', gscdumpSiteId: 's_engine' })
    expect(engine.indexNow).toHaveBeenCalledWith('s_engine')
    expect(engine.watched).toHaveBeenCalledWith('s_engine')
    expect(setupOffers(host)).toEqual([
      ['indexnow', '/pro/dashboard/sites/s_app/indexing/indexnow'],
      ['watched-urls', '/pro/dashboard/sites/s_app/indexing/watched'],
      ['beta-feedback', 'run'],
    ])
  })

  it.each([
    ['IndexNow is verified', INDEXNOW_VERIFIED, WATCHING_NONE, ['watched-urls', 'beta-feedback']],
    ['the Site watches a URL', INDEXNOW_PENDING, WATCHING_ONE, ['indexnow', 'beta-feedback']],
    ['both are set up', INDEXNOW_VERIFIED, WATCHING_ONE, ['beta-feedback']],
  ])('drops each Site offer once it is set up: %s', async (_case, indexNow, watched, keys) => {
    engine.indexNow.mockResolvedValue(indexNow)
    engine.watched.mockResolvedValue(watched)
    const host = await mount({ siteId: 's_app', gscdumpSiteId: 's_engine' })
    expect(setupOffers(host).map(([key]) => key)).toEqual(keys)
  })

  it('hides only the offer whose read failed, and reads nothing for a Team viewer', async () => {
    engine.indexNow.mockRejectedValue(new Error('engine down'))
    engine.watched.mockResolvedValue(WATCHING_NONE)
    const failed = await mount({ siteId: 's_app', gscdumpSiteId: 's_engine' })
    expect(setupOffers(failed).map(([key]) => key)).toEqual(['watched-urls', 'beta-feedback'])

    engine.canWrite = false
    engine.indexNow.mockClear()
    engine.watched.mockClear()
    const viewer = await mount({ siteId: 's_app', gscdumpSiteId: 's_engine' })
    expect(engine.indexNow).not.toHaveBeenCalled()
    expect(engine.watched).not.toHaveBeenCalled()
    expect(setupOffers(viewer)).toEqual([['beta-feedback', 'run']])
  })
})
