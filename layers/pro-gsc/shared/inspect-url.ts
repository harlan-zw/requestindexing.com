export type InspectUrlValidationErrorReason = 'empty' | 'whitespace' | 'invalid'

export type InspectUrlValidationResult
  = | { _tag: 'Ok', url: string }
    | { _tag: 'Err', reason: InspectUrlValidationErrorReason, message: string }

export type InspectUrlsValidationResult
  = | { _tag: 'Ok', urls: string[] }
    | { _tag: 'Err', reason: InspectUrlValidationErrorReason, message: string }

export const INSPECT_URL_ERRORS = {
  empty: 'Enter a URL to inspect.',
  whitespace: 'Remove spaces from the URL before inspecting it.',
  invalid: 'Enter an http or https URL without spaces, a username, or a password.',
} as const

/**
 * Trim leading/trailing whitespace and reject URLs containing raw interior
 * whitespace or invalid http(s) structure before spending live URL Inspection
 * quota. `URL.canParse` / `new URL` silently percent-encode raw spaces to `%20`,
 * which otherwise inspects typo URLs.
 */
export function validateInspectUrl(input: unknown): InspectUrlValidationResult {
  if (typeof input !== 'string')
    return { _tag: 'Err', reason: 'invalid', message: INSPECT_URL_ERRORS.invalid }

  const trimmed = input.trim()
  if (!trimmed)
    return { _tag: 'Err', reason: 'empty', message: INSPECT_URL_ERRORS.empty }

  if (/\s/.test(trimmed))
    return { _tag: 'Err', reason: 'whitespace', message: INSPECT_URL_ERRORS.whitespace }

  if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed))
    return { _tag: 'Err', reason: 'invalid', message: INSPECT_URL_ERRORS.invalid }

  const parsed = new URL(trimmed)
  if (!parsed.hostname || parsed.username || parsed.password)
    return { _tag: 'Err', reason: 'invalid', message: INSPECT_URL_ERRORS.invalid }

  parsed.hash = ''
  return { _tag: 'Ok', url: parsed.href }
}

/** Validate and trim a batch of URLs for live URL Inspection. */
export function validateInspectUrls(inputs: readonly unknown[]): InspectUrlsValidationResult {
  if (!inputs.length)
    return { _tag: 'Err', reason: 'empty', message: INSPECT_URL_ERRORS.empty }

  const urls: string[] = []
  for (const input of inputs) {
    const result = validateInspectUrl(input)
    if (result._tag === 'Err')
      return result
    urls.push(result.url)
  }
  return { _tag: 'Ok', urls }
}
