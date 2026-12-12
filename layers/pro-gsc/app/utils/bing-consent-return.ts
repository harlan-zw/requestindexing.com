import type { BingConsentConfirmOutcome, BingConsentConfirmRequest } from '#layers/pro-gsc/shared/bing-consent'
import { withQuery } from 'ufo'
import { BING_CONSENT_ATTEMPT_PARAM, BING_CONSENT_CONFIRM_FAILED, BING_CONSENT_UNCONFIRMED } from '#layers/pro-gsc/shared/bing-consent-constants'

type QueryValue = string | null | undefined | (string | null)[]

export interface BingConsentReturnLocation {
  path: string
  query: Record<string, QueryValue>
  hash: string
}

export interface BingConsentReturnPorts {
  /** Replace the address bar URL without a navigation or a request. */
  replaceUrl: (url: string) => void
  /** POST the handoff to this app's confirm route. */
  confirm: (request: BingConsentConfirmRequest) => Promise<BingConsentConfirmOutcome>
}

function single(value: QueryValue): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** gscdump ADR-0049 returns a partner consent with `?bing=confirm&handoff=`. */
export function isBingConsentReturn(query: Record<string, QueryValue>): boolean {
  return query.bing === 'confirm'
}

/**
 * Finish a Bing consent on the page it returned to.
 *
 * The handoff leaves the address bar before anything else runs, so no later
 * request, history entry, or copied link carries it. Then the browser posts
 * it to the confirm route, which pairs it with this session's verifier. The
 * result becomes the `?bing=` state the Bing card already shows.
 */
export async function completeBingConsentReturn(
  location: BingConsentReturnLocation,
  ports: BingConsentReturnPorts,
): Promise<BingConsentReturnLocation> {
  const handoff = single(location.query.handoff)
  const attempt = single(location.query[BING_CONSENT_ATTEMPT_PARAM])
  const { handoff: _handoff, [BING_CONSENT_ATTEMPT_PARAM]: _attempt, bing: _bing, reason: _reason, ...rest } = location.query
  ports.replaceUrl(`${withQuery(location.path, rest)}${location.hash}`)

  const outcome = handoff && attempt
    ? await ports.confirm({ attempt, handoff }).catch(() => BING_CONSENT_CONFIRM_FAILED)
    : BING_CONSENT_UNCONFIRMED
  return { path: location.path, query: { ...rest, ...outcome }, hash: location.hash }
}
