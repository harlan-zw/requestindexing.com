import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import type { GscdumpConnectionColumns, SearchConsolePropertyPresence } from '#layers/pro-gsc/server/utils/search-console-properties'
import type { EmailTemplate } from './email-template'
import type { FollowUpRead } from './onboarding-follow-up'
import { and, asc, eq, gt, isNotNull, lte, ne } from 'drizzle-orm'
import { logError, logWarn } from '~~/shared/logging'
import { onboardingFollowUpReady } from '../../shared/onboarding-follow-up'
import { dripEmails, users } from '../database'
import { connectSiteNoPropertyEmail, findDripSequence, teamHasActiveSite } from './drip-sequences'
import { decideDueDrip, decideWaitingDrip, DRIP_MAX_OVERDUE_MS, DRIP_MIN_GAP_MS, DRIP_READ_RETRY_MS } from './drip-step'
import { isOptedOut } from './email-optouts'
import { renderEmailTemplate } from './email-template'
import { buildUnsubscribeUrl, listUnsubscribeHeaders } from './unsubscribe-token'

type Db = ReturnType<typeof useDrizzle>

/** Rows per run, as on nuxtseo.com. The task runs every 10 minutes. */
const BATCH_SIZE = 20
// Scheduled Workers finish within this lease. An interrupted run becomes due again.
const SEND_LEASE_MS = 30 * 60 * 1000

export interface ProcessDripsDeps {
  db: Db
  now: Date
  onboardingDripEnabled: boolean
  send: (message: OutgoingEmail) => Promise<EmailSendResult>
  readProgress: (userId: number) => Promise<FollowUpRead>
  /** Whether the user's Google account lists a Search Console property, for `connect-site`. */
  readPropertyPresence: (connection: GscdumpConnectionColumns) => Promise<SearchConsolePropertyPresence>
  /** The site origin that unsubscribe links point at. */
  baseUrl: string
  /** Signs the unsubscribe tokens. */
  secret: string
}

export interface ProcessDripsReport {
  selected: number
  sent: number
  completed: number
  cancelled: number
  failed: number
  overdueCancelled: number
  /** Steps whose account is not ready yet, or whose read failed, checked again later. */
  waiting: number
  /** Steps skipped because the account was still not ready at the ceiling. */
  skipped: number
}

export type ProcessDripsResult
  = | { _tag: 'Held' }
    | { _tag: 'Ran', report: ProcessDripsReport }

type DueRow = {
  id: number
  sequence: string
  stepIndex: number
  userId: number
  teamId: number
} & GscdumpConnectionColumns

/** What one due row needs before its step can send. */
type StepGate
  = | { _tag: 'Ready', step: EmailTemplate, resumePage: boolean }
    /** The account is not ready: check once a day, skip at the 7 day ceiling. */
    | { _tag: 'NotReady' }
    /** A read failed: check again next run, up to the same ceiling. */
    | { _tag: 'ReadFailed' }
    /** Another drip email reached this user under 24 hours ago. */
    | { _tag: 'Hold', until: Date }
    /** Nothing is left to say: the sequence completes without a send. */
    | { _tag: 'End' }

/** When another sequence last sent this user an email inside the gap, the time the gap ends. */
async function readGapEnd(db: Db, row: DueRow, now: Date): Promise<Date | null> {
  const recent = await db.select({ lastSentAt: dripEmails.lastSentAt })
    .from(dripEmails)
    .where(and(
      eq(dripEmails.userId, row.userId),
      ne(dripEmails.dripEmailId, row.id),
      isNotNull(dripEmails.lastSentAt),
      gt(dripEmails.lastSentAt, new Date(now.getTime() - DRIP_MIN_GAP_MS)),
    ))
    .all()
  if (!recent.length)
    return null
  return new Date(Math.max(...recent.map(other => other.lastSentAt!.getTime())) + DRIP_MIN_GAP_MS)
}

/** The welcome went out, so `onboarded` already speaks to this user. */
async function onboardedWelcomeSent(db: Db, userId: number): Promise<boolean> {
  const row = await db.select({ id: dripEmails.dripEmailId })
    .from(dripEmails)
    .where(and(eq(dripEmails.userId, userId), eq(dripEmails.sequence, 'onboarded'), isNotNull(dripEmails.lastSentAt)))
    .get()
  return Boolean(row)
}

async function gateStep(deps: ProcessDripsDeps, row: DueRow, step: EmailTemplate): Promise<StepGate> {
  const { db, now } = deps
  if (row.sequence === 'connect-site') {
    // A Site, or a welcome that already went out, makes this email wrong.
    if (await teamHasActiveSite(db, row.teamId) || await onboardedWelcomeSent(db, row.userId))
      return { _tag: 'End' }
    const gapEnd = await readGapEnd(db, row, now)
    if (gapEnd)
      return { _tag: 'Hold', until: gapEnd }
    const presence = await deps.readPropertyPresence({ gscdumpUserId: row.gscdumpUserId, gscdumpApiKey: row.gscdumpApiKey })
    switch (presence._tag) {
      case 'HasProperty':
        return { _tag: 'Ready', step, resumePage: false }
      case 'NoProperty':
        return { _tag: 'Ready', step: connectSiteNoPropertyEmail, resumePage: false }
      case 'NotReady':
        return { _tag: 'NotReady' }
      case 'Unreadable':
        logWarn('email.drip_property_read_failed', new Error(presence.reason), { dripEmailId: row.id, sequence: row.sequence })
        return { _tag: 'ReadFailed' }
    }
  }

  if (!await teamHasActiveSite(db, row.teamId))
    return { _tag: 'NotReady' }
  const gapEnd = await readGapEnd(db, row, now)
  if (gapEnd)
    return { _tag: 'Hold', until: gapEnd }
  const followUp = await deps.readProgress(row.userId)
  if (!onboardingFollowUpReady(row.stepIndex, followUp.progress))
    return { _tag: 'NotReady' }
  return { _tag: 'Ready', step, resumePage: followUp.resumePage }
}

/**
 * The scheduled sender, ported from nuxtseo.com's `email:process-drips`.
 *
 * Each due row sends its current step, then moves to the next step or
 * completes. An address that unsubscribed has its row cancelled before the
 * send, so one unsubscribe ends every later step. A failed send leaves the row
 * due, and the next run tries again until the 7 day ceiling cancels it.
 *
 * A step whose account is not ready waits, then is skipped at the same 7 day
 * ceiling (`decideWaitingDrip`). Every step therefore sends, is skipped, or
 * ends the sequence.
 */
export async function processDueDrips(deps: ProcessDripsDeps): Promise<ProcessDripsResult> {
  // NUXT_ONBOARDING_DRIP_ENABLED=false holds every drip email.
  if (!deps.onboardingDripEnabled)
    return { _tag: 'Held' }

  const { db, now } = deps
  const overdue = await db.update(dripEmails)
    .set({ status: 'cancelled', completedAt: now })
    .where(and(
      eq(dripEmails.status, 'active'),
      lte(dripEmails.nextSendAt, new Date(now.getTime() - DRIP_MAX_OVERDUE_MS)),
    ))
    .returning({ id: dripEmails.dripEmailId })

  const due = await db.select({
    id: dripEmails.dripEmailId,
    email: dripEmails.email,
    sequence: dripEmails.sequence,
    stepIndex: dripEmails.stepIndex,
    nextSendAt: dripEmails.nextSendAt,
    lastSentAt: dripEmails.lastSentAt,
    enrolledAt: dripEmails.createdAt,
    name: users.name,
    userId: users.userId,
    teamId: users.currentTeamId,
    gscdumpUserId: users.gscdumpUserId,
    gscdumpApiKey: users.gscdumpApiKey,
  })
    .from(dripEmails)
    .innerJoin(users, eq(users.userId, dripEmails.userId))
    .where(and(eq(dripEmails.status, 'active'), lte(dripEmails.nextSendAt, now)))
    .orderBy(asc(dripEmails.nextSendAt))
    .limit(BATCH_SIZE)

  const report: ProcessDripsReport = { selected: due.length, sent: 0, completed: 0, cancelled: 0, failed: 0, overdueCancelled: overdue.length, waiting: 0, skipped: 0 }

  for (const row of due) {
    const sequence = findDripSequence(row.sequence)
    const decision = decideDueDrip({
      sequence,
      stepIndex: row.stepIndex,
      optedOut: sequence ? await isOptedOut(db, row.email, sequence.category) : false,
      now,
    })

    if (decision._tag === 'Cancel') {
      await db.update(dripEmails).set({ status: 'cancelled', completedAt: now }).where(eq(dripEmails.dripEmailId, row.id))
      report.cancelled++
      continue
    }
    if (decision._tag === 'Complete') {
      await db.update(dripEmails).set({ status: 'completed', completedAt: now }).where(eq(dripEmails.dripEmailId, row.id))
      report.completed++
      continue
    }

    const gate = await gateStep(deps, row, decision.step)
    if (gate._tag !== 'Ready') {
      // Compare and swap on the selected step, as the send does.
      const selectedStep = and(
        eq(dripEmails.dripEmailId, row.id),
        eq(dripEmails.status, 'active'),
        eq(dripEmails.stepIndex, row.stepIndex),
        eq(dripEmails.nextSendAt, row.nextSendAt),
      )
      if (gate._tag === 'End') {
        await db.update(dripEmails).set({ status: 'completed', completedAt: now }).where(selectedStep)
        report.completed++
        continue
      }
      if (gate._tag === 'Hold') {
        await db.update(dripEmails).set({ nextSendAt: gate.until }).where(selectedStep)
        report.waiting++
        continue
      }
      const waiting = decideWaitingDrip({
        sequence: decision.sequence,
        stepIndex: row.stepIndex,
        lastSentAt: row.lastSentAt,
        enrolledAt: row.enrolledAt,
        now,
        ...(gate._tag === 'ReadFailed' && { retryMs: DRIP_READ_RETRY_MS }),
      })
      if (waiting._tag === 'Wait') {
        await db.update(dripEmails).set({ nextSendAt: waiting.nextSendAt }).where(selectedStep)
        report.waiting++
        continue
      }
      await db.update(dripEmails)
        .set(waiting.after._tag === 'Next'
          ? { stepIndex: waiting.after.stepIndex, nextSendAt: waiting.after.nextSendAt }
          : { status: 'completed', completedAt: now })
        .where(selectedStep)
      report.skipped++
      continue
    }

    const unsubscribeUrl = await buildUnsubscribeUrl(
      { email: row.email, category: decision.category },
      { secret: deps.secret, now, baseUrl: deps.baseUrl },
    )
    const rendered = renderEmailTemplate(gate.step, {
      firstName: row.name.split(' ')[0] ?? null,
      baseUrl: deps.baseUrl,
      unsubscribeUrl,
      resumePage: gate.resumePage,
    })
    // Compare and swap the selected step before sending. A second runner cannot
    // claim it, and an expired lease can retry after an interrupted Worker.
    const leaseUntil = new Date(Math.floor((now.getTime() + SEND_LEASE_MS) / 1000) * 1000)
    const claimedStep = and(
      eq(dripEmails.dripEmailId, row.id),
      eq(dripEmails.status, 'active'),
      eq(dripEmails.stepIndex, row.stepIndex),
      eq(dripEmails.nextSendAt, leaseUntil),
    )
    const claim = await db.update(dripEmails)
      .set({ nextSendAt: leaseUntil })
      .where(and(
        eq(dripEmails.dripEmailId, row.id),
        eq(dripEmails.status, 'active'),
        eq(dripEmails.stepIndex, row.stepIndex),
        eq(dripEmails.nextSendAt, row.nextSendAt),
        lte(dripEmails.nextSendAt, now),
      ))
      .returning({ id: dripEmails.dripEmailId })
    if (!claim.length)
      continue

    const outcome = await deps.send({
      to: row.email,
      subject: rendered.subject,
      textBody: rendered.text,
      headers: listUnsubscribeHeaders(unsubscribeUrl),
    }).catch((error: unknown) => {
      // The row stays due, so the next run sends this step again.
      logError('email.send_failed', error, { type: 'drip', dripEmailId: row.id, sequence: row.sequence, stepIndex: row.stepIndex })
      return null
    })
    if (!outcome || outcome._tag !== 'Sent') {
      await db.update(dripEmails).set({ nextSendAt: row.nextSendAt }).where(claimedStep)
      report.failed++
      continue
    }

    await db.update(dripEmails)
      .set(decision.after._tag === 'Next'
        ? { stepIndex: decision.after.stepIndex, nextSendAt: decision.after.nextSendAt, lastSentAt: now }
        : { status: 'completed', lastSentAt: now, completedAt: now })
      .where(claimedStep)
    report.sent++
  }

  return { _tag: 'Ran', report }
}
