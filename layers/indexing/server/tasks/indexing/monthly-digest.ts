import { and, eq, isNotNull, lte } from 'drizzle-orm'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { indexingAlertRules } from '#layers/pro-saas/server/database'
import { readNotificationRolloutConfig } from '#layers/pro-saas/server/utils/notifications/rollout'
import { createGscdumpDigestSnapshotReader } from '../../utils/build-indexing-digest'
import { deliverScheduledMonthlyDigest } from '../../utils/deliver-indexing-digest'

const BATCH_SIZE = 25

export default defineTask({
  meta: {
    name: 'indexing:monthly-digest',
    description: 'Build and deliver due monthly indexing change digests',
  },
  async run() {
    const config = useRuntimeConfig()
    const db = useDrizzle()
    const now = new Date()

    const due = await db.select({ id: indexingAlertRules.id })
      .from(indexingAlertRules)
      .where(and(
        eq(indexingAlertRules.disabled, false),
        eq(indexingAlertRules.presetId, 'monthly-recap'),
        isNotNull(indexingAlertRules.nextSendAt),
        lte(indexingAlertRules.nextSendAt, now),
      ))
      .limit(BATCH_SIZE)
      .all()

    if (!due.length)
      return { result: { processed: 0, sent: 0, skipped: 0, failed: 0 } }

    const rollout = readNotificationRolloutConfig(config as unknown as Record<string, unknown>)
    const readSiteSnapshot = createGscdumpDigestSnapshotReader(useGscdumpClient())

    let sent = 0
    let skipped = 0
    let failed = 0

    for (const row of due) {
      const outcome = await deliverScheduledMonthlyDigest(row.id, {
        db,
        now,
        baseUrl: config.public.baseUrl,
        signingSecret: config.serviceSigningSecret,
        rollout,
        burstCap: {
          dailyCap: config.notificationRecipientDailyCap,
          shadowTo: rollout.shadowTo,
          liveTo: rollout.liveTo,
        },
        readSiteSnapshot,
      })
      if (outcome.status === 'sent')
        sent++
      else if (outcome.status === 'failed')
        failed++
      else
        skipped++
    }

    return {
      result: {
        processed: due.length,
        sent,
        skipped,
        failed,
      },
    }
  },
})
