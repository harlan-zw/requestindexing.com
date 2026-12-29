import type { AccountStatus } from '@gscdump/contracts'
import type { GscReconnectReason } from '../gsc-integration-state'
import type { SiteAccessLoss } from '../site-access'
import { SITE_ACCESS_LOSS_COPY } from '../site-access'

/** Wait 24 hours before emailing so brief Google auth blips do not spam users. */
export const GSC_CONNECTION_LOST_THRESHOLD_MS = 24 * 60 * 60 * 1000

/** Wait 30 days between connection-lost emails across separate episodes. */
export const GSC_CONNECTION_LOST_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000

/** Dedupe window for per-property `site.auth.failed` emails in KV. */
export const SITE_AUTH_FAILED_DEDUPE_TTL_SECONDS = 30 * 24 * 60 * 60

export type GscConnectionLostDecision
  = | { _tag: 'noop' }
    | { _tag: 'started', failingSince: Date }
    | { _tag: 'notify', reason: GscReconnectReason, failingSince: Date }
    | { _tag: 'recovered' }

export interface GscConnectionLostInput {
  accountStatus: AccountStatus
  failingSince: Date | null
  lastNotifiedAt: Date | null
  now: Date
}

export interface GscTransactionalEmail {
  subject: string
  textBody: string
}

function isAuthReconnectReason(status: AccountStatus): status is GscReconnectReason {
  return status === 'reauth_required' || status === 'refresh_missing'
}

/**
 * Pure state machine for account-level Search Console auth failures.
 *
 * - First `reauth_required` / `refresh_missing` opens an episode (`started`).
 * - Once open for at least 24 hours, sends one email (`notify`) unless this
 *   episode was already notified or another episode notified within 30 days.
 * - Observing `ready` clears any open episode (`recovered`).
 */
export function decideGscConnectionLostEpisode(input: GscConnectionLostInput): GscConnectionLostDecision {
  const { accountStatus, failingSince, lastNotifiedAt, now } = input

  if (accountStatus === 'ready')
    return failingSince ? { _tag: 'recovered' } : { _tag: 'noop' }

  if (!isAuthReconnectReason(accountStatus))
    return { _tag: 'noop' }

  if (!failingSince)
    return { _tag: 'started', failingSince: now }

  if (now.getTime() - failingSince.getTime() < GSC_CONNECTION_LOST_THRESHOLD_MS)
    return { _tag: 'noop' }

  if (lastNotifiedAt) {
    // At most one email per failing episode, and 30 days across separate episodes.
    if (lastNotifiedAt.getTime() >= failingSince.getTime())
      return { _tag: 'noop' }
    if (now.getTime() - lastNotifiedAt.getTime() < GSC_CONNECTION_LOST_COOLDOWN_MS)
      return { _tag: 'noop' }
  }

  return { _tag: 'notify', reason: accountStatus, failingSince }
}

/** Required account email when Search Console stops accepting the stored grant. */
export function gscConnectionLostEmail(input: {
  reason: GscReconnectReason
  integrationsUrl: string
}): GscTransactionalEmail {
  const cause = input.reason === 'refresh_missing'
    ? 'Google did not keep a refresh token for your Search Console connection.'
    : 'Google stopped accepting your Search Console connection.'

  return {
    subject: 'Reconnect Google Search Console in Request Indexing',
    textBody: `${cause} Request Indexing stopped updating your Search Console data.\n\nReconnect Google Search Console to resume data collection: ${input.integrationsUrl}\n\nRequest Indexing\n`,
  }
}

/** KV dedupe key for one user and one gscdump site. */
export function siteAuthFailedDedupeKey(userId: number, gscdumpSiteId: string): string {
  return `site-auth-failed:${userId}:${gscdumpSiteId}`
}

/** Pick the clearest human-readable label for a property that lost access. */
export function resolveSiteAuthFailedLabel(input: {
  domain?: string | null
  gscdumpSiteUrl?: string | null
  property?: string | null
  eventSiteUrl?: unknown
}): string {
  const candidates = [
    input.domain,
    input.gscdumpSiteUrl,
    input.property,
    typeof input.eventSiteUrl === 'string' ? input.eventSiteUrl : null,
  ]
  for (const value of candidates) {
    const trimmed = value?.trim()
    if (trimmed)
      return trimmed
  }
  return 'your Site'
}

/** Required account email when a property loses Search Console access (`site.auth.failed`). */
export function siteAuthFailedEmail(input: {
  siteLabel: string
  loss: SiteAccessLoss | null
  integrationsUrl: string
}): GscTransactionalEmail {
  if (input.loss) {
    const { title, description } = SITE_ACCESS_LOSS_COPY[input.loss]
    return {
      subject: `${title} for ${input.siteLabel}`,
      textBody: `${input.siteLabel}\n\n${description}\n\nOn Integrations, select Manage Sites. Open the affected Site and select Check again.\n${input.integrationsUrl}\n\nRequest Indexing\n`,
    }
  }

  return {
    subject: `Search Console access lost for ${input.siteLabel}`,
    textBody: `Google Search Console rejected access for ${input.siteLabel}. Request Indexing stopped updating data for this Site.\n\nCheck your property access in Search Console or reconnect your Google account: ${input.integrationsUrl}\n\nRequest Indexing\n`,
  }
}
