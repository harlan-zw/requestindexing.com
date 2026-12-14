import { CommentFeedbackSchema, ThumbsFeedbackSchema } from '@nuxtseo/design-system/shared/contracts/feedback'
import { parseURL } from 'ufo'
import { z } from 'zod'
import { FeedbackReasonSchema } from '#shared/public-feedback'

export { FeedbackReasonSchema }
export type { FeedbackReason, PublicThumbsFeedbackResponse } from '#shared/public-feedback'

export const TOOL_ID_SLUG_RE = /^[a-z0-9-]+$/
export const PUBLIC_FEEDBACK_COMMENT_MAX = 2000
/** Window in which a thumbs-down row can be annotated with a structured reason chip. */
export const FEEDBACK_REASON_UPDATE_WINDOW_MS = 30 * 60_000

const safeToolIdSchema = z.string()
  .max(100, 'Tool ID is too long.')
  .regex(TOOL_ID_SLUG_RE, 'Tool ID must contain lowercase letters, numbers, or hyphens.')
  .optional()

export const PublicCommentFeedbackSchema = CommentFeedbackSchema.extend({
  comment: z.string()
    .trim()
    .min(3, 'Must be at least 3 characters')
    .max(PUBLIC_FEEDBACK_COMMENT_MAX, `Must be ${PUBLIC_FEEDBACK_COMMENT_MAX} characters or fewer`),
  toolId: safeToolIdSchema,
  reason: FeedbackReasonSchema.optional(),
})

export const PublicThumbsFeedbackSchema = ThumbsFeedbackSchema.extend({
  toolId: safeToolIdSchema,
  feedbackId: z.number().int().positive().optional(),
  reason: FeedbackReasonSchema.optional(),
})

/** Canonical path: single leading `/`, no trailing slash except root `/`. */
export function normalizeFeedbackPath(rawPath?: string | null): string {
  const trimmed = (rawPath ?? '').trim()
  if (!trimmed)
    return '/'
  const withoutLeading = trimmed.replace(/^\/+/, '')
  const withoutTrailing = withoutLeading.replace(/\/+$/, '')
  return withoutTrailing ? `/${withoutTrailing}` : '/'
}

export function resolveFeedbackPath(input: { toolId?: string, referer?: string | null }): string {
  if (input.toolId)
    return normalizeFeedbackPath(`/tools/${input.toolId}`)
  return normalizeFeedbackPath(parseURL(input.referer || '/').pathname)
}
