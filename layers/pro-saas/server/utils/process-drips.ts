import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import type { GscdumpConnectionColumns, SearchConsolePropertyPresence } from '#layers/pro-gsc/server/utils/search-console-properties'
import type { EmailTemplate, EmailValues } from './email-template'
import type { FirstVerdictsDiagnostics } from './first-verdicts'
import type { FollowUpRead } from './onboarding-follow-up'
import { and, asc, eq, gt, isNotNull, like, lte, ne } from 'drizzle-orm'
import { logError, logWarn } from '~~/shared/logging'
import { assertLocalRegisteredGscSiteScope } from '#layers/pro-gsc/server/utils/registered-site-scope'
import { resolveSiteAuthFailedLabel } from '#layers/pro-gsc/shared/utils/gsc-connection-lost'
import { onboardingFollowUpReady } from '../../shared/onboarding-follow-up'
import { connectedSiteDomain } from '../../shared/site-url'
import { dripEmails, sites, users } from '../database'
import { connectSiteNoPropertyEmail, dripSequences, findDripSequence, parseStoredDripSequence, teamHasActiveSite, userCanReadTeam } from './drip-sequences'
import { decideDueDrip, decideWaitingDrip, DRIP_MAX_OVERDUE_MS, DRIP_MIN_GAP_MS, DRIP_READ_RETRY_MS, stepSendAt } from './drip-step'
import { isOptedOut } from './email-optouts'
import { renderEmailTemplate } from './email-template'
import { firstVerdictsValues, readChosenChatApp, summarizeFirstVerdicts } from './first-verdicts'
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
  /** gscdump's registration of one gscdump Site, which proves this app may read it, for `first-verdicts`. */
  readRegisteredSite: Parameters<typeof assertLocalRegisteredGscSiteScope>[3]
  /** gscdump's saved URL Inspection diagnostics for one gscdump Site, for `first-verdicts`. A throw is a failed read. */
  readIndexingDiagnostics: (gscdumpSiteId: string) => Promise<FirstVerdictsDiagnostics>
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
  enrolledAt: Date
} & GscdumpConnectionColumns

/** What one due row needs before its step can send. */
type StepGate
  = | { _tag: 'Ready', step: EmailTemplate, resumePage: boolean, values?: EmailValues }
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

/**
 * The welcome is still due, so `first-verdicts` waits until a day after it.
 * Only a welcome scheduled less than a day ago counts: one that waits on setup
 * longer must not hold this email until its own 7 day ceiling.
 */
async function readPendingWelcome(db: Db, userId: number, now: Date): Promise<Date | null> {
  const row = await db.select({ nextSendAt: dripEmails.nextSendAt, enrolledAt: dripEmails.createdAt })
    .from(dripEmails)
    .where(and(eq(dripEmails.userId, userId), eq(dripEmails.sequence, 'onboarded'), eq(dripEmails.status, 'active'), eq(dripEmails.stepIndex, 0)))
    .get()
  if (!row)
    return null
  const scheduledAt = stepSendAt(dripSequences.onboarded.steps[0]!, row.enrolledAt)
  return now.getTime() - scheduledAt.getTime() < DRIP_MIN_GAP_MS ? row.nextSendAt : null
}

/** Another Site's first-verdicts email reached this user inside the gap. */
async function firstVerdictsSentWithinGap(db: Db, row: DueRow, now: Date): Promise<boolean> {
  const recent = await db.select({ id: dripEmails.dripEmailId })
    .from(dripEmails)
    .where(and(
      eq(dripEmails.userId, row.userId),
      ne(dripEmails.dripEmailId, row.id),
      like(dripEmails.sequence, 'first-verdicts:%'),
      gt(dripEmails.lastSentAt, new Date(now.getTime() - DRIP_MIN_GAP_MS)),
    ))
    .get()
  return Boolean(recent)
}

/**
 * Gate one Site's first-verdicts email. Every number comes from gscdump at
 * send time: a failed read waits for the next run, and no read means no send.
 *
 * Order: a welcome scheduled in the last day goes first, and this email
 * follows at least 24 hours later. When this email went out first, the welcome waits 24 hours
 * behind it (`readGapEnd` works both ways). Sites that become ready on the
 * same day share one email: a second Site's email ends unsent, as gscdump's
 * per-user cooldown drops it (#1927).
 */
async function gateFirstVerdicts(deps: ProcessDripsDeps, row: DueRow, step: EmailTemplate, siteId: string): Promise<StepGate> {
  const { db, now } = deps
  if (now.getTime() - row.enrolledAt.getTime() >= DRIP_MAX_OVERDUE_MS)
    return { _tag: 'End' }
  const site = await db.select({
    publicId: sites.publicId,
    teamId: sites.teamId,
    active: sites.active,
    domain: sites.domain,
    property: sites.property,
    gscdumpSiteId: sites.gscdumpSiteId,
    gscdumpSiteUrl: sites.gscdumpSiteUrl,
  }).from(sites).where(eq(sites.id, siteId)).get()
  if (!site?.active || !site.gscdumpSiteId)
    return { _tag: 'End' }
  // The recipient may have left the Team since the email was recorded.
  if (!await userCanReadTeam(db, row.userId, site.teamId))
    return { _tag: 'End' }
  if (await firstVerdictsSentWithinGap(db, row, now))
    return { _tag: 'End' }
  const welcomeAt = await readPendingWelcome(db, row.userId, now)
  if (welcomeAt)
    return { _tag: 'Hold', until: new Date(Math.max(now.getTime(), welcomeAt.getTime()) + DRIP_MIN_GAP_MS) }
  const gapEnd = await readGapEnd(db, row, now)
  if (gapEnd)
    return { _tag: 'Hold', until: gapEnd }
  // Read verdicts only for a gscdump Site registered to this Site's Team and
  // host, as every Indexing route checks. Only a 403 refusal ends the email.
  // Any other failure, such as gscdump or D1 not answering, waits for the
  // next run.
  const scope = await assertLocalRegisteredGscSiteScope(db, siteId, site.gscdumpSiteId, deps.readRegisteredSite).then(
    admission => admission._tag,
    (error: { statusCode?: number }) => error?.statusCode === 403 ? 'Refused' as const : 'Unavailable' as const,
  )
  if (scope === 'Unavailable')
    return { _tag: 'ReadFailed' }
  if (scope !== 'Registered') {
    logWarn('email.first_verdicts_scope_refused', new Error(`gscdump site scope: ${scope}`), { dripEmailId: row.id, siteId })
    return { _tag: 'End' }
  }
  const read = await deps.readIndexingDiagnostics(site.gscdumpSiteId).then(
    diagnostics => ({ _tag: 'Loaded' as const, verdicts: summarizeFirstVerdicts(diagnostics) }),
    (error: unknown) => {
      logWarn('email.first_verdicts_read_failed', error, { dripEmailId: row.id, siteId })
      return { _tag: 'Failed' as const }
    },
  )
  if (read._tag === 'Failed')
    return { _tag: 'ReadFailed' }
  if (read.verdicts._tag === 'NotReady')
    return { _tag: 'NotReady' }
  return {
    _tag: 'Ready',
    step,
    resumePage: false,
    values: firstVerdictsValues({
      verdicts: read.verdicts,
      domain: connectedSiteDomain(site) ?? resolveSiteAuthFailedLabel(site),
      siteIndexingUrl: `${deps.baseUrl.replace(/\/+$/u, '')}/pro/dashboard/sites/${site.publicId}/indexing`,
      chatApp: await readChosenChatApp(db, row.userId),
    }),
  }
}

async function gateStep(deps: ProcessDripsDeps, row: DueRow, step: EmailTemplate): Promise<StepGate> {
  const { db, now } = deps
  const stored = parseStoredDripSequence(row.sequence)
  if (stored?._tag === 'FirstVerdicts')
    return gateFirstVerdicts(deps, row, step, stored.siteId)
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
      values: gate.values,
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
