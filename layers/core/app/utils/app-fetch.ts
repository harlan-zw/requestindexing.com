import type { TypedFetch } from 'nuxt/app'
import { $fetch } from '#imports'

/** Resolve Nuxt's current runtime fetch client for app code. */
export function getAppFetch(): TypedFetch {
  // Nuxt seeds `globalThis.$fetch` on the server, and test seams stub it, so
  // the global wins when present. Nuxt 5 client bundles never receive it, so
  // the generated fetch client from `#imports` is the fallback there.
  return (globalThis.$fetch ?? $fetch) as TypedFetch
}
