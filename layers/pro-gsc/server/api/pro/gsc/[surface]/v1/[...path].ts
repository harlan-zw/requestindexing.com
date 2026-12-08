// First-party same-origin proxy for gscdump v1 browser requests using neutral
// path segments (`site`, `search`, `live`, `overview`) so ad blockers and
// privacy extensions do not block dashboard data on `/partner/`, `/analytics/`,
// or `/diagnostics`.
import { createError, getRouterParam } from 'h3'
import { handleGscdumpV1BrowserProxy } from '#layers/pro-gsc/server/utils/gscdump-v1-proxy-handler'
import { fromBrowserGscdumpRoute } from '#layers/pro-gsc/shared/gscdump-browser-proxy-path'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

export default defineProApiHandler({}, async ({ event, db, caller }) => {
  const rawSurface = getRouterParam(event, 'surface')
  const rawPath = getRouterParam(event, 'path')
  const canonical = rawSurface && rawPath ? fromBrowserGscdumpRoute(rawSurface, rawPath) : null
  if (!canonical)
    throw createError({ statusCode: 404, statusMessage: 'not_found' })
  return handleGscdumpV1BrowserProxy({ event, db, caller, surface: canonical.surface, path: canonical.path })
})
