import { z } from 'zod'

export {
  FEEDBACK_RESOLUTION_STATUSES,
  feedbackHistoryItemSchema,
  feedbackHistoryResponseSchema,
  feedbackResolutionStatusSchema,
} from '@nuxtseo/pro-shell/shared/contracts'
export type {
  FeedbackHistoryItem,
  FeedbackHistoryResponse,
  FeedbackResolutionStatus,
} from '@nuxtseo/pro-shell/shared/contracts'
export {
  resolveFeedbackStatus,
  resolveFeedbackTimestamp,
} from '@nuxtseo/pro-shell/shared/feedback'

export const FEEDBACK_STATUSES = ['new', 'triaged', 'fixing', 'fixed', 'replied', 'closed', 'ignored'] as const
export const feedbackStatusSchema = z.enum(FEEDBACK_STATUSES)
export type FeedbackStatus = z.infer<typeof feedbackStatusSchema>

export const feedbackTriagePatchSchema = z.object({
  status: feedbackStatusSchema.optional(),
  triageNote: z.string().trim().max(1000).nullable().optional(),
  resolutionNote: z.string().trim().max(1000).nullable().optional(),
  fixRef: z.string().trim().max(200).nullable().optional(),
  notifyReporter: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.status === 'ignored' && !value.triageNote?.trim())
    ctx.addIssue({ code: 'custom', path: ['triageNote'], message: 'Say why this feedback is ignored.' })
})
export type FeedbackTriagePatch = z.infer<typeof feedbackTriagePatchSchema>
