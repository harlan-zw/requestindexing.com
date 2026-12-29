import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { readNotificationRolloutConfig } from '#layers/pro-saas/server/utils/notifications/rollout'
import { createGscdumpAlertContextReader, evaluateEnabledIndexingAlerts } from '../../utils/evaluate-indexing-alerts'

export default defineTask({
  meta: {
    name: 'indexing:evaluate-alerts',
    description: 'Evaluate enabled Request Indexing alert rules against gscdump data and stage into the delivery outbox',
  },
  async run() {
    const config = useRuntimeConfig()
    const db = useDrizzle()
    const client = useGscdumpClient()
    const report = await evaluateEnabledIndexingAlerts({
      db,
      now: new Date(),
      baseUrl: config.public.baseUrl,
      rollout: readNotificationRolloutConfig(config as unknown as Record<string, unknown>),
      readEvaluationContext: createGscdumpAlertContextReader(client),
    })
    return { result: report }
  },
})
