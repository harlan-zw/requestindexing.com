import { getQuery } from 'h3'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { readSearchConsoleProperties } from '#layers/pro-gsc/server/utils/search-console-properties'
import { matchSiteProperty } from '#layers/pro-gsc/shared/site-property'
import { readCallerGscdumpConnection } from '#layers/pro-saas/server/utils/caller-rows'
import { probeCanonicalHostRedirect } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { parseSiteUrlInput } from '#layers/pro-saas/shared/site-url'

/**
 * Connect-time advisory check for whether a selected Search Console host
 * permanently redirects (301/308) to its apex/www sibling or a migrated
 * Blogger custom domain. Only probes hosts covered by a verified Search
 * Console property in the caller's connected Google account.
 */
export default defineProApiHandler({ team: true }, async ({ event, team: ctx }) => {
  const raw = getQuery(event).host
  const host = typeof raw === 'string' ? raw.trim() : ''
  if (!host || host.length > 255)
    return { redirect: null }

  const parsed = parseSiteUrlInput(host)
  if (parsed._tag === 'Err')
    return { redirect: null }

  const dbUser = await readCallerGscdumpConnection(event, ctx.db, ctx.caller.user.id)
  const propertiesRead = await readSearchConsoleProperties(dbUser, useGscdumpClient, { refresh: false })
  if (matchSiteProperty(parsed, propertiesRead)._tag !== 'Matched')
    return { redirect: null }

  return { redirect: await probeCanonicalHostRedirect(parsed.domain, { timeoutMs: 2_500 }) }
})
