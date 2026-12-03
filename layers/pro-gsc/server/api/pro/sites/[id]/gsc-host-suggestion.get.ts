import { probeCanonicalHostRedirect } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

/**
 * Advisory probe for whether this Site's registered host permanently redirects
 * to its apex/`www.` sibling. Search Console data, sitemaps, and automatic
 * IndexNow sending are scoped to the exact registered host.
 */
export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ site: access }) => {
  const host = access.site.domain ?? access.site.property
  return { hostSuggestion: await probeCanonicalHostRedirect(host) }
})
