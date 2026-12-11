// Partner webhook receiver for gscdump.com.
//
// This is the URL we register with every site (`getGscdumpWebhookUrl`), so it
// must accept the canonical envelope for every event gscdump can deliver, not
// just sync completion.
//
// Auth is the HMAC in `X-GSCDump-Signature` over the exact request bytes, keyed
// by the partner webhook secret. gscdump sends no API key on deliveries, so a
// key comparison would reject every real webhook.
//
// Deliveries are invalidation signals, not state: we dedupe by delivery id,
// resolve the local rows, and re-read authoritative state from the partner API
// (via the onboarding reconcile) rather than building state from the payload.
// `user.allowance.notice` is the one exception: it is a message to a person,
// and this app sends it as an email.
//
// `site.indexing.ready` also records the first-verdicts email for the Site. The
// 10-minute `email:process-drips` task reads Google's verdicts and sends it, so
// this handler stays fast and a repeat delivery records nothing new.

import type { CanonicalWebhookEnvelope } from '@gscdump/contracts'
import type { H3Event } from 'h3'
import type { DeliveryClaims } from '#layers/pro-gsc/server/utils/gscdump-webhook-receiver'
import { WEBHOOK_SIGNATURE_HEADER } from '@gscdump/sdk/webhook'
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm'
import { sendEmail } from '~~/layers/core/server/utils/email'
import { logWarn } from '~~/shared/logging'
import { dispatchEvent } from '#domain-events/server'
import { deliverAllowanceNotice, deliverSiteAuthFailedNotice, receiveGscdumpDelivery } from '#layers/pro-gsc/server/utils/gscdump-webhook-receiver'
import { scheduleGscdumpOnboardingReconcile } from '#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding'
import { resolveSiteAuthFailedLabel, SITE_AUTH_FAILED_DEDUPE_TTL_SECONDS } from '#layers/pro-gsc/shared/utils/gsc-connection-lost'
import { syncStatusPatch } from '#layers/pro-gsc/shared/utils/gscdump-webhook'
import { sites, users } from '#layers/pro-saas/server/database'
import { enrolFirstVerdictsDrip } from '#layers/pro-saas/server/utils/drip-sequences'

// Events that mean "the account or property state moved"; re-read lifecycle so
// onboarding converges without waiting for the reconcile cron.
const RECONCILE_EVENTS = new Set<CanonicalWebhookEnvelope['event']>([
  'user.lifecycle.changed',
  'site.lifecycle.changed',
  'site.analytics.ready',
  'site.indexing.ready',
  'site.auth.failed',
])

const DEDUPE_TTL_SECONDS = 60 * 60 * 24

function cacheClaims(storage: ReturnType<typeof useStorage>): DeliveryClaims {
  const key = (deliveryId: string) => `gscdump:webhook:${deliveryId}`
  return {
    claim: async (deliveryId, occurredAt) => {
      if (await storage.hasItem(key(deliveryId)))
        return false
      await storage.setItem(key(deliveryId), occurredAt, { ttl: DEDUPE_TTL_SECONDS })
      return true
    },
    release: deliveryId => storage.removeItem(key(deliveryId)),
  }
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const secret = config.gscdump?.webhookSecret
  if (!secret) {
    // Fail closed. Accepting unsigned deliveries would let anyone who learns
    // the URL drive reconciles for arbitrary users.
    throw createError({ statusCode: 500, message: 'NUXT_GSCDUMP_WEBHOOK_SECRET not configured' })
  }

  const raw = await readRawBody(event, 'utf8')
  if (!raw)
    throw createError({ statusCode: 400, message: 'Empty webhook body' })

  // Verify, parse, then dedupe by delivery id (`receiveGscdumpDelivery`).
  // Retries reuse the delivery id, so a second arrival of work we already did
  // is a no-op rather than a duplicate reconcile or a second email.
  const claims = cacheClaims(useStorage('cache'))
  const receipt = await receiveGscdumpDelivery({
    raw,
    signature: getHeader(event, WEBHOOK_SIGNATURE_HEADER) ?? null,
    secret,
  }, claims)

  switch (receipt._tag) {
    case 'InvalidSignature':
      logWarn('gscdump.proxy.failed', new Error('invalid gscdump webhook signature'), { stage: 'webhook_signature' })
      throw createError({ statusCode: 401, message: 'Invalid webhook signature' })
    case 'Malformed':
      logWarn('gscdump.proxy.failed', new Error(receipt.reason), { stage: 'webhook_parse' })
      throw createError({ statusCode: 400, message: 'Malformed webhook envelope' })
    case 'Duplicate':
      return { ok: true, deduped: true }
  }

  const { envelope } = receipt
  // A delivery whose local work fails gives its claim back, so gscdump's retry
  // runs it again instead of reading as a duplicate of work never done.
  return applyDelivery(event, envelope).catch(async (error: unknown) => {
    await claims.release(envelope.deliveryId)
    throw error
  })
})

async function applyDelivery(event: H3Event, envelope: CanonicalWebhookEnvelope) {
  const db = useDrizzle(event)

  // gscdump sends no email to a metered partner's user. This delivery is the
  // whole notice, so this app sends its own. A failed send gives the claim
  // back, so gscdump's retry sends it again.
  if (envelope.event === 'user.allowance.notice') {
    const outcome = await deliverAllowanceNotice(envelope.data, {
      findRecipient: gscdumpUserId => db.query.users.findFirst({
        columns: { email: true },
        where: eq(users.gscdumpUserId, gscdumpUserId),
      }).then(user => user ?? null),
      // No switch check. NUXT_ONBOARDING_DRIP_ENABLED holds back the onboarding
      // drip and NUXT_NOTIFICATIONS_ENABLED holds back the daily sync. Neither
      // holds back a Free allowance email.
      send: sendEmail,
      manageSitesUrl: `${getRequestURL(event).origin}/pro/dashboard/sites`,
    })
    if (outcome._tag === 'UnknownUser') {
      logWarn('webhook.allowance_notice_unknown_user', new Error('unknown gscdump user'), {
        gscdumpUserId: envelope.data.userId,
        meter: envelope.data.meter,
      })
    }
    // Dev observability: a local run sends nothing.
    if (outcome._tag === 'Skipped')
      console.warn(`[webhooks/gscdump] allowance email not sent (${outcome.reason})`)
    // Only a dev server lands here. A deployed Worker without the binding
    // throws, so the claim goes back and gscdump's retry sends the notice.
    if (outcome._tag === 'NotConfigured')
      logWarn('email.not_configured', new Error('The EMAIL binding is not set'), { stage: 'allowance_notice' })
    return { ok: true, notice: outcome }
  }

  // Every Site linked to the gscdump site. The link is unique per Team, not
  // globally, so a property linked in two Teams has a Site in each.
  const linkedSites = envelope.siteId
    ? await db.select({
        id: sites.id,
        domain: sites.domain,
        gscdumpSiteUrl: sites.gscdumpSiteUrl,
        property: sites.property,
      }).from(sites).where(eq(sites.gscdumpSiteId, envelope.siteId))
    : []
  const linkedSiteIds = linkedSites.map(row => row.id)

  const localUser = envelope.userId
    ? await db.query.users.findFirst({
        columns: { userId: true, currentTeamId: true, email: true },
        where: eq(users.gscdumpUserId, envelope.userId),
      })
    : undefined

  if (!localUser) {
    // Not an error on our side: ack so gscdump stops retrying. It usually means a
    // stale registration pointing at us, and gscdump sends no user for a Site it
    // holds without one, so the trail names that Site and its local links.
    logWarn('webhook.delivery_unknown_user', new Error('unknown gscdump user'), {
      gscdumpUserId: envelope.userId,
      gscdumpSiteId: envelope.siteId ?? null,
      linkedSites: linkedSiteIds.length,
      event: envelope.event,
    })
    return { ok: true, unknownUser: true }
  }

  // Mirror the delivery onto the local site row so the dashboard reflects sync
  // state immediately, without waiting for the reconcile to finish its
  // authoritative lifecycle re-read. Recovered from the hand-rolled receiver
  // this route replaced, whose own event names never matched a real delivery.
  //
  // gscdump stamps `occurredAt` once and resends it on every retry. A status
  // older than the last one applied is skipped, so a late retry cannot undo a
  // newer status. A delivery with the same time still applies. A completed
  // sync is a fact whatever its order, so `isSynced` and `lastSynced` always apply.
  const patch = envelope.siteId && linkedSiteIds.length ? syncStatusPatch(envelope, Date.now()) : null
  if (patch && envelope.siteId) {
    const { isSynced, lastSynced, ...status } = patch
    const eventAt = Date.parse(envelope.occurredAt)
    await db.update(sites)
      .set({ ...status, gscdumpStatusEventAt: eventAt })
      .where(and(
        eq(sites.gscdumpSiteId, envelope.siteId),
        or(isNull(sites.gscdumpStatusEventAt), lte(sites.gscdumpStatusEventAt, eventAt)),
      ))
    if (isSynced && lastSynced !== undefined) {
      await db.update(sites)
        .set({ isSynced: true, lastSynced: sql`max(coalesce(${sites.lastSynced}, 0), ${lastSynced})` })
        .where(eq(sites.gscdumpSiteId, envelope.siteId))
    }
  }

  // gscdump skips its first inspection email for a partner's Site and sends
  // this event instead (gscdump.com #1831). Record one first-verdicts email
  // per linked Site whose Team the delivery user owns or belongs to. A rollup
  // with 0 inspected URLs is not a first snapshot, as gscdump ignores empty
  // rollups. A failed write throws, so the claim goes back and gscdump's
  // retry records it.
  if (envelope.event === 'site.indexing.ready' && envelope.data.totalUrls !== 0) {
    for (const site of linkedSites) {
      await enrolFirstVerdictsDrip(
        { db, onboardingDripEnabled: useRuntimeConfig().onboardingDripEnabled, now: new Date() },
        { userId: localUser.userId, siteId: site.id },
      )
    }
  }

  // gscdump skips emailing partner-managed users on `site.auth.failed`. Send
  // one deduped property permission-lost email per user and site.
  if (envelope.event === 'site.auth.failed' && envelope.siteId && localUser.email) {
    const rolloutStorage = useStorage('gscdump-rollout')
    const primarySite = linkedSites[0]
    const outcome = await deliverSiteAuthFailedNotice(envelope, {
      findRecipient: async () => ({ userId: localUser.userId, email: localUser.email }),
      findSiteLabel: async () => primarySite
        ? resolveSiteAuthFailedLabel({
            domain: primarySite.domain,
            gscdumpSiteUrl: primarySite.gscdumpSiteUrl,
            property: primarySite.property,
          })
        : null,
      dedupe: {
        hasSent: key => rolloutStorage.hasItem(key),
        markSent: (key, sentAt) => rolloutStorage.setItem(key, sentAt, { ttl: SITE_AUTH_FAILED_DEDUPE_TTL_SECONDS }),
      },
      send: sendEmail,
      integrationsUrl: `${getRequestURL(event).origin}/pro/dashboard/integrations`,
    })
    if (outcome._tag === 'NotConfigured')
      logWarn('email.not_configured', new Error('The EMAIL binding is not set'), { stage: 'site_auth_failed' })
  }

  if (RECONCILE_EVENTS.has(envelope.event)) {
    scheduleGscdumpOnboardingReconcile(event, {
      userId: localUser.userId,
      gscdumpUserId: envelope.userId!,
    })
  }

  for (const siteId of linkedSiteIds.length ? linkedSiteIds : [null]) {
    await dispatchEvent('pro:gsc:webhook', {
      event,
      envelope,
      userId: localUser.userId,
      siteId,
    }).catch((err: unknown) => logWarn('webhook.side_effect_failed', err, { event: envelope.event }))
  }

  return { ok: true }
}
