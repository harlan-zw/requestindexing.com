import type { DashboardFeedbackWrite } from '#layers/pro-saas/server/utils/dashboard-feedback'
import { feedbackSubmitSchema } from '@nuxtseo/pro-shell/shared/contracts'
import { sendEmail } from '~~/layers/core/server/utils/email'
import { logWarn } from '~~/shared/logging'
import { assertGscdumpBrowserUnsafeMethodOrigin } from '#layers/pro-gsc/server/utils/gscdump-browser-origin'
import { recordDashboardFeedback, toDashboardFeedbackRow } from '#layers/pro-saas/server/utils/dashboard-feedback'
import { sendFeedbackReceivedEmail } from '#layers/pro-saas/server/utils/feedback-received-email'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { checkProFeedbackRateLimit, PRO_FEEDBACK_HOURLY_LIMIT } from '#layers/pro-saas/server/utils/rate-limit'

// The dashboard's Send feedback drawer posts here. The body is the shell's
// wire contract, parsed once by the handler; a malformed report is a 400 and
// stores nothing. A failed write answers `Unavailable` as a value. A recorded
// report alerts the operator in the background so delivery never blocks or
// fails the user's submission.
export default defineProApiHandler({ team: true, body: feedbackSubmitSchema }, async ({ event, db, caller, team, body }): Promise<DashboardFeedbackWrite> => {
  assertGscdumpBrowserUnsafeMethodOrigin(event)
  await checkProFeedbackRateLimit(event, caller.user.id)
  const row = toDashboardFeedbackRow(body, { userId: caller.user.id, teamId: team.team.teamId })
  const record = await recordDashboardFeedback(
    db,
    row,
    { hourlyLimit: import.meta.dev ? undefined : PRO_FEEDBACK_HOURLY_LIMIT },
  )
  if (record._tag === 'RateLimited') {
    throw createError({
      statusCode: 429,
      message: 'Hourly feedback limit reached. Wait an hour before trying again.',
    })
  }
  if (record._tag !== 'Recorded')
    return record

  const notify = sendFeedbackReceivedEmail({ send: sendEmail }, {
    feedbackId: record.feedbackId,
    path: body.path,
    intent: body.intent ?? 'other',
    sentiment: body.sentiment ?? null,
    comment: body.comment ?? null,
    reporterEmail: caller.user.email,
    userId: caller.user.id,
    siteId: body.siteId ?? null,
    viewport: body.viewport ?? null,
    clientErrors: Array.isArray(row.metadata.clientErrors) ? row.metadata.clientErrors as string[] : null,
  }).catch((error: unknown) => {
    logWarn('email.send_failed', error, { stage: 'feedback_received', feedbackId: record.feedbackId, userId: caller.user.id })
  })

  if (typeof event.waitUntil === 'function')
    event.waitUntil(notify)
  else
    await notify

  return { _tag: 'Recorded' }
})
