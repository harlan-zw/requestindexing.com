// Legacy same-origin proxy route for the gscdump v1 HTTP API. New browser
// requests use `/api/pro/gsc/[surface]/v1/[...path]` to avoid ad-blocker
// trigger segments; this route stays mounted for SSR seeds and open tabs.
import { createError, getRouterParam } from 'h3'
import { handleGscdumpV1BrowserProxy } from '#layers/pro-gsc/server/utils/gscdump-v1-proxy-handler'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'

export default defineProApiHandler({}, async ({ event, db, caller }) => {
  const surface = getRouterParam(event, 'surface')
  const path = getRouterParam(event, 'path')
  if (!surface || !path)
    throw createError({ statusCode: 404, statusMessage: 'not_found' })
  return handleGscdumpV1BrowserProxy({ event, db, caller, surface, path })
})
