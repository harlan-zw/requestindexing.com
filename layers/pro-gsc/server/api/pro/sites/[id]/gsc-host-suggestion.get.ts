import { probeCanonicalHostRedirect } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'

/**
 * Advisory probe for whether this Site's registered host permanently redirects
 * to its apex/`www.` sibling. Search Console data, sitemaps, and automatic
 * IndexNow sending are scoped to the exact registered host.
 */
export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ site: access }) => {
  const host = connectedSiteDomain(access.site)
  return { hostSuggestion: host ? await probeCanonicalHostRedirect(host) : null }
})
