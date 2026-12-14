import { sendEmail } from '~~/layers/core/server/utils/email'
import { processDueFeedbackOperatorAlerts } from '../../utils/feedback-operator-alert'

// Scheduled every 10 minutes in `nuxt.config.ts`, matching nuxtseo.com.
export default defineTask({
  meta: {
    name: 'email:feedback-operator-alerts',
    description: 'Retry undelivered operator alert emails for feedback submissions',
  },
  async run() {
    const db = useDrizzle()
    const now = new Date()
    const result = await processDueFeedbackOperatorAlerts({
      db,
      now,
      send: sendEmail,
    })
    return { result }
  },
})
