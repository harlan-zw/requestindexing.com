import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { formatSiteHostSwitch, getLatestSiteHostSwitch } from '../../../../utils/site-host-switch'

export default defineProApiHandler({ site: { ability: 'read-data' } }, async ({ site: access }) => {
  const latest = await getLatestSiteHostSwitch(access.db, access.site.id)
  return { hostSwitch: latest ? formatSiteHostSwitch(latest) : null }
})
