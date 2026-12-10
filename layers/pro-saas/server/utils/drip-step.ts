import type { EmailOptoutCategory } from '../../shared/email-categories'
import type { EmailTemplate } from './email-template'

// The pure half of the drip, ported from nuxtseo.com's `shared/drip.ts` and
// the step advance its sender used. No database, no clock: the sender passes
// both in.

export type DripSequenceId = 'onboarded' | 'connect-site' | 'first-verdicts'

export interface DripSequence {
  id: DripSequenceId
  /** The unsubscribe category. One unsubscribe ends every later step. */
  category: EmailOptoutCategory
  steps: readonly EmailTemplate[]
}

const HOUR_MS = 60 * 60 * 1000

/**
 * nuxtseo.com's ceiling for onboarding mail. A step this late describes an
 * account that has moved on, so the sender cancels it instead of sending it.
 * It also stops a backlog from going out at once when
 * NUXT_ONBOARDING_DRIP_ENABLED turns on.
 */
export const DRIP_MAX_OVERDUE_MS = 7 * 24 * HOUR_MS

export function stepSendAt(step: Pick<EmailTemplate, 'delayHours'>, from: Date): Date {
  return new Date(from.getTime() + step.delayHours * HOUR_MS)
}

export type DripAdvance
  = | { _tag: 'Next', stepIndex: number, nextSendAt: Date }
    | { _tag: 'Complete' }

export type DueDripDecision
  = | { _tag: 'Cancel', reason: 'unknown-sequence' | 'unsubscribed' }
    | { _tag: 'Complete' }
    | { _tag: 'Send', sequence: DripSequence, step: EmailTemplate, category: EmailOptoutCategory, after: DripAdvance }

/**
 * What to do with one due row. The next step waits its own `delayHours` from
 * this send, so a late send never squeezes the gap to the step after it.
 */
export function decideDueDrip(input: {
  sequence: DripSequence | undefined
  stepIndex: number
  optedOut: boolean
  now: Date
}): DueDripDecision {
  if (!input.sequence)
    return { _tag: 'Cancel', reason: 'unknown-sequence' }
  const step = input.sequence.steps[input.stepIndex]
  if (!step)
    return { _tag: 'Complete' }
  if (input.optedOut)
    return { _tag: 'Cancel', reason: 'unsubscribed' }
  const nextIndex = input.stepIndex + 1
  const next = input.sequence.steps[nextIndex]
  return {
    _tag: 'Send',
    sequence: input.sequence,
    step,
    category: input.sequence.category,
    after: next
      ? { _tag: 'Next', stepIndex: nextIndex, nextSendAt: stepSendAt(next, input.now) }
      : { _tag: 'Complete' },
  }
}

/** How long a step that waits for setup waits again before its next check. */
export const DRIP_WAIT_RETRY_MS = 24 * HOUR_MS

/** A step whose read failed checks again on the next run. The task runs every 10 minutes. */
export const DRIP_READ_RETRY_MS = 10 * 60 * 1000

/** At most one drip email reaches an address in this window, whatever its sequence. */
export const DRIP_MIN_GAP_MS = 24 * HOUR_MS

export type WaitingDripDecision
  = | { _tag: 'Wait', nextSendAt: Date }
    | { _tag: 'Skip', after: DripAdvance }

/**
 * What to do with a due step whose account is not ready for it yet.
 *
 * The step waits, one check a day, until `DRIP_MAX_OVERDUE_MS` past its
 * schedule. Then it is skipped: the next step gets its own delay from now, or
 * the sequence ends after the last step. Without the ceiling a waiting step
 * moved its own `nextSendAt` forward forever, so the overdue cancel never saw
 * it and no later step was ever sent.
 *
 * The schedule counts from the last email sent, or from enrolment when none
 * was sent. Deferral never moves that anchor. A step that follows a skipped
 * step is already past its ceiling when it falls due, so it gets one check.
 */
export function decideWaitingDrip(input: {
  sequence: DripSequence
  stepIndex: number
  lastSentAt: Date | null
  enrolledAt: Date
  now: Date
  /** The wait before the next check. One day unless a read failed. */
  retryMs?: number
}): WaitingDripDecision {
  const step = input.sequence.steps[input.stepIndex]
  const scheduledAt = step ? stepSendAt(step, input.lastSentAt ?? input.enrolledAt) : input.now
  const deadline = scheduledAt.getTime() + DRIP_MAX_OVERDUE_MS
  if (input.now.getTime() < deadline)
    return { _tag: 'Wait', nextSendAt: new Date(Math.min(input.now.getTime() + (input.retryMs ?? DRIP_WAIT_RETRY_MS), deadline)) }
  const nextIndex = input.stepIndex + 1
  const next = input.sequence.steps[nextIndex]
  return {
    _tag: 'Skip',
    after: next
      ? { _tag: 'Next', stepIndex: nextIndex, nextSendAt: stepSendAt(next, input.now) }
      : { _tag: 'Complete' },
  }
}
