import { probeIndexNowHostHints } from '#layers/indexing/server/utils/indexnow-host-probe'
import { detectUnsupportedIndexNowHost } from '#layers/indexing/shared/indexnow-onboarding'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'

/**
 * Advisory platform hint for IndexNow setup (custom-domain Wix/Canva/Blogger
 * or WordPress SEO plugins that may already manage an IndexNow key).
 */
export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ site: access }) => {
  const host = connectedSiteDomain(access.site)
  if (!host || detectUnsupportedIndexNowHost(host))
    return { hint: null }
  return { hint: await probeIndexNowHostHints(host) }
})
