import type { ThumbsFeedbackResponse } from '@nuxtseo/design-system/shared/contracts/feedback'
import { z } from 'zod'

export const TOOL_FEEDBACK_REASONS = [
  { value: 'wrong-result', label: 'Wrong result' },
  { value: 'too-slow', label: 'Too slow' },
  { value: 'failed-to-load', label: 'Failed to load' },
  { value: 'missing-feature', label: 'Missing feature' },
] as const

export const FEEDBACK_REASON_VALUES = [
  'wrong-result',
  'too-slow',
  'failed-to-load',
  'missing-feature',
] as const

export const FeedbackReasonSchema = z.enum(FEEDBACK_REASON_VALUES)
export type FeedbackReason = z.infer<typeof FeedbackReasonSchema>

// This app keeps feedback in its own table with an integer id, and its own
// ToolFeedback and schema read that id. Only the shared thumbs and stats shape
// comes from the design system, whose own feedbackId is a UUID string (0.1.46).
export interface PublicThumbsFeedbackResponse extends Omit<ThumbsFeedbackResponse, 'feedbackId'> {
  feedbackId?: number
}
