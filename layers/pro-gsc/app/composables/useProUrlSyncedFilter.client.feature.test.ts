import { expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useProUrlSyncedFilter } from './useProUrlSyncedFilter'

const navigateTo = vi.fn()
const route = {
  fullPath: '/report?country=usa&device=MOBILE&searchType=web#results',
  query: { country: 'usa', device: 'MOBILE', searchType: 'web' },
  hash: '#results',
}

vi.mock('nuxt/app', () => ({
  navigateTo: (...args: unknown[]) => navigateTo(...args),
  useRoute: () => route,
  useState: (_key: string, initial: () => unknown) => ref(initial()),
  useCookie: (_key: string, options?: { default?: () => unknown }) => ref(options?.default?.()),
}))

it('clears Country and Device in one navigation and keeps the other report scope', async () => {
  const scope = effectScope()
  const filters = scope.run(() => ({
    country: useProUrlSyncedFilter('country', 'pro:country', ''),
    device: useProUrlSyncedFilter('device', 'pro:device', ''),
  }))!
  try {
    filters.country.value = ''
    filters.device.value = ''
    await nextTick()
    await nextTick()

    expect(navigateTo).toHaveBeenCalledExactlyOnceWith({
      query: { country: undefined, device: undefined, searchType: 'web' },
      hash: '#results',
    }, { replace: true })
  }
  finally {
    scope.stop()
  }
})
