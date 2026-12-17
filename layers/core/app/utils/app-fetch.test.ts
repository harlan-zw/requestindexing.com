import { describe, expect, it } from 'vitest'
import { getAppFetch } from './app-fetch'

describe('getAppFetch', () => {
  // Nuxt 5 client bundles never assign `globalThis.$fetch`, so the app fetch
  // must come from the Nuxt-provided import, not the global.
  it('resolves a callable fetch client without a global $fetch', () => {
    const fetch = getAppFetch()

    expect(typeof fetch).toBe('function')
    expect(typeof fetch.create).toBe('function')
  })
})
