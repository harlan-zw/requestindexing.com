import { CommentFeedbackSchema, ThumbsFeedbackSchema } from '@nuxtseo/design-system/shared/contracts/feedback'
import { z } from 'zod'

export const TOOL_ID_SLUG_RE = /^[a-z0-9-]+$/
export const PUBLIC_FEEDBACK_COMMENT_MAX = 2000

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
})

export const PublicThumbsFeedbackSchema = ThumbsFeedbackSchema.extend({
  toolId: safeToolIdSchema,
})
