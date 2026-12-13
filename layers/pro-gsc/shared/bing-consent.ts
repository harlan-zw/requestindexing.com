// gscdump ADR-0049: a partner Bing consent finishes only in the browser that
// started it. gscdump returns that browser to Integrations with
// `?bing=confirm&handoff=<h>`, and this app's server pairs the handoff with
// the verifier it stored server-side for the same browser session.

import type { BingAuthorizationConfirmResultV1 } from '@gscdump/contracts/v1/http'
import type { BingConsentConfirmOutcome } from './bing-consent-constants'
import { z } from 'zod'
import {
  BING_CONSENT_ATTEMPT_PARAM,
  BING_CONSENT_CONFIRM_FAILED,
  BING_CONSENT_UNCONFIRMED,
} from './bing-consent-constants'

export type { BingConsentConfirmOutcome }
export { BING_CONSENT_ATTEMPT_PARAM, BING_CONSENT_CONFIRM_FAILED, BING_CONSENT_UNCONFIRMED }

/** 16 random bytes as unpadded base64url. */
export const bingConsentAttemptSchema = z.string().regex(/^[\w-]{22}$/)

export const bingConsentConfirmRequestSchema = z.object({
  attempt: bingConsentAttemptSchema,
  handoff: z.string().min(1).max(128),
}).strict()
export type BingConsentConfirmRequest = z.infer<typeof bingConsentConfirmRequestSchema>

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
