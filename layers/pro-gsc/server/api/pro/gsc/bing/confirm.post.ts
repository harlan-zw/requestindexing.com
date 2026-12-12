// Finish a partner Bing consent in the browser that started it (gscdump
// ADR-0049). gscdump returns the browser to Integrations with a one-time
// handoff, and the browser posts it here with the attempt id from the same
// URL. The verifier comes from server-side storage for this session, so a consent link
// forwarded to someone else cannot finish here.
//
// A route of its own, not the browser proxy: the verifier never reaches the
// browser, so the browser cannot send the confirm body itself.
import type { BingConsentConfirmOutcome } from '#layers/pro-gsc/shared/bing-consent'
import { eq } from 'drizzle-orm'
import { createError } from 'h3'
import { logWarn } from '~~/shared/logging'
import { readProFeatureFlags } from '#layers/pro-features/shared/manifest'
import { takeBingBrowserVerifier } from '#layers/pro-gsc/server/utils/bing-browser-binding'
import { assertGscdumpBrowserUnsafeMethodOrigin } from '#layers/pro-gsc/server/utils/gscdump-browser-origin'
import { createGscdumpPublicV1Client } from '#layers/pro-gsc/server/utils/gscdump-origin'
import { requireGscdumpV1SiteAccess } from '#layers/pro-gsc/server/utils/gscdump-v1-proxy-handler'
import { BING_CONSENT_CONFIRM_FAILED, BING_CONSENT_UNCONFIRMED, bingConsentConfirmOutcome, bingConsentConfirmRequestSchema } from '#layers/pro-gsc/shared/bing-consent'
import { users } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

export default defineProApiHandler({ body: bingConsentConfirmRequestSchema }, async ({ event, db, caller, body }): Promise<BingConsentConfirmOutcome> => {
  // The same flag that gates the start. A surface that is not shipped has no route.
  if (readProFeatureFlags(useRuntimeConfig().public).bing !== true)
    throw createError({ statusCode: 404, statusMessage: 'not_found' })
  assertGscdumpBrowserUnsafeMethodOrigin(event)

  // Read and clear first: a verifier confirms once, whatever happens next.
  const taken = await takeBingBrowserVerifier(event, body.attempt, db)
  if (!taken)
    return BING_CONSENT_UNCONFIRMED

  // The start sent the caller's own key, and gscdump confirms only for the
  // credential that holds the Site. Recheck write access: it may have changed
  // since the start.
  const credential = await db.select({ apiKey: users.gscdumpApiKey }).from(users).where(eq(users.userId, caller.user.id)).get()
  if (!credential?.apiKey)
    return BING_CONSENT_CONFIRM_FAILED
  await requireGscdumpV1SiteAccess({ db, caller, siteId: taken.siteId, requiresWrite: true })

  // One attempt: the handoff is single use, so a retry can only fail.
  const gscdump = createGscdumpPublicV1Client(event, { attempts: 1, credential: credential.apiKey })
  return gscdump.confirmSiteBingAuthorization({
    params: { siteId: taken.siteId },
    body: { handoff: body.handoff, browserVerifier: taken.verifier, reportAccountMismatch: true },
  })
    .then(response => bingConsentConfirmOutcome(response.data))
    .catch((error: unknown) => {
      logWarn('gscdump.bing_consent.confirm_failed', error, { gscdumpSiteId: taken.siteId })
      return BING_CONSENT_CONFIRM_FAILED
    })
})
