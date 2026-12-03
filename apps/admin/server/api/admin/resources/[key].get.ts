import type { AdminCtx } from '#layers/pro-saas/server/admin/admin-shell'
import { loadAdminRegistry, parseAdminListQuery } from '#layers/pro-saas/server/admin/registry'
import { requireAdminOrApiKey } from '../../../utils/admin'

// Lists one resource that a layer registered on the `admin:resources` hook,
// such as `pro-feedback`. The admin check runs before the registry loads or
// the database is read.
export default defineEventHandler(async (event) => {
  const principal = await requireAdminOrApiKey(event)
  const key = getRouterParam(event, 'key')
  const registry = await loadAdminRegistry(useNitroApp())
  const resource = key ? registry.getResource(key) : undefined
  if (!resource)
    throw createError({ statusCode: 404, message: `No admin resource named ${key}` })

  const query = parseAdminListQuery(getQuery(event), resource.perPage ?? 25)
  if (query._tag === 'Err')
    throw createError({ statusCode: 400, message: 'Choose a valid page, page size, search, or sort.', data: { issues: query.issues } })

  const ctx: AdminCtx = {
    event,
    db: useDrizzle(event) as unknown as AdminCtx['db'],
    user: principal._tag === 'Session'
      ? { id: String(principal.userId), email: principal.email }
      : { id: principal.actor, email: principal.actor },
  }
  if (resource.authorize && !(await resource.authorize(ctx)))
    throw createError({ statusCode: 403, message: 'Admin access required' })
  return resource.index(ctx, query.value)
})
