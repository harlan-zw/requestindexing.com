import { useGscdumpClient } from '../utils/gscdump-client'
import { reconcileActiveSiteHostSwitches } from '../utils/site-host-switch'

export default defineTask({
  meta: {
    name: 'reconcile-site-host-switches',
    description: 'Advance pending coordinated apex <-> www. host switches and heal interrupted promotions',
  },
  async run() {
    const db = useDrizzle()
    const client = useGscdumpClient()
    return {
      result: await reconcileActiveSiteHostSwitches({ db, client }),
    }
  },
})
