import { z } from 'zod'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { useGscdumpClient } from '../../../../utils/gscdump-client'
import { beginSiteHostSwitch, formatSiteHostSwitch } from '../../../../utils/site-host-switch'

const bodySchema = z.object({
  targetHost: z.string().min(1),
})

export default defineProApiHandler({ site: { ability: 'manage-sites' } }, async ({ event, site: access }) => {
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success)
    throw createError({ statusCode: 400, message: 'targetHost is required.' })

  const client = useGscdumpClient()
  const outcome = await beginSiteHostSwitch({
    db: access.db,
    client,
    siteId: access.site.id,
    targetHost: parsed.data.targetHost,
  })
  if (outcome._tag === 'Err')
    throw createError({ statusCode: outcome.statusCode, message: outcome.message, data: { reason: outcome.reason } })

  return { hostSwitch: formatSiteHostSwitch(outcome.hostSwitch) }
})
