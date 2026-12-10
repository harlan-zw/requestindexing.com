import { getQuery } from 'h3'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { readSearchConsoleProperties } from '#layers/pro-gsc/server/utils/search-console-properties'
import { readCallerGscdumpConnection } from '#layers/pro-saas/server/utils/caller-rows'
import { probeCanonicalHost } from '#layers/pro-saas/server/utils/canonical-host-probe'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { pagePropertyCoversUrl } from '#layers/pro-saas/shared/page-task'
import { parseSiteUrlInput } from '#layers/pro-saas/shared/site-url'

/**
 * Connect-time advisory check for whether a selected Search Console host
 * permanently redirects (301/308) to its apex/www sibling or a migrated
 * Blogger custom domain. Only probes hosts whose exact HTTPS origin is covered
 * by a verified Search Console property in the caller's connected Google account.
 * `unknown: true` says no redirect was seen and none was ruled out: the
 * property list or the host could not be read, or no verified property covers
 * the host, so the check was skipped.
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
  if (propertiesRead._tag === 'Unavailable')
    return { redirect: null, unknown: true as const }
  const probeOriginUrl = `https://${parsed.domain}/`
  const covered = propertiesRead._tag === 'Loaded'
    && propertiesRead.properties.some(property =>
      property.permissionLevel !== 'siteUnverifiedUser'
      && pagePropertyCoversUrl(probeOriginUrl, property.siteUrl),
    )
  if (!covered)
    return { redirect: null, unknown: true as const }

  const probe = await probeCanonicalHost(parsed.domain, { timeoutMs: 2_500 })
  if (probe._tag === 'Unknown')
    return { redirect: null, unknown: true as const }
  return { redirect: probe._tag === 'Redirects' ? probe.redirect : null }
})
