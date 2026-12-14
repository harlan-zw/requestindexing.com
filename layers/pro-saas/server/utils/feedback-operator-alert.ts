import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import { and, asc, eq, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { logError, logWarn } from '~~/shared/logging'
import { feedback } from '../database/_surface'
import { FEEDBACK_OPERATOR_EMAIL, renderFeedbackReceivedEmail } from './feedback-received-email'

// The feedback row is the outbox for operator email alerts. A route that owes
// an alert writes an `Owed` marker in `feedback.metadata.operatorAlert` during
// the INSERT, then attempts delivery inline. Only a confirmed `Sent` result
// transitions the marker to `Delivered`. There is no terminal failure state:
// an owed alert retries with exponential backoff until delivered.
//
// Each attempt is claimed via atomic compare-and-set on `attempts` BEFORE the
// send, so concurrent dispatchers cannot double-send and an isolate that dies
// mid-send still advances `nextAttemptAt`. Every 10 minutes, the scheduled
// `email:feedback-operator-alerts` task sweeps due rows.
//
// Rows stored before the marker existed carry no marker, so the sweep never
// selects them and legacy reports are never resent.

type Db = ReturnType<typeof useDrizzle>

export type FeedbackOperatorAlertSource = 'pro' | 'site'

/** From this many prior attempts on, every further attempt logs an overdue error. */
const OVERDUE_AFTER_ATTEMPTS = 8
/** First retry delay so an inline send can finish before the sweep picks it up. */
export const FIRST_RETRY_DELAY_MS = 10 * 60_000
export const MAX_RETRY_DELAY_MS = 24 * 60 * 60_000
const SWEEP_BATCH = 25
const MAX_CONTEXT_DEPTH = 4
const TRUNCATED = '[truncated]'

/** Delay before the next attempt after `attempts` attempts were claimed. */
export function retryDelayMs(attempts: number): number {
  return Math.min(FIRST_RETRY_DELAY_MS * 2 ** Math.max(0, attempts - 1), MAX_RETRY_DELAY_MS)
}

// Lenient junk filter for anonymous operator alerts only. Every comment is
// still stored in D1; this drops obvious noise ("aaaaaaaaaa", "yo") while
// letting short real notes ("links are broken") through.
export function isQualityComment(comment?: string | null): boolean {
  if (!comment)
    return false
  const t = comment.trim()
  if (t.length < 10)
    return false
  if (/^(.)\1+$/.test(t))
    return false
  const words = t.split(/\s+/).filter(w => w.length > 1)
  return words.length >= 2 || t.length >= 20
}

function boundValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object')
    return value
  if (depth >= MAX_CONTEXT_DEPTH)
    return TRUNCATED
  if (Array.isArray(value))
    return value.map(item => boundValue(item, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, boundValue(item, depth + 1)]))
}

/** Cap anonymous feedback context depth so SQLite JSON functions always parse it. */
export function boundFeedbackContext(context: Record<string, unknown>): Record<string, unknown> {
  return boundValue(context, 0) as Record<string, unknown>
}

const owedMarkerSchema = z.object({
  _tag: z.literal('Owed'),
  source: z.enum(['pro', 'site']),
  attempts: z.number().int().nonnegative(),
  /** Epoch ms. The sweep starts no attempt before this timestamp. */
  nextAttemptAt: z.number(),
  lastError: z.string().optional(),
})

export type OwedFeedbackOperatorAlert = z.infer<typeof owedMarkerSchema>

export type FeedbackOperatorAlert
  = | OwedFeedbackOperatorAlert
    | { readonly _tag: 'Delivered', readonly source: FeedbackOperatorAlertSource, readonly attempts: number, readonly deliveredAt: number }

export type FeedbackAlertAttempt
  = | { readonly _tag: 'Delivered' }
    | { readonly _tag: 'Retrying', readonly attempts: number, readonly error: string }
    /** Nothing owed: no marker, malformed metadata, already delivered, or CAS lost. */
    | { readonly _tag: 'NotOwed' }
    /** Owed, but the backoff window has not elapsed yet. */
    | { readonly _tag: 'NotDue' }

/** Marker written into `feedback.metadata.operatorAlert` alongside the row INSERT. */
export function owedFeedbackOperatorAlert(source: FeedbackOperatorAlertSource, now: Date): OwedFeedbackOperatorAlert {
  return { _tag: 'Owed', source, attempts: 0, nextAttemptAt: now.getTime() + FIRST_RETRY_DELAY_MS }
}

function readOwed(metadata: Record<string, unknown> | null): OwedFeedbackOperatorAlert | null {
  const parsed = owedMarkerSchema.safeParse(metadata?.operatorAlert)
  return parsed.success ? parsed.data : null
}

function readString(metadata: Record<string, unknown> | null, key: string): string | null {
  const value = metadata?.[key]
  return typeof value === 'string' ? value : null
}

function parseReadableMetadata(raw: string | null): Record<string, unknown> | null {
  if (!raw)
    return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  }
  catch {
    return null
  }
}

// `json_extract` throws on malformed JSON or nesting past SQLite's depth limit.
// Guard every extract with `json_valid` so one corrupted row never breaks the sweep.
const readableMetadata = sql`json_valid(${feedback.metadata})`
function markerField(path: string) {
  return sql`CASE WHEN ${readableMetadata} THEN json_extract(${feedback.metadata}, ${path}) END`
}
const markerTag = markerField('$.operatorAlert._tag')
const markerAttempts = markerField('$.operatorAlert.attempts')
const markerNextAttemptAt = markerField('$.operatorAlert.nextAttemptAt')

/**
 * Atomic compare-and-set on `operatorAlert.attempts`. Only the writer that
 * observed `fromAttempts` wins, preventing concurrent double-sends.
 */
async function transition(db: Db, feedbackId: number, fromAttempts: number, next: FeedbackOperatorAlert): Promise<boolean> {
  const updated = await db.update(feedback)
    .set({ metadata: sql`json_set(coalesce(${feedback.metadata}, '{}'), '$.operatorAlert', json(${JSON.stringify(next)}))` })
    .where(and(eq(feedback.feedbackId, feedbackId), eq(markerTag, 'Owed'), eq(markerAttempts, fromAttempts)))
    .returning({ id: feedback.feedbackId })
  return updated.length > 0
}

type SendOutcome
  = | { readonly _tag: 'Sent' }
    | { readonly _tag: 'Failed', readonly error: unknown }

async function deliverAlert(
  send: (message: OutgoingEmail) => Promise<EmailSendResult>,
  row: { feedbackId: number, path: string, comment: string | null, userId: number | null },
  metadata: Record<string, unknown> | null,
  source: FeedbackOperatorAlertSource,
  notifyTo: string,
  adminUrl?: string,
): Promise<SendOutcome> {
  if (!notifyTo.trim())
    return { _tag: 'Failed', error: new Error('Feedback operator recipient is not configured') }

  try {
    const rendered = renderFeedbackReceivedEmail({
      feedbackId: row.feedbackId,
      source,
      path: row.path,
      comment: row.comment,
      userId: row.userId,
      toolId: readString(metadata, 'toolId'),
      reason: readString(metadata, 'reason'),
      adminUrl,
    })
    const result = await send({
      to: notifyTo,
      subject: rendered.subject,
      textBody: rendered.textBody,
      ...(rendered.replyTo ? { replyTo: rendered.replyTo } : {}),
    })
    if (result._tag === 'Sent')
      return { _tag: 'Sent' }
    const detail = result._tag === 'Skipped' ? `dev skip` : 'EMAIL binding not configured'
    return { _tag: 'Failed', error: new Error(`Alert not sent: ${detail}`) }
  }
  catch (error) {
    return { _tag: 'Failed', error }
  }
}

export interface AttemptFeedbackOperatorAlertDeps {
  readonly db: Db
  readonly send: (message: OutgoingEmail) => Promise<EmailSendResult>
}

export interface AttemptFeedbackOperatorAlertInput {
  readonly feedbackId: number
  readonly now: Date
  readonly notifyTo?: string
  readonly adminUrl?: string
}

/**
 * Make one delivery attempt for a stored feedback report. Send failures never
 * throw: they leave the marker `Owed` with exponential backoff and return
 * `{ _tag: 'Retrying' }`.
 */
export async function attemptFeedbackOperatorAlert(
  deps: AttemptFeedbackOperatorAlertDeps,
  input: AttemptFeedbackOperatorAlertInput,
): Promise<FeedbackAlertAttempt> {
  const row = await deps.db.select({
    feedbackId: feedback.feedbackId,
    path: feedback.path,
    comment: feedback.comment,
    userId: feedback.userId,
    metadataRaw: sql<string | null>`CASE WHEN ${readableMetadata} THEN ${feedback.metadata} ELSE NULL END`,
  })
    .from(feedback)
    .where(eq(feedback.feedbackId, input.feedbackId))
    .get()

  const metadata = row ? parseReadableMetadata(row.metadataRaw) : null
  const owed = readOwed(metadata)
  if (!row || !owed)
    return { _tag: 'NotOwed' }

  // Only the inline first attempt (`attempts === 0`) runs before `nextAttemptAt`.
  if (owed.attempts > 0 && owed.nextAttemptAt > input.now.getTime())
    return { _tag: 'NotDue' }

  const attempts = owed.attempts + 1
  const claimed: OwedFeedbackOperatorAlert = {
    ...owed,
    attempts,
    nextAttemptAt: input.now.getTime() + retryDelayMs(attempts),
  }
  if (!await transition(deps.db, row.feedbackId, owed.attempts, claimed))
    return { _tag: 'NotOwed' }

  if (owed.attempts >= OVERDUE_AFTER_ATTEMPTS) {
    logError('feedback.operator_alert_overdue', new Error(owed.lastError ?? 'Earlier attempts did not finish'), {
      feedbackId: row.feedbackId,
      source: owed.source,
      attempt: attempts,
    })
  }

  const outcome = await deliverAlert(
    deps.send,
    row,
    metadata,
    owed.source,
    input.notifyTo ?? FEEDBACK_OPERATOR_EMAIL,
    input.adminUrl,
  )

  if (outcome._tag === 'Sent') {
    const won = await transition(deps.db, row.feedbackId, attempts, {
      _tag: 'Delivered',
      source: owed.source,
      attempts,
      deliveredAt: input.now.getTime(),
    })
    return won ? { _tag: 'Delivered' } : { _tag: 'NotOwed' }
  }

  const error = outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
  if (!await transition(deps.db, row.feedbackId, attempts, { ...claimed, lastError: error }))
    return { _tag: 'NotOwed' }

  logWarn('feedback.operator_alert_failed', outcome.error, {
    feedbackId: row.feedbackId,
    source: owed.source,
    attempt: attempts,
  })
  return { _tag: 'Retrying', attempts, error }
}

/** Count rows whose metadata SQLite cannot read as JSON. */
export async function countUnreadableFeedbackRows(db: Db): Promise<number> {
  const row = await db.select({ count: sql<number>`count(*)` })
    .from(feedback)
    .where(sql`${feedback.metadata} IS NOT NULL AND NOT ${readableMetadata}`)
    .get()
  return Number(row?.count ?? 0)
}

/** Owed alerts whose next attempt is due, oldest due first. */
export async function selectDueFeedbackAlerts(db: Db, now: Date): Promise<number[]> {
  const rows = await db.select({ id: feedback.feedbackId })
    .from(feedback)
    .where(and(eq(markerTag, 'Owed'), lte(markerNextAttemptAt, now.getTime())))
    .orderBy(asc(markerNextAttemptAt), asc(feedback.feedbackId))
    .limit(SWEEP_BATCH)
    .all()
  return rows.map(row => row.id)
}

export interface FeedbackOperatorAlertSweepReport {
  readonly selected: number
  readonly delivered: number
  readonly retrying: number
  readonly skipped: number
  readonly unreadable: number
}

/** Sweep due feedback operator alerts and retry each one once per tick. */
export async function processDueFeedbackOperatorAlerts(deps: {
  readonly db: Db
  readonly now: Date
  readonly send: (message: OutgoingEmail) => Promise<EmailSendResult>
  readonly notifyTo?: string
  readonly adminUrl?: string
}): Promise<FeedbackOperatorAlertSweepReport> {
  const unreadable = await countUnreadableFeedbackRows(deps.db)
  if (unreadable > 0) {
    logWarn(
      'feedback.operator_alert_unreadable_rows',
      new Error(`${unreadable} feedback row(s) have metadata SQLite cannot read as JSON`),
      { count: unreadable },
    )
  }

  const ids = await selectDueFeedbackAlerts(deps.db, deps.now)
  let delivered = 0
  let retrying = 0
  let skipped = 0

  for (const feedbackId of ids) {
    try {
      const attempt = await attemptFeedbackOperatorAlert(
        { db: deps.db, send: deps.send },
        { feedbackId, now: deps.now, notifyTo: deps.notifyTo, adminUrl: deps.adminUrl },
      )
      if (attempt._tag === 'Delivered')
        delivered++
      else if (attempt._tag === 'Retrying')
        retrying++
      else
        skipped++
    }
    catch (error) {
      logWarn('feedback.operator_alert_failed', error, { feedbackId })
      retrying++
    }
  }

  return { selected: ids.length, delivered, retrying, skipped, unreadable }
}
