import { readNotificationRolloutConfig } from '#layers/pro-saas/server/utils/notifications/rollout'
import { dispatchPendingAlertOutbox } from '../../utils/deliver-alert-notice'

export default defineTask({
  meta: {
    name: 'indexing:dispatch-alert-outbox',
    description: 'Coalesce and dispatch pending indexing alert outbox rows with 24h Team email cooldown',
  },
  async run() {
    const config = useRuntimeConfig()
    const db = useDrizzle()
    const rollout = readNotificationRolloutConfig(config as unknown as Record<string, unknown>)
    const report = await dispatchPendingAlertOutbox({
      db,
      now: new Date(),
      baseUrl: config.public.baseUrl,
      signingSecret: config.serviceSigningSecret,
      rollout,
      burstCap: {
        dailyCap: config.notificationRecipientDailyCap,
        shadowTo: rollout.shadowTo,
        liveTo: rollout.liveTo,
      },
    })
    return { result: report }
  },
})
