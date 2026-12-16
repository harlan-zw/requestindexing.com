import type { ShallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { computed, effectScope, inject, nextTick, ref, shallowRef, toValue, watch } from 'vue'
import { useProSiteInjection } from './useProSiteInjection'

interface MockAsyncEntry<T> {
  data: ShallowRef<T | undefined>
  status: ShallowRef<string>
  running: boolean
}

/**
 * Mirrors Nuxt 4's `useAsyncData` reactive-key + `immediate: false` behavior
 * (`node_modules/nuxt/dist/app/composables/asyncData.mjs` lines 157-188):
 * when `immediate` is false and the reactive key changes from an unexecuted
 * entry, the sync key watcher sets `keyChanging = true` and skips `execute()`,
 * while the `watch` option sees `keyChanging` and also skips execution.
 */
function createNuxt4UseAsyncDataMock() {
  return function useAsyncData<T>(
    keyOrGetter: string | (() => string),
    handler: () => Promise<T>,
    opts: { immediate?: boolean, watch?: unknown[] } = {},
  ) {
    const immediate = opts.immediate ?? true
    const key = typeof keyOrGetter === 'function' ? computed(keyOrGetter) : ref(keyOrGetter)
    const entries = new Map<string, MockAsyncEntry<T>>()

    const ensure = (k: string): MockAsyncEntry<T> => {
      let entry = entries.get(k)
      if (!entry) {
        entry = { data: shallowRef<T | undefined>(undefined), status: shallowRef('idle'), running: false }
        entries.set(k, entry)
      }
      return entry
    }

    const execute = async (k: string) => {
      const entry = ensure(k)
      entry.status.value = 'pending'
      entry.running = true
      try {
        entry.data.value = await handler()
        entry.status.value = 'success'
      }
      catch {
        entry.status.value = 'error'
      }
      finally {
        entry.running = false
      }
    }

    ensure(key.value)
    if (immediate)
      void execute(key.value)

    let keyChanging = false
    if (typeof keyOrGetter === 'function') {
      watch(key, (newKey, oldKey) => {
        if (newKey !== oldKey) {
          keyChanging = true
          const oldEntry = entries.get(oldKey)
          const hadData = oldEntry?.data.value !== undefined
          const wasRunning = oldEntry?.running ?? false
          ensure(newKey)
          if (immediate || hadData || wasRunning)
            void execute(newKey)
        }
      }, { flush: 'sync' })
    }

    if (opts.watch) {
      watch(opts.watch as Parameters<typeof watch>[0], () => {
        if (keyChanging)
          return
        void execute(key.value)
      })
    }

    if (typeof keyOrGetter === 'function') {
      watch(key, () => {
        keyChanging = false
      }, { flush: 'post' })
    }

    return {
      data: computed(() => ensure(key.value).data.value),
      status: computed(() => ensure(key.value).status.value),
      refresh: () => execute(key.value),
    }
  }
}

describe('useProSiteInjection reactive key transition', () => {
  it('fetches the Site when siteId transitions from empty to a route id under Nuxt 4 reactive-key semantics', async () => {
    const proFetch = vi.fn(async (url: string) => {
      if (url === '/api/pro/sites/s_p13tz67a') {
        return {
          site: {
            id: 'site-uuid',
            publicId: 's_p13tz67a',
            url: 'https://petalandleafphotography.com.au',
            gscdumpSiteId: 's_QyYPoGVVeFBNkg',
          },
        }
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    Object.assign(globalThis, {
      computed,
      inject,
      ref,
      toValue,
      useProFetch: () => proFetch,
      useAsyncData: createNuxt4UseAsyncDataMock(),
    })

    const siteId = ref('')
    const scope = effectScope()
    const state = scope.run(() => useProSiteInjection(siteId))!

    await nextTick()
    expect(proFetch).not.toHaveBeenCalled()
    expect(state.site.value).toBeNull()

    siteId.value = 's_p13tz67a'
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(proFetch).toHaveBeenCalledWith('/api/pro/sites/s_p13tz67a')
    expect(state.site.value?.gscdumpSiteId).toBe('s_QyYPoGVVeFBNkg')
    scope.stop()
  })

  it('does not overwrite the layout SiteLookup key with null when the layout owns the Site', async () => {
    const proFetch = vi.fn(async () => {
      throw new Error('useProSiteInjection should not fetch while layout owns the Site')
    })

    // Share one Nuxt asyncData cache between the layout and `useProSiteInjection`,
    // just as Nuxt's `nuxtApp._asyncData` does in production.
    const sharedEntries = new Map<string, MockAsyncEntry<unknown>>()
    const useSharedAsyncData = <T>(
      keyOrGetter: string | (() => string),
      handler: () => Promise<T>,
      opts: { immediate?: boolean, watch?: unknown[] } = {},
    ) => {
      const immediate = opts.immediate ?? true
      const key = typeof keyOrGetter === 'function' ? computed(keyOrGetter) : ref(keyOrGetter)
      const ensure = (k: string): MockAsyncEntry<T> => {
        let entry = sharedEntries.get(k) as MockAsyncEntry<T> | undefined
        if (!entry) {
          entry = { data: shallowRef<T | undefined>(undefined), status: shallowRef('idle'), running: false }
          sharedEntries.set(k, entry)
        }
        return entry
      }
      const execute = async (k: string) => {
        const entry = ensure(k)
        entry.status.value = 'pending'
        entry.running = true
        try {
          entry.data.value = await handler()
          entry.status.value = 'success'
        }
        finally {
          entry.running = false
        }
      }
      ensure(key.value)
      if (immediate)
        void execute(key.value)
      return {
        data: computed(() => ensure(key.value).data.value),
        status: computed(() => ensure(key.value).status.value),
        refresh: () => execute(key.value),
      }
    }

    const layoutSite = ref<{ id: string, publicId: string, gscdumpSiteId: string } | null>(null)
    const layoutStatus = ref('pending')
    const layoutEntry: MockAsyncEntry<unknown> = {
      data: shallowRef({
        _tag: 'Found',
        site: { id: 'site-uuid', publicId: 's_p13tz67a', gscdumpSiteId: 's_QyYPoGVVeFBNkg' },
      }),
      status: shallowRef('pending'),
      running: true,
    }
    sharedEntries.set('pro-saas:site:s_p13tz67a', layoutEntry)

    Object.assign(globalThis, {
      computed,
      inject: (key: string) => {
        if (key === 'site')
          return layoutSite
        if (key === 'siteStatus')
          return layoutStatus
        return undefined
      },
      ref,
      toValue,
      useProFetch: () => proFetch,
      useAsyncData: useSharedAsyncData,
    })

    const scope = effectScope()
    scope.run(() => useProSiteInjection(ref('s_p13tz67a')))!

    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(sharedEntries.get('pro-saas:site:s_p13tz67a')?.data.value).toEqual({
      _tag: 'Found',
      site: { id: 'site-uuid', publicId: 's_p13tz67a', gscdumpSiteId: 's_QyYPoGVVeFBNkg' },
    })
    expect(proFetch).not.toHaveBeenCalled()
    scope.stop()
  })
})
