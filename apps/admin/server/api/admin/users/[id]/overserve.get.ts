import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm'
import { createError, getRouterParam, setHeader } from 'h3'
import { z } from 'zod'
import {
  dripEmails,
  failedJobs,
  feedback,
  notificationOptouts,
  notifications,
  proEvents,
  runtimeErrors,
  sites,
  stripeBillingAccounts,
  teamMemberships,
  teams,
  userIdentities,
  users,
} from '#layers/pro-saas/server/database'
import {
  buildOverserveDossier,
  OVERSERVE_EVENTS_LIMIT,
  OVERSERVE_FRICTION_LIMIT,
  OVERSERVE_NOTIFICATIONS_LIMIT,
  OVERSERVE_WINDOW_MS,
} from '../../../../../shared/overserve'
import { requireAdminOrApiKey } from '../../../../utils/admin'

const userIdSchema = z.string().regex(/^[1-9]\d{0,14}$/).transform(Number)

export default defineEventHandler(async (event) => {
  await requireAdminOrApiKey(event)
  setHeader(event, 'Cache-Control', 'private, no-store')

  const parsed = userIdSchema.safeParse(getRouterParam(event, 'id'))
  if (!parsed.success)
    throw createError({ statusCode: 400, message: 'Choose a valid user.' })

  const targetUserId = parsed.data
  const db = useDrizzle(event)

  // Compute gscdumpConnected in SQL so `users.gscdump_api_key` never leaves D1.
  const user = await db.select({
    userId: users.userId,
    publicId: users.publicId,
    email: users.email,
    name: users.name,
    createdAt: users.createdAt,
    lastLogin: users.lastLogin,
    source: users.source,
    currentTeamId: users.currentTeamId,
    gscdumpUserId: users.gscdumpUserId,
    gscdumpConnected: sql<number>`CASE WHEN ${users.gscdumpUserId} IS NOT NULL AND ${users.gscdumpApiKey} IS NOT NULL AND ${users.gscdumpApiKey} != '' THEN 1 ELSE 0 END`,
    onboardingCompletedAt: users.onboardingCompletedAt,
    onboardingAnswers: users.onboardingAnswers,
    onboardingAnswersClosedAt: users.onboardingAnswersClosedAt,
  }).from(users).where(eq(users.userId, targetUserId)).get()

  if (!user)
    throw createError({ statusCode: 404, message: 'User not found' })

  const now = Date.now()
  const cutoffMs = now - OVERSERVE_WINDOW_MS
  const cutoffSec = Math.floor(cutoffMs / 1000)
  const cutoffDate = new Date(cutoffMs)

  const [
    billing,
    ownedTeams,
    memberTeams,
    identities,
    eventRows,
    dripRows,
    notificationRows,
    feedbackRows,
    runtimeErrorRows,
  ] = await Promise.all([
    db.select({
      stripeStatus: stripeBillingAccounts.stripeStatus,
      stripeCollectionMethod: stripeBillingAccounts.stripeCollectionMethod,
      stripeCollectionPaused: stripeBillingAccounts.stripeCollectionPaused,
      reconciledAt: stripeBillingAccounts.reconciledAt,
    }).from(stripeBillingAccounts).where(eq(stripeBillingAccounts.userId, targetUserId)).get(),
    db.select({ teamId: teams.teamId }).from(teams).where(eq(teams.ownerId, targetUserId)).all(),
    db.select({ teamId: teamMemberships.teamId }).from(teamMemberships).where(eq(teamMemberships.userId, targetUserId)).all(),
    db.select({ email: userIdentities.email }).from(userIdentities).where(eq(userIdentities.userId, targetUserId)).all(),
    db.select({
      proEventId: proEvents.proEventId,
      type: proEvents.type,
      payload: proEvents.payload,
      createdAt: proEvents.createdAt,
    }).from(proEvents).where(eq(proEvents.userId, targetUserId)).orderBy(desc(proEvents.createdAt), desc(proEvents.proEventId)).limit(OVERSERVE_EVENTS_LIMIT).all(),
    db.select({
      dripEmailId: dripEmails.dripEmailId,
      sequence: dripEmails.sequence,
      stepIndex: dripEmails.stepIndex,
      status: dripEmails.status,
      lastSentAt: dripEmails.lastSentAt,
      nextSendAt: dripEmails.nextSendAt,
      completedAt: dripEmails.completedAt,
      createdAt: dripEmails.createdAt,
    }).from(dripEmails).where(eq(dripEmails.userId, targetUserId)).orderBy(desc(dripEmails.createdAt)).all(),
    db.select({
      notificationId: notifications.notificationId,
      publicId: notifications.publicId,
      kind: notifications.kind,
      title: notifications.title,
      body: notifications.body,
      payload: notifications.payload,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    }).from(notifications).where(and(eq(notifications.userId, targetUserId), gte(notifications.createdAt, cutoffDate))).orderBy(desc(notifications.createdAt), desc(notifications.notificationId)).limit(OVERSERVE_NOTIFICATIONS_LIMIT).all(),
    db.select({
      feedbackId: feedback.feedbackId,
      path: feedback.path,
      thumb: feedback.thumb,
      comment: feedback.comment,
      status: feedback.status,
      triageNote: feedback.triageNote,
      resolutionNote: feedback.resolutionNote,
      fixRef: feedback.fixRef,
      fixedAt: feedback.fixedAt,
      repliedAt: feedback.repliedAt,
      metadata: feedback.metadata,
      createdAt: feedback.createdAt,
    }).from(feedback).where(and(eq(feedback.userId, targetUserId), gte(feedback.createdAt, cutoffDate))).orderBy(desc(feedback.createdAt), desc(feedback.feedbackId)).limit(OVERSERVE_FRICTION_LIMIT).all(),
    db.select({
      runtimeErrorId: runtimeErrors.runtimeErrorId,
      level: runtimeErrors.level,
      name: runtimeErrors.name,
      description: runtimeErrors.description,
      error: runtimeErrors.error,
      ctx: runtimeErrors.ctx,
      requestId: runtimeErrors.requestId,
      path: runtimeErrors.path,
      createdAt: runtimeErrors.createdAt,
    }).from(runtimeErrors).where(and(eq(runtimeErrors.userId, targetUserId), gte(runtimeErrors.createdAt, cutoffMs))).orderBy(desc(runtimeErrors.createdAt), desc(runtimeErrors.runtimeErrorId)).limit(OVERSERVE_FRICTION_LIMIT).all(),
  ])

  const teamIds = [...new Set([
    user.currentTeamId,
    ...ownedTeams.map(row => row.teamId),
    ...memberTeams.map(row => row.teamId),
  ])]

  const recipientKeys = [...new Set([
    user.email,
    ...identities.map(row => row.email).filter((email): email is string => !!email),
  ].map(email => email.trim().toLowerCase()).filter(Boolean))]

  const siteRows = await db.select({
    id: sites.id,
    publicId: sites.publicId,
    teamId: sites.teamId,
    domain: sites.domain,
    property: sites.property,
    active: sites.active,
    gscdumpSiteId: sites.gscdumpSiteId,
    gscdumpSiteUrl: sites.gscdumpSiteUrl,
    gscdumpSyncStatus: sites.gscdumpSyncStatus,
    isSynced: sites.isSynced,
    lastSynced: sites.lastSynced,
    createdAt: sites.createdAt,
  }).from(sites).where(or(inArray(sites.teamId, teamIds), eq(sites.ownerId, targetUserId))).orderBy(desc(sites.createdAt)).all()

  const siteIds = siteRows.map(site => site.id)

  const [optoutRows, failedJobRows] = await Promise.all([
    recipientKeys.length
      ? db.select({
          channel: notificationOptouts.channel,
          category: notificationOptouts.category,
          optoutAt: notificationOptouts.optoutAt,
          source: notificationOptouts.source,
        }).from(notificationOptouts).where(inArray(notificationOptouts.recipientKey, recipientKeys)).all()
      : Promise.resolve([]),
    db.select({
      id: failedJobs.id,
      queue: failedJobs.queue,
      jobType: failedJobs.jobType,
      batchId: failedJobs.batchId,
      siteId: failedJobs.siteId,
      exception: failedJobs.exception,
      attempts: failedJobs.attempts,
      maxAttempts: failedJobs.maxAttempts,
      failedAt: failedJobs.failedAt,
    }).from(failedJobs).where(and(
      siteIds.length
        ? or(eq(failedJobs.userId, targetUserId), inArray(failedJobs.siteId, siteIds))
        : eq(failedJobs.userId, targetUserId),
      gte(failedJobs.failedAt, cutoffSec),
    )).orderBy(desc(failedJobs.failedAt)).limit(OVERSERVE_FRICTION_LIMIT).all(),
  ])

  return buildOverserveDossier({
    now,
    user,
    billing: billing ?? null,
    sites: siteRows,
    events: eventRows,
    dripEmails: dripRows,
    notifications: notificationRows,
    optouts: optoutRows,
    feedback: feedbackRows,
    failedJobs: failedJobRows,
    runtimeErrors: runtimeErrorRows,
  })
})
