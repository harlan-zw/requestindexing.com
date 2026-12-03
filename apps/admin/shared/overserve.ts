import type { OnboardingAnswers } from '#layers/pro-saas/shared/onboarding-answers'
import { parseStoredOnboardingAnswers } from '#layers/pro-saas/shared/onboarding-answers'
import { funnelTimestamp } from './funnel'

export const OVERSERVE_EVENTS_LIMIT = 50
export const OVERSERVE_NOTIFICATIONS_LIMIT = 50
export const OVERSERVE_FRICTION_LIMIT = 50
export const OVERSERVE_WINDOW_DAYS = 30
export const OVERSERVE_WINDOW_MS = OVERSERVE_WINDOW_DAYS * 86_400_000

const SENSITIVE_KEY_PATTERN = /secret|token|password|cookie|authorization|api[-_]?key|access[-_]?key|refresh[-_]?key|private[-_]?key|session|credential|hash/i
const MAX_SANITIZE_DEPTH = 6

export function normalizeOverserveTimestamp(value: unknown): string | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  return funnelTimestamp(value)
}

export function redactSecretPatterns(text: string): string {
  return text
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\bgsd_(?:user|partner)_[\w-]+/g, '[redacted]')
    .replace(/\bya29\.[\w.-]+/g, '[redacted]')
    .replace(/\b1\/\/[\w.-]+/g, '[redacted]')
}

export function sanitizeOverserveValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined)
    return null
  if (typeof value === 'string')
    return redactSecretPatterns(value)
  if (typeof value === 'number' || typeof value === 'boolean')
    return value
  if (value instanceof Date)
    return normalizeOverserveTimestamp(value)
  if (depth >= MAX_SANITIZE_DEPTH)
    return '[truncated]'
  if (Array.isArray(value))
    return value.map(item => sanitizeOverserveValue(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key))
        continue
      out[key] = sanitizeOverserveValue(entry, depth + 1)
    }
    return out
  }
  return null
}

export function sanitizeOverserveRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return null
  const sanitized = sanitizeOverserveValue(value)
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized))
    return null
  return sanitized as Record<string, unknown>
}

export function sanitizeJsonOrText(raw: string | null | undefined): unknown {
  if (raw == null)
    return null
  const trimmed = raw.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return sanitizeOverserveValue(JSON.parse(trimmed))
    }
    catch {
      // Fall back to string redaction when stored error/context is not valid JSON.
    }
  }
  return redactSecretPatterns(raw)
}

export interface OverserveUserRow {
  userId: number
  publicId: string
  email: string
  name: string
  createdAt: unknown
  lastLogin: unknown
  source: string | null
  currentTeamId: number
  gscdumpUserId: string | null
  gscdumpConnected: number | boolean
  onboardingCompletedAt: unknown
  onboardingAnswers: unknown
  onboardingAnswersClosedAt: unknown
}

export interface OverserveBillingRow {
  stripeStatus: string | null
  stripeCollectionMethod: string | null
  stripeCollectionPaused: boolean | null
  reconciledAt: unknown
}

export interface OverserveSiteRow {
  id: string
  publicId: string
  teamId: number
  domain: string | null
  property: string
  active: boolean
  gscdumpSiteId: string | null
  gscdumpSiteUrl: string | null
  gscdumpSyncStatus: string | null
  isSynced: boolean | null
  lastSynced: unknown
  createdAt: unknown
}

export interface OverserveEventRow {
  proEventId: number
  type: string
  payload: unknown
  createdAt: unknown
}

export interface OverserveDripRow {
  dripEmailId: number
  sequence: string
  stepIndex: number
  status: string
  lastSentAt: unknown
  nextSendAt: unknown
  completedAt: unknown
  createdAt: unknown
}

export interface OverserveNotificationRow {
  notificationId: number
  publicId: string
  kind: string
  title: string | null
  body: string | null
  payload: unknown
  readAt: unknown
  createdAt: unknown
}

export interface OverserveOptoutRow {
  channel: string
  category: string
  optoutAt: unknown
  source: string | null
}

export interface OverserveFeedbackRow {
  feedbackId: number
  path: string
  thumb: string | null
  comment: string | null
  status: string
  triageNote: string | null
  resolutionNote: string | null
  fixRef: string | null
  fixedAt: unknown
  repliedAt: unknown
  metadata: unknown
  createdAt: unknown
}

export interface OverserveFailedJobRow {
  id: string
  queue: string
  jobType: string
  batchId: string | null
  siteId: string | null
  exception: string
  attempts: number
  maxAttempts: number
  failedAt: unknown
}

export interface OverserveRuntimeErrorRow {
  runtimeErrorId: number
  level: string
  name: string
  description: string | null
  error: string | null
  ctx: string | null
  requestId: string | null
  path: string | null
  createdAt: unknown
}

export interface OverserveDossier {
  measuredAt: string
  user: {
    id: number
    publicId: string
    email: string
    name: string
    createdAt: string | null
    lastLoginAt: string | null
    source: string | null
    currentTeamId: number
    gscdumpUserId: string | null
    gscdumpConnected: boolean
    onboardingCompletedAt: string | null
    onboardingAnswersClosedAt: string | null
    onboardingAnswers: OnboardingAnswers | null
    plan: 'free' | 'paid'
    subscription: {
      status: string | null
      collectionMethod: string | null
      collectionPaused: boolean | null
      reconciledAt: string | null
    } | null
  }
  sites: Array<{
    id: string
    publicId: string
    teamId: number
    domain: string | null
    property: string
    url: string
    active: boolean
    gscdumpSiteId: string | null
    gscdumpSiteUrl: string | null
    gscdumpSyncStatus: string | null
    isSynced: boolean
    lastSyncedAt: string | null
    createdAt: string | null
  }>
  recentEvents: Array<{
    id: number
    type: string
    createdAt: string | null
    payload: Record<string, unknown> | null
  }>
  outbound: {
    dripEmails: Array<{
      id: number
      sequence: string
      stepIndex: number
      status: string
      lastSentAt: string | null
      nextSendAt: string | null
      completedAt: string | null
      createdAt: string | null
    }>
    notifications: Array<{
      id: number
      publicId: string
      kind: string
      title: string | null
      body: string | null
      payload: Record<string, unknown> | null
      readAt: string | null
      createdAt: string | null
    }>
    optouts: Array<{
      channel: string
      category: string
      optoutAt: string | null
      source: string | null
    }>
  }
  friction: {
    feedback: Array<{
      id: number
      path: string
      thumb: string | null
      comment: string | null
      status: string
      triageNote: string | null
      resolutionNote: string | null
      fixRef: string | null
      fixedAt: string | null
      repliedAt: string | null
      metadata: Record<string, unknown> | null
      createdAt: string | null
    }>
    failedJobs: Array<{
      id: string
      queue: string
      jobType: string
      batchId: string | null
      siteId: string | null
      exception: string
      attempts: number
      maxAttempts: number
      failedAt: string | null
    }>
    runtimeErrors: Array<{
      id: number
      level: string
      name: string
      description: string | null
      error: unknown
      ctx: unknown
      requestId: string | null
      path: string | null
      createdAt: string | null
    }>
  }
}

export function buildOverserveDossier(input: {
  now: number
  user: OverserveUserRow
  billing: OverserveBillingRow | null
  sites: readonly OverserveSiteRow[]
  events: readonly OverserveEventRow[]
  dripEmails: readonly OverserveDripRow[]
  notifications: readonly OverserveNotificationRow[]
  optouts: readonly OverserveOptoutRow[]
  feedback: readonly OverserveFeedbackRow[]
  failedJobs: readonly OverserveFailedJobRow[]
  runtimeErrors: readonly OverserveRuntimeErrorRow[]
}): OverserveDossier {
  const isPaid = input.billing?.stripeStatus === 'active' || input.billing?.stripeStatus === 'trialing'

  return {
    measuredAt: new Date(input.now).toISOString(),
    user: {
      id: input.user.userId,
      publicId: input.user.publicId,
      email: input.user.email,
      name: input.user.name,
      createdAt: normalizeOverserveTimestamp(input.user.createdAt),
      lastLoginAt: normalizeOverserveTimestamp(input.user.lastLogin),
      source: input.user.source,
      currentTeamId: input.user.currentTeamId,
      gscdumpUserId: input.user.gscdumpUserId,
      gscdumpConnected: Boolean(input.user.gscdumpConnected),
      onboardingCompletedAt: normalizeOverserveTimestamp(input.user.onboardingCompletedAt),
      onboardingAnswersClosedAt: normalizeOverserveTimestamp(input.user.onboardingAnswersClosedAt),
      onboardingAnswers: parseStoredOnboardingAnswers(input.user.onboardingAnswers),
      plan: isPaid ? 'paid' : 'free',
      subscription: input.billing
        ? {
            status: input.billing.stripeStatus,
            collectionMethod: input.billing.stripeCollectionMethod,
            collectionPaused: input.billing.stripeCollectionPaused,
            reconciledAt: normalizeOverserveTimestamp(input.billing.reconciledAt),
          }
        : null,
    },
    sites: input.sites.map(site => ({
      id: site.id,
      publicId: site.publicId,
      teamId: site.teamId,
      domain: site.domain,
      property: site.property,
      url: site.gscdumpSiteUrl ?? site.domain ?? site.property,
      active: Boolean(site.active),
      gscdumpSiteId: site.gscdumpSiteId,
      gscdumpSiteUrl: site.gscdumpSiteUrl,
      gscdumpSyncStatus: site.gscdumpSyncStatus,
      isSynced: Boolean(site.isSynced),
      lastSyncedAt: normalizeOverserveTimestamp(site.lastSynced),
      createdAt: normalizeOverserveTimestamp(site.createdAt),
    })),
    recentEvents: input.events.slice(0, OVERSERVE_EVENTS_LIMIT).map(row => ({
      id: row.proEventId,
      type: row.type,
      createdAt: normalizeOverserveTimestamp(row.createdAt),
      payload: sanitizeOverserveRecord(row.payload),
    })),
    outbound: {
      dripEmails: input.dripEmails.map(row => ({
        id: row.dripEmailId,
        sequence: row.sequence,
        stepIndex: row.stepIndex,
        status: row.status,
        lastSentAt: normalizeOverserveTimestamp(row.lastSentAt),
        nextSendAt: normalizeOverserveTimestamp(row.nextSendAt),
        completedAt: normalizeOverserveTimestamp(row.completedAt),
        createdAt: normalizeOverserveTimestamp(row.createdAt),
      })),
      notifications: input.notifications.slice(0, OVERSERVE_NOTIFICATIONS_LIMIT).map(row => ({
        id: row.notificationId,
        publicId: row.publicId,
        kind: row.kind,
        title: row.title,
        body: row.body,
        payload: sanitizeOverserveRecord(row.payload),
        readAt: normalizeOverserveTimestamp(row.readAt),
        createdAt: normalizeOverserveTimestamp(row.createdAt),
      })),
      optouts: input.optouts.map(row => ({
        channel: row.channel,
        category: row.category,
        optoutAt: normalizeOverserveTimestamp(row.optoutAt),
        source: row.source,
      })),
    },
    friction: {
      feedback: input.feedback.slice(0, OVERSERVE_FRICTION_LIMIT).map(row => ({
        id: row.feedbackId,
        path: row.path,
        thumb: row.thumb,
        comment: row.comment,
        status: row.status,
        triageNote: row.triageNote,
        resolutionNote: row.resolutionNote,
        fixRef: row.fixRef,
        fixedAt: normalizeOverserveTimestamp(row.fixedAt),
        repliedAt: normalizeOverserveTimestamp(row.repliedAt),
        metadata: sanitizeOverserveRecord(row.metadata),
        createdAt: normalizeOverserveTimestamp(row.createdAt),
      })),
      failedJobs: input.failedJobs.slice(0, OVERSERVE_FRICTION_LIMIT).map(row => ({
        id: row.id,
        queue: row.queue,
        jobType: row.jobType,
        batchId: row.batchId,
        siteId: row.siteId,
        exception: redactSecretPatterns(row.exception),
        attempts: row.attempts,
        maxAttempts: row.maxAttempts,
        failedAt: normalizeOverserveTimestamp(row.failedAt),
      })),
      runtimeErrors: input.runtimeErrors.slice(0, OVERSERVE_FRICTION_LIMIT).map(row => ({
        id: row.runtimeErrorId,
        level: row.level,
        name: row.name,
        description: row.description ? redactSecretPatterns(row.description) : null,
        error: sanitizeJsonOrText(row.error),
        ctx: sanitizeJsonOrText(row.ctx),
        requestId: row.requestId,
        path: row.path,
        createdAt: normalizeOverserveTimestamp(row.createdAt),
      })),
    },
  }
}
