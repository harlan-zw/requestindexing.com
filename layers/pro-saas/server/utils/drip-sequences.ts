import type { DripSequence, DripSequenceId } from './drip-step'
import type { EmailTemplate } from './email-template'
import { and, eq } from 'drizzle-orm'
import { logWarn } from '~~/shared/logging'
import connectFirstSite from '#emails/connect-site/00-connect-first-site'
import connectSiteNoProperty from '#emails/connect-site/00-no-property'
import firstVerdicts from '#emails/first-verdicts/00-first-verdicts'
import onboardedWhy from '#emails/onboarded/00-why-i-built-it'
import onboardedIndexNow from '#emails/onboarded/01-indexnow-setup'
import onboardedRecord from '#emails/onboarded/02-indexing-record'
import { dripEmails, sites, teamMemberships, teams, users } from '../database'
import { DRIP_MAX_OVERDUE_MS, stepSendAt } from './drip-step'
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
  // One email per Site, when gscdump's first `site.indexing.ready` for it
  // arrives. The sender reads Google's saved verdicts at send time. Each row
  // stores `first-verdicts:<site id>` (`firstVerdictsSequence`), so the
  // unique (email, sequence) pair dedupes per Site.
  'first-verdicts': {
    id: 'first-verdicts',
    category: 'lifecycle',
    steps: [parseEmailTemplate(firstVerdicts)],
  },
}

/** A stored `drip_emails.sequence`, parsed once where a row is read. */
export type StoredDripSequence
  = | { _tag: 'PerUser', id: Exclude<DripSequenceId, 'first-verdicts'> }
    | { _tag: 'FirstVerdicts', siteId: string }

const FIRST_VERDICTS_PREFIX = 'first-verdicts:'

export function firstVerdictsSequence(siteId: string): string {
  return `${FIRST_VERDICTS_PREFIX}${siteId}`
}

export function parseStoredDripSequence(value: string): StoredDripSequence | null {
  if (value === 'onboarded' || value === 'connect-site')
    return { _tag: 'PerUser', id: value }
  if (value.startsWith(FIRST_VERDICTS_PREFIX) && value.length > FIRST_VERDICTS_PREFIX.length)
    return { _tag: 'FirstVerdicts', siteId: value.slice(FIRST_VERDICTS_PREFIX.length) }
  return null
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

export function findDripSequence(stored: string): DripSequence | undefined {
  const parsed = parseStoredDripSequence(stored)
  if (!parsed)
    return undefined
  return dripSequences[parsed._tag === 'PerUser' ? parsed.id : 'first-verdicts']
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
  input: { userId: number, email: string, sequence: Exclude<DripSequenceId, 'first-verdicts'>, now: Date },
): Promise<DripEnrolment> {
  return insertDripRow(db, { ...input, firstStep: dripSequences[input.sequence].steps[0]! })
}

async function insertDripRow(
  db: Db,
  input: { userId: number, email: string, sequence: string, firstStep: EmailTemplate, now: Date },
): Promise<DripEnrolment> {
  const nextSendAt = stepSendAt(input.firstStep, input.now)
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

export type FirstVerdictsEnrolment
  = | DripEnrolment
    | { _tag: 'Held' }
    | { _tag: 'UnknownUser' }
    | { _tag: 'UnknownSite' }
    | { _tag: 'NoTeamAccess' }
    | { _tag: 'NotNewSite' }

/** The user owns or belongs to the Team, so an email about its Site reaches someone who can open the Site. */
export async function userCanReadTeam(db: Db, userId: number, teamId: number): Promise<boolean> {
  const owner = await db.select({ id: teams.teamId }).from(teams).where(and(eq(teams.teamId, teamId), eq(teams.ownerId, userId))).get()
  if (owner)
    return true
  const member = await db.select({ id: teamMemberships.teamMembershipId })
    .from(teamMemberships)
    .where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.userId, userId)))
    .get()
  return Boolean(member)
}

/**
 * `sites.created_at` defaults to SQLite's `CURRENT_TIMESTAMP` text, in UTC.
 * Read it as that text, or as epoch seconds or milliseconds.
 */
function parseSiteCreatedAt(value: unknown): Date | null {
  if (typeof value === 'number' && Number.isFinite(value))
    return new Date(value < 100_000_000_000 ? value * 1000 : value)
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    const parsed = new Date(`${value.replace(' ', 'T')}Z`)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

/**
 * Record the first-verdicts email for a Site whose `site.indexing.ready`
 * arrived. A repeat is a no-op, so gscdump's daily deliveries record it once.
 *
 * gscdump sends `site.indexing.ready` after every inspection run, so the
 * first one this app sees is not always the Site's first. Only a Site
 * connected in the last 7 days is recorded: after a deploy, the Sites that
 * existed before it get no email. NUXT_ONBOARDING_DRIP_ENABLED=false holds
 * it, as it holds `onboarded`.
 */
export async function enrolFirstVerdictsDrip(
  deps: { db: Db, onboardingDripEnabled: boolean, now: Date },
  input: { userId: number, siteId: string },
): Promise<FirstVerdictsEnrolment> {
  if (!deps.onboardingDripEnabled)
    return { _tag: 'Held' }
  const user = await deps.db.select({ email: users.email }).from(users).where(eq(users.userId, input.userId)).get()
  if (!user)
    return { _tag: 'UnknownUser' }
  const site = await deps.db.select({ createdAt: sites.createdAt, teamId: sites.teamId }).from(sites).where(eq(sites.id, input.siteId)).get()
  if (!site)
    return { _tag: 'UnknownSite' }
  if (!await userCanReadTeam(deps.db, input.userId, site.teamId))
    return { _tag: 'NoTeamAccess' }
  const createdAt = parseSiteCreatedAt(site.createdAt as unknown)
  if (!createdAt)
    logWarn('email.first_verdicts_site_age_unknown', new Error('unreadable sites.created_at'), { siteId: input.siteId })
  if (!createdAt || deps.now.getTime() - createdAt.getTime() > DRIP_MAX_OVERDUE_MS)
    return { _tag: 'NotNewSite' }
  return insertDripRow(deps.db, {
    userId: input.userId,
    email: user.email,
    sequence: firstVerdictsSequence(input.siteId),
    firstStep: dripSequences['first-verdicts'].steps[0]!,
    now: deps.now,
  })
}
