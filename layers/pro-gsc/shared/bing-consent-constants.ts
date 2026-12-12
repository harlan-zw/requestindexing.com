/**
 * The return URL query param that names one consent attempt. The confirm
 * takes the verifier only for this attempt, so a late return from an older
 * consent cannot spend a newer consent's verifier.
 */
export const BING_CONSENT_ATTEMPT_PARAM = 'bingAttempt'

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
