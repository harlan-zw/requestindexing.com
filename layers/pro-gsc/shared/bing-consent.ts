// gscdump ADR-0049: a partner Bing consent finishes only in the browser that
// started it. gscdump returns that browser to Integrations with
// `?bing=confirm&handoff=<h>`, and this app's server pairs the handoff with
// the verifier it stored server-side for the same browser session.

import type { BingAuthorizationConfirmResultV1 } from '@gscdump/contracts/v1/http'
import { z } from 'zod'

/**
 * The return URL query param that names one consent attempt. The confirm
 * takes the verifier only for this attempt, so a late return from an older
 * consent cannot spend a newer consent's verifier.
 */
export const BING_CONSENT_ATTEMPT_PARAM = 'bingAttempt'

/** 16 random bytes as unpadded base64url. */
export const bingConsentAttemptSchema = z.string().regex(/^[\w-]{22}$/)

export const bingConsentConfirmRequestSchema = z.object({
  attempt: bingConsentAttemptSchema,
  handoff: z.string().min(1).max(128),
}).strict()
export type BingConsentConfirmRequest = z.infer<typeof bingConsentConfirmRequestSchema>

/**
 * The return states Integrations already shows (`?bing=` plus `reason`), so
 * a confirmed consent uses the same messages as every earlier return.
 */
export type BingConsentConfirmOutcome
  = | { bing: 'connected' }
    | { bing: 'verification-required' }
    | { bing: 'error', reason: string }

/** No matching verifier or handoff: this browser cannot finish the consent. */
export const BING_CONSENT_UNCONFIRMED: BingConsentConfirmOutcome = { bing: 'error', reason: 'invalid-state' }

/** The confirm request got no answer. This consent cannot finish. */
export const BING_CONSENT_CONFIRM_FAILED: BingConsentConfirmOutcome = { bing: 'error', reason: 'oauth-failed' }

/**
 * Map gscdump's confirm result to a return state. Every failure needs a new
 * authorization: the held Microsoft code is spent or expired either way.
 * `handoff-invalid` and `grant-rejected` read as an expired request.
 */
export function bingConsentConfirmOutcome(result: BingAuthorizationConfirmResultV1): BingConsentConfirmOutcome {
  if (result._tag === 'linked')
    return result.site.state._tag === 'verification-required' ? { bing: 'verification-required' } : { bing: 'connected' }
  switch (result.reason) {
    case 'handoff-invalid':
    case 'grant-rejected':
      return BING_CONSENT_UNCONFIRMED
    default:
      return { bing: 'error', reason: result.reason }
  }
}
