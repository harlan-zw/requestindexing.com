import { probeIndexNowHostHints, resolveIndexNowHostHint } from '#layers/indexing/server/utils/indexnow-host-probe'
import { detectUnsupportedIndexNowHost } from '#layers/indexing/shared/indexnow-onboarding'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { assertLocalRegisteredGscSiteScope } from '#layers/pro-gsc/server/utils/registered-site-scope'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'

/**
 * Advisory platform hint for IndexNow setup (custom-domain Wix/Canva/Blogger/Shopify/Squarespace
 * or WordPress, with any SEO plugin that may already manage an IndexNow key).
 * When the homepage gives no answer, the Site's sitemap URLs can still show
 * WordPress.
 */
export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ db, site: access }) => {
  const host = connectedSiteDomain(access.site)
  if (!host || detectUnsupportedIndexNowHost(host))
    return { hint: null }
  const gscdumpSiteId = access.site.gscdumpSiteId
  const client = useGscdumpClient()
  const readSitemapPaths = gscdumpSiteId
    ? async () => {
      await assertLocalRegisteredGscSiteScope(db, access.site.id, gscdumpSiteId, id => client.getRegisteredHostIdentity(id))
      const data = await client.getSitemaps(gscdumpSiteId)
      return data.sitemaps.map(sitemap => sitemap.path)
    }
    : null
  return { hint: await resolveIndexNowHostHint({ probe: () => probeIndexNowHostHints(host), readSitemapPaths }) }
})
