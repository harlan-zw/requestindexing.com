import { useGscdumpClient } from '../../../../utils/gscdump-client'
import { reconcileActiveSiteHostSwitches } from '../../../../utils/site-host-switch'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const db = useDrizzle(event)
  const client = useGscdumpClient()
  return await reconcileActiveSiteHostSwitches({ db, client })
})
