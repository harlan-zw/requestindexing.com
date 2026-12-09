import { getQuery } from 'h3'
import { probeCanonicalHostRedirect } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

/**
 * Connect-time advisory check for whether a selected Search Console host
 * permanently redirects (301/308) to its apex/www sibling or a migrated
 * Blogger custom domain.
 */
export default defineProApiHandler({ team: true }, async ({ event }) => {
  const raw = getQuery(event).host
  const host = typeof raw === 'string' ? raw.trim() : ''
  if (!host || host.length > 255)
    return { redirect: null }
  return { redirect: await probeCanonicalHostRedirect(host, { timeoutMs: 2_500 }) }
})
