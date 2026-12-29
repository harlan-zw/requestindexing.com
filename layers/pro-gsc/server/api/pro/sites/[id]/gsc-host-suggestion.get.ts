import type { CanonicalHostSuggestion, SiteMoveProbeOutcome } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { probeSiteMoveRedirect } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { connectedSiteDomain } from '#layers/pro-saas/shared/site-url'

const BLOGGER_HOST_RE = /\.blogspot\.[a-z.]{2,}$/i

/**
 * Advisory probe for whether this Site's registered host permanently redirects
 * to its apex/`www.` sibling or permanently moved to another domain. Search
 * Console data, sitemaps, and automatic IndexNow sending are scoped to the
 * exact registered host.
 */
export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ site: access }) => {
  const host = connectedSiteDomain(access.site)
  if (!host)
    return { hostSuggestion: null, siteMove: null }

  const outcome: SiteMoveProbeOutcome = await probeSiteMoveRedirect(host)
  const hostSuggestion: CanonicalHostSuggestion | null = outcome._tag === 'CanonicalRedirect'
    ? { _tag: 'host-redirects', from: outcome.from, to: outcome.to }
    : outcome._tag === 'DomainMoved' && BLOGGER_HOST_RE.test(outcome.from)
      ? { _tag: 'host-redirects', from: outcome.from, to: outcome.to }
      : null

  const siteMove = outcome._tag === 'CanonicalRedirect' || outcome._tag === 'DomainMoved'
    ? outcome
    : null

  return { hostSuggestion, siteMove }
})
