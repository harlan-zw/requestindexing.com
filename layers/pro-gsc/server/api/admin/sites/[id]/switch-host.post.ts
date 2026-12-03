import { eq, or } from 'drizzle-orm'
import { z } from 'zod'
import { sites } from '#layers/pro-saas/server/database'
import { useGscdumpClient } from '../../../../utils/gscdump-client'
import {
  abortSiteHostSwitch,
  advanceSiteHostSwitch,
  beginSiteHostSwitch,
  formatSiteHostSwitch,
  getActiveSiteHostSwitch,
} from '../../../../utils/site-host-switch'

const bodySchema = z.object({
  targetHost: z.string().min(1).optional(),
  action: z.enum(['start', 'advance', 'abort']).optional(),
})

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const siteParam = getRouterParam(event, 'id')?.trim() ?? ''
  if (!siteParam)
    throw createError({ statusCode: 400, message: 'Site identifier required.' })

  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success)
    throw createError({ statusCode: 400, message: 'Invalid host switch request body.' })

  const db = useDrizzle(event)
  const site = await db.select({ id: sites.id })
    .from(sites)
    .where(or(eq(sites.id, siteParam), eq(sites.publicId, siteParam)))
    .get()
  if (!site)
    throw createError({ statusCode: 404, message: 'Site not found.' })

  const client = useGscdumpClient()
  const action = parsed.data.action ?? 'start'

  if (action === 'abort') {
    const aborted = await abortSiteHostSwitch({ db, client, siteId: site.id })
    if (aborted._tag === 'Err')
      throw createError({ statusCode: aborted.statusCode, message: aborted.message, data: { reason: aborted.reason } })
    return { hostSwitch: formatSiteHostSwitch(aborted.hostSwitch) }
  }

  if (action === 'advance') {
    const active = await getActiveSiteHostSwitch(db, site.id)
    if (!active)
      throw createError({ statusCode: 404, message: 'No active host switch found for this Site.' })
    const advanced = await advanceSiteHostSwitch({ db, client, switchRow: active })
    return { outcome: advanced._tag, hostSwitch: formatSiteHostSwitch(advanced.hostSwitch) }
  }

  if (!parsed.data.targetHost)
    throw createError({ statusCode: 400, message: 'targetHost is required to start a host switch.' })

  const started = await beginSiteHostSwitch({
    db,
    client,
    siteId: site.id,
    targetHost: parsed.data.targetHost,
  })
  if (started._tag === 'Err')
    throw createError({ statusCode: started.statusCode, message: started.message, data: { reason: started.reason } })

  return {
    alreadyActive: started.alreadyActive,
    hostSwitch: formatSiteHostSwitch(started.hostSwitch),
  }
})
