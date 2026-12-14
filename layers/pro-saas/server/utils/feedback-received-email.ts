import type { FeedbackIntent, FeedbackSentiment } from '@nuxtseo/pro-shell/shared/contracts'
import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import { z } from 'zod'
import { logWarn } from '~~/shared/logging'

export const FEEDBACK_OPERATOR_EMAIL = 'harlan@harlanzw.com'

export interface FeedbackReceivedEmailInput {
  readonly feedbackId: number
  readonly source?: 'pro' | 'site'
  readonly path: string
  readonly toolId?: string | null
  readonly reason?: string | null
  readonly intent?: FeedbackIntent | null
  readonly sentiment?: FeedbackSentiment | null
  readonly comment?: string | null
  readonly reporterEmail?: string | null
  readonly userId?: number | null
  readonly siteId?: string | null
  readonly viewport?: string | null
  readonly clientErrors?: readonly string[] | null
  readonly adminUrl?: string
}

export type FeedbackReceivedEmailOutcome
  = | { readonly _tag: 'Sent', readonly email: string }
    | { readonly _tag: 'Skipped', readonly reason: 'dev' | 'not_configured', readonly email: string }
    | { readonly _tag: 'Failed', readonly message: string }

function sanitizeHeaderLine(value: string, maxLength = 160): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

export function renderFeedbackReceivedEmail(input: FeedbackReceivedEmailInput): { subject: string, textBody: string, replyTo?: string } {
  const isSite = input.source === 'site'
  const cleanPath = sanitizeHeaderLine(input.path, 160)
  const subject = sanitizeHeaderLine(
    isSite ? `Request Indexing site feedback: ${cleanPath}` : `Request Indexing feedback: ${cleanPath}`,
    200,
  )
  const comment = input.comment?.trim() || null
  const parsedReporter = z.email().safeParse(input.reporterEmail?.trim())
  const reporter = parsedReporter.success
    ? parsedReporter.data
    : (input.userId != null ? `User #${input.userId}` : null)
  const adminUrl = input.adminUrl ?? 'https://requestindexing.com/admin/feedback'

  const lines: string[] = [
    isSite ? 'New Request Indexing site feedback' : 'New Request Indexing feedback',
    '',
    comment ?? (isSite ? 'No comment provided.' : 'Sentiment rating only.'),
    '',
  ]

  if (!isSite) {
    lines.push(`Intent: ${input.intent ?? 'other'}`)
    if (input.sentiment)
      lines.push(`Sentiment: ${input.sentiment}`)
  }

  lines.push(`Page: ${cleanPath}`)
  if (input.toolId)
    lines.push(`Tool: ${sanitizeHeaderLine(input.toolId, 100)}`)
  if (input.reason)
    lines.push(`Reason: ${sanitizeHeaderLine(input.reason, 100)}`)
  if (reporter)
    lines.push(`Reporter: ${reporter}`)
  lines.push(`Feedback ID: #${input.feedbackId}`)

  if (input.siteId)
    lines.push(`Site: ${input.siteId}`)
  if (input.viewport)
    lines.push(`Viewport: ${input.viewport}`)
  if (input.clientErrors?.length)
    lines.push('', 'Recent client errors:', ...input.clientErrors.slice(0, 5).map(err => `- ${err.slice(0, 200)}`))

  lines.push('', `Admin: ${adminUrl}`)

  return {
    subject,
    textBody: lines.join('\n'),
    ...(parsedReporter.success ? { replyTo: parsedReporter.data } : {}),
  }
}

/**
 * Alerts the operator when a user submits dashboard feedback. Operator alerts
 * ignore customer marketing opt-outs and never throw into the user's submit response.
 */
export async function sendFeedbackReceivedEmail(
  deps: { send: (message: OutgoingEmail) => Promise<EmailSendResult> },
  input: FeedbackReceivedEmailInput,
): Promise<FeedbackReceivedEmailOutcome> {
  const email = renderFeedbackReceivedEmail(input)
  const result = await deps.send({
    to: FEEDBACK_OPERATOR_EMAIL,
    subject: email.subject,
    textBody: email.textBody,
    ...(email.replyTo ? { replyTo: email.replyTo } : {}),
  }).catch((error: unknown) => {
    logWarn('email.send_failed', error, { stage: 'feedback_received', feedbackId: input.feedbackId })
    return { _failed: true as const, message: error instanceof Error ? error.message : String(error) }
  })

  if ('_failed' in result)
    return { _tag: 'Failed', message: result.message }

  switch (result._tag) {
    case 'Sent':
      return { _tag: 'Sent', email: FEEDBACK_OPERATOR_EMAIL }
    case 'Skipped':
      return { _tag: 'Skipped', reason: 'dev', email: FEEDBACK_OPERATOR_EMAIL }
    case 'NotConfigured':
      logWarn('email.not_configured', new Error('The EMAIL binding is not set'), { stage: 'feedback_received', feedbackId: input.feedbackId })
      return { _tag: 'Skipped', reason: 'not_configured', email: FEEDBACK_OPERATOR_EMAIL }
  }
}
