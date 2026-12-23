import type { AuthProviderId } from '../../shared/types/auth'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import { readonly, ref } from 'vue'

/** A provider page that never opens must not leave the sign-in page waiting. */
const OPENING_TIMEOUT_MS = 10_000

/** Names the provider whose sign-in page is opening, from the click until the visitor leaves or returns. */
export function useOpeningProvider() {
  const openingProvider = ref<AuthProviderId | null>(null)
  const { start, stop } = useTimeoutFn(() => {
    openingProvider.value = null
  }, OPENING_TIMEOUT_MS, { immediate: false })

  function markOpening(event: MouseEvent, provider: AuthProviderId) {
    // A modified click opens another tab or window, so this page stays as it is.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    openingProvider.value = provider
    start()
  }

  // Back from the provider restores this page from the bfcache as it was left.
  useEventListener('pageshow', (event) => {
    if (!event.persisted)
      return
    stop()
    openingProvider.value = null
  })

  return { openingProvider: readonly(openingProvider), markOpening }
}
