import type { BingConsentConfirmOutcome } from '#layers/pro-gsc/shared/bing-consent'
import { completeBingConsentReturn, isBingConsentReturn } from '../utils/bing-consent-return'

/**
 * gscdump returns a partner Bing consent to Integrations with
 * `?bing=confirm&handoff=` (ADR-0049). This runs before the page mounts, so
 * the Bing card only ever sees the `?bing=` outcome it already handles.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server || !isBingConsentReturn(to.query))
    return
  const next = await completeBingConsentReturn(to, {
    replaceUrl: (url) => {
      // Only the page load from gscdump holds the handoff in the address bar.
      if (new URLSearchParams(window.location.search).has('handoff'))
        window.history.replaceState(window.history.state, '', url)
    },
    confirm: body => $fetch<BingConsentConfirmOutcome>('/api/pro/gsc/bing/confirm', { method: 'POST', body }),
  })
  return navigateTo(next, { replace: true })
})
