import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, reactive, ref, toValue } from 'vue'
// @ts-expect-error Vitest resolves the installed Nuxt runtime.
import { useAsyncData } from '#test/nuxt-async-data'

const state = vi.hoisted(() => ({
  app: {} as Record<string, any>,
  listSiteIndexingUrls: vi.fn(),
  inspectSiteUrls: vi.fn(),
}))

vi.mock('../../../../../node_modules/nuxt/dist/app/nuxt.mjs', () => ({
  useNuxtApp: () => state.app,
  tryUseNuxtApp: () => state.app,
  useRuntimeConfig: () => ({ public: {} }),
}))
vi.mock('../../../../../node_modules/nuxt/dist/app/components/client-only.mjs', () => ({
  clientOnlySymbol: Symbol.for('nuxt:client-only'),
}))
vi.mock('../../../../../node_modules/nuxt/dist/app/composables/ready.mjs', () => ({
  onNuxtReady: () => {},
}))
vi.mock('./useProGscdump', () => ({
  useProGscdump: () => ({
    listSiteIndexingUrls: state.listSiteIndexingUrls,
    inspectSiteUrls: state.inspectSiteUrls,
  }),
}))

const { useProGscdumpIndexingUrls, useProGscdumpInspectUrls } = await import('./useProGscdumpIndexing')

const scopes: ReturnType<typeof effectScope>[] = []

beforeEach(() => {
  vi.useFakeTimers()
  state.app = {
    payload: reactive({ data: {}, _errors: {}, state: {}, serverRendered: false }),
    static: { data: {} },
    _asyncData: {},
    _asyncDataPromises: {},
    _scope: effectScope(),
    isHydrating: false,
    hook: () => () => {},
    hooks: { callHook: async () => {}, hook: () => () => {} },
    runWithContext: <T>(run: () => T): T => run(),
  }
  vi.stubGlobal('__rosterServer', false)
  vi.stubGlobal('__rosterClient', true)
  Object.assign(globalThis, { useAsyncData, computed, toValue })
  state.listSiteIndexingUrls.mockReset().mockResolvedValue({ urls: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } })
  state.inspectSiteUrls.mockReset().mockResolvedValue({
    siteId: 's_clinic',
    rateLimit: { reserved: 1, remaining: 1799, limit: 1800 },
    results: [{ url: 'https://clinic-example.org/discussion-topic' }],
    errors: [],
    skipped: [],
  })
})

afterEach(() => {
  for (const scope of scopes.splice(0))
    scope.stop()
  state.app._scope.stop()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('useProGscdumpIndexingUrls', () => {
  it('debounces rapid search input changes before calling listSiteIndexingUrls', async () => {
    const search = ref<string | undefined>(undefined)
    const scope = effectScope()
    scopes.push(scope)

    scope.run(() => {
      useProGscdumpIndexingUrls('s_clinic', () => ({ limit: 25, offset: 0, search: search.value }))
    })
    await flush()
    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    state.listSiteIndexingUrls.mockClear()

    search.value = 'd'
    await flush()
    await vi.advanceTimersByTimeAsync(100)
    search.value = 'di'
    await flush()
    await vi.advanceTimersByTimeAsync(100)
    search.value = 'dis'
    await flush()
    await vi.advanceTimersByTimeAsync(100)
    search.value = 'disc'
    await flush()

    expect(state.listSiteIndexingUrls).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300)
    await flush()

    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    expect(state.listSiteIndexingUrls).toHaveBeenCalledWith(
      { params: { siteId: 's_clinic' }, query: { limit: 25, offset: 0, search: 'disc' } },
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('resets immediately when the search filter is cleared', async () => {
    const search = ref<string | undefined>('discussion')
    const scope = effectScope()
    scopes.push(scope)

    scope.run(() => {
      useProGscdumpIndexingUrls('s_clinic', () => ({ limit: 25, offset: 0, search: search.value }))
    })
    await flush()
    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    state.listSiteIndexingUrls.mockClear()

    search.value = ''
    await flush()

    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    expect(state.listSiteIndexingUrls).toHaveBeenCalledWith(
      { params: { siteId: 's_clinic' }, query: { limit: 25, offset: 0 } },
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('aborts an in-flight search request when a newer search supersedes it', async () => {
    let firstSignal: AbortSignal | undefined
    state.listSiteIndexingUrls.mockImplementationOnce((_input: unknown, _silent: boolean, opts?: { signal?: AbortSignal }) => {
      firstSignal = opts?.signal
      return new Promise(() => {})
    })
    const search = ref<string | undefined>('disc')
    const scope = effectScope()
    scopes.push(scope)

    scope.run(() => {
      useProGscdumpIndexingUrls('s_clinic', () => ({ limit: 25, offset: 0, search: search.value }))
    })
    await flush()
    expect(firstSignal).toBeInstanceOf(AbortSignal)
    expect(firstSignal?.aborted).toBe(false)

    search.value = 'discussion'
    await flush()
    await vi.advanceTimersByTimeAsync(300)
    await flush()

    expect(firstSignal?.aborted).toBe(true)
  })

  it('does not fire a phantom fetch for the previous search when offset resets with searchDebounceMs: 0', async () => {
    const params = ref<{ limit: number, offset: number, search?: string }>({ limit: 25, offset: 25, search: 'old' })
    const scope = effectScope()
    scopes.push(scope)

    scope.run(() => {
      useProGscdumpIndexingUrls('s_clinic', params, { searchDebounceMs: 0 })
    })
    await flush()
    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    state.listSiteIndexingUrls.mockClear()

    params.value = { limit: 25, offset: 0, search: 'new' }
    await flush()

    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    expect(state.listSiteIndexingUrls).toHaveBeenCalledWith(
      { params: { siteId: 's_clinic' }, query: { limit: 25, offset: 0, search: 'new' } },
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('does not fire a phantom fetch for the previous search when clearing search alongside an offset reset', async () => {
    const params = ref<{ limit: number, offset: number, search?: string }>({ limit: 25, offset: 25, search: 'old' })
    const scope = effectScope()
    scopes.push(scope)

    scope.run(() => {
      useProGscdumpIndexingUrls('s_clinic', params)
    })
    await flush()
    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    state.listSiteIndexingUrls.mockClear()

    params.value = { limit: 25, offset: 0, search: '' }
    await flush()

    expect(state.listSiteIndexingUrls).toHaveBeenCalledTimes(1)
    expect(state.listSiteIndexingUrls).toHaveBeenCalledWith(
      { params: { siteId: 's_clinic' }, query: { limit: 25, offset: 0 } },
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })
})

describe('useProGscdumpInspectUrls', () => {
  it('trims outer whitespace before sending a live inspect request', async () => {
    const inspect = useProGscdumpInspectUrls()
    await inspect('s_clinic', ['  https://clinic-example.org/discussion-topic  '])
    expect(state.inspectSiteUrls).toHaveBeenCalledWith(
      { params: { siteId: 's_clinic' }, body: { urls: ['https://clinic-example.org/discussion-topic'] } },
      true,
    )
  })

  it.each([
    'https://clinic-example.org/discussion topic',
    'https://clinic-example.org/discussion\ttopic',
    'https://clinic-example.org/discussion\ntopic',
    'not-a-url',
    '   ',
  ])('rejects %j before sending a live inspect request', async (badUrl) => {
    const inspect = useProGscdumpInspectUrls()
    await expect(inspect('s_clinic', [badUrl])).rejects.toThrow()
    expect(state.inspectSiteUrls).not.toHaveBeenCalled()
  })
})
