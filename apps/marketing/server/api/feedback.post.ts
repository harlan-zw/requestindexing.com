import { parseURL } from 'ufo'
import { sendEmail } from '~~/layers/core/server/utils/email'
import { logWarn } from '~~/shared/logging'
import {
  attemptFeedbackOperatorAlert,
  boundFeedbackContext,
  isQualityComment,
  owedFeedbackOperatorAlert,
} from '#layers/pro-saas/server/utils/feedback-operator-alert'
import { checkAnonymousFeedbackRateLimit } from '#layers/pro-saas/server/utils/rate-limit'
import { PublicCommentFeedbackSchema } from '../utils/public-feedback'

export default defineEventHandler(async (event) => {
  await checkAnonymousFeedbackRateLimit(event, 'comment')
  const body = await readValidatedBody(event, PublicCommentFeedbackSchema.parse)
  const { comment, context, toolId } = body
  const referrerPath = parseURL(getHeader(event, 'referer') || '/').pathname || '/'
  const path = toolId ? `/tools/${toolId}` : referrerPath

  const db = useDrizzle(event)
  const now = new Date()
  // Quality-gated: junk comments are stored but owe no alert. Writing the Owed
  // marker in the same INSERT lets `email:feedback-operator-alerts` retry if
  // inline delivery fails or the isolate exits mid-send.
  const owesAlert = isQualityComment(comment)
  const [row] = await db.insert(tables.feedback).values({
    path,
    comment,
    metadata: {
      ...(owesAlert ? { operatorAlert: owedFeedbackOperatorAlert('site', now) } : {}),
      source: toolId ? 'tool-feedback' : 'site-feedback',
      ...(toolId ? { toolId } : {}),
      ...(context ? { context: boundFeedbackContext(context) } : {}),
    },
  }).returning({ id: tables.feedback.feedbackId })

  // A delivery failure must never fail the user's submission.
  if (row && owesAlert) {
    const notify = attemptFeedbackOperatorAlert(
      { db, send: sendEmail },
      { feedbackId: row.id, now },
    ).catch((err: unknown) => {
      logWarn('feedback.operator_alert_failed', err, { feedbackId: row.id, source: 'site', attempt: null })
    })

    if (typeof event.waitUntil === 'function')
      event.waitUntil(notify)
    else
      await notify
  }

  return { ok: true }
})
