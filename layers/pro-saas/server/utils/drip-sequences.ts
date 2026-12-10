import type { DripSequence, DripSequenceId } from './drip-step'
import { and, eq } from 'drizzle-orm'
import connectFirstSite from '#emails/connect-site/00-connect-first-site'
import connectSiteNoProperty from '#emails/connect-site/00-no-property'
import onboardedWhy from '#emails/onboarded/00-why-i-built-it'
import onboardedIndexNow from '#emails/onboarded/01-indexnow-setup'
import onboardedRecord from '#emails/onboarded/02-indexing-record'
import { dripEmails, sites, users } from '../database'
import { stepSendAt } from './drip-step'
import { parseEmailTemplate } from './email-template'

type Db = ReturnType<typeof useDrizzle>

// The `onboarded` sequence, named as on nuxtseo.com. Its first step is the
// welcome email, so no other code sends one. Each step's `delayHours` counts
// from the step before it: 1 hour after onboarding, then 3 days, then 7 days.
export const dripSequences: Record<DripSequenceId, DripSequence> = {
  'onboarded': {
    id: 'onboarded',
    category: 'lifecycle',
    steps: [onboardedWhy, onboardedIndexNow, onboardedRecord].map(parseEmailTemplate),
  },
  // One email, 24 hours after Google connects while the Team has no Site. The
  // sender picks its words at send time: this step when the Google account
  // lists a Search Console property, `connectSiteNoPropertyEmail` when it
  // lists none. Once a Site exists, `onboarded` speaks instead.
  'connect-site': {
    id: 'connect-site',
    category: 'lifecycle',
    steps: [parseEmailTemplate(connectFirstSite)],
  },
}

/** The `connect-site` step for a Google account with no Search Console property. */
export const connectSiteNoPropertyEmail = parseEmailTemplate(connectSiteNoProperty)

/** Both sequences read this, so a Team never counts as having a Site for one and not the other. */
export async function teamHasActiveSite(db: Db, teamId: number): Promise<boolean> {
  const site = await db.select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.teamId, teamId), eq(sites.active, true)))
    .get()
  return Boolean(site)
}

export function findDripSequence(id: string): DripSequence | undefined {
  return Object.hasOwn(dripSequences, id) ? dripSequences[id as DripSequenceId] : undefined
}

export type DripEnrolment
  = | { _tag: 'Enrolled', nextSendAt: Date }
    | { _tag: 'AlreadyEnrolled' }

/**
 * Put an address on the first step of a sequence. The unique (email,
 * sequence) pair makes a repeat a no-op: a replayed event never restarts a
 * sequence or reopens one the address finished or left.
 */
export async function enrolDrip(
  db: Db,
  input: { userId: number, email: string, sequence: DripSequenceId, now: Date },
): Promise<DripEnrolment> {
  const nextSendAt = stepSendAt(dripSequences[input.sequence].steps[0]!, input.now)
  const inserted = await db.insert(dripEmails)
    .values({
      userId: input.userId,
      email: input.email,
      sequence: input.sequence,
      stepIndex: 0,
      status: 'active',
      nextSendAt,
      createdAt: input.now,
    })
    .onConflictDoNothing()
    .returning({ id: dripEmails.dripEmailId })
  return inserted.length > 0 ? { _tag: 'Enrolled', nextSendAt } : { _tag: 'AlreadyEnrolled' }
}

export type OnboardingDripEnrolment
  = | DripEnrolment
    | { _tag: 'Held' }
    | { _tag: 'UnknownUser' }

/**
 * Enrol a user who just finished onboarding, as nuxtseo.com's
 * `onboarding-completed-queue-drip` listener does.
 *
 * NUXT_ONBOARDING_DRIP_ENABLED=false holds the drip back. A held user is not
 * enrolled at all, so opening the switch later never mails people who
 * onboarded while it was shut.
 */
export async function enrolOnboardingDrip(
  deps: { db: Db, onboardingDripEnabled: boolean, now: Date },
  userId: number,
): Promise<OnboardingDripEnrolment> {
  if (!deps.onboardingDripEnabled)
    return { _tag: 'Held' }
  const user = await deps.db.select({ email: users.email })
    .from(users)
    .where(eq(users.userId, userId))
    .get()
  if (!user)
    return { _tag: 'UnknownUser' }
  return enrolDrip(deps.db, { userId, email: user.email, sequence: 'onboarded', now: deps.now })
}

export type ConnectSiteDripEnrolment
  = | DripEnrolment
    | { _tag: 'Held' }
    | { _tag: 'UnknownUser' }
    | { _tag: 'HasSite' }

/**
 * Enrol a user whose Google Search Console grant just connected, while their
 * Team has no Site. The callback calls this only on the first connect, so
 * nobody who connected Google before this sequence existed is enrolled.
 * NUXT_ONBOARDING_DRIP_ENABLED=false holds it, as it holds `onboarded`.
 */
export async function enrolConnectSiteDrip(
  deps: { db: Db, onboardingDripEnabled: boolean, now: Date },
  userId: number,
): Promise<ConnectSiteDripEnrolment> {
  if (!deps.onboardingDripEnabled)
    return { _tag: 'Held' }
  const user = await deps.db.select({ email: users.email, teamId: users.currentTeamId })
    .from(users)
    .where(eq(users.userId, userId))
    .get()
  if (!user)
    return { _tag: 'UnknownUser' }
  if (await teamHasActiveSite(deps.db, user.teamId))
    return { _tag: 'HasSite' }
  return enrolDrip(deps.db, { userId, email: user.email, sequence: 'connect-site', now: deps.now })
}
