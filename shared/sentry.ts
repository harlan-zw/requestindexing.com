import { DATAFORSEO_UNAVAILABLE_MESSAGE } from './dataforseo.ts'

// Error report redaction does not run on spans. Omit request data at collection.
export const sentryDataCollection = 'none'

export const SENTRY_DSN = 'https://285c1e24a3cb947359ebc30e95ad7746@o4510507748163584.ingest.us.sentry.io/4511887363080192'

/**
 * The Report Policy `@harlan-zw/nuxt-sentry` enforces for this site. A 404 is
 * an answer the app gives on purpose: the guide page for a missing guide, the
 * early 404 for a path no page matches, and the `/_og` middleware for a stale
 * social card. So it never reports. The client list keeps the module
 * defaults: 401 and 403 are an expired session racing the login redirect.
 *
 * The provider-outage 503 is also an answer given on purpose: `siteSearch`
 * throws it with `DATAFORSEO_UNAVAILABLE_MESSAGE` once DataForSEO outlives its
 * retries. The provider failure rides as the cause, and the spend ledger and
 * `logWarn` keep it observable, so the message never reports.
 */
export const reportPolicy = {
  dropServerStatus: [404],
  dropClientStatus: [401, 403, 404],
  ignoreErrors: [DATAFORSEO_UNAVAILABLE_MESSAGE],
}

/**
 * HTTP status carried by an error, across the shapes this app produces:
 * `statusCode` on an H3Error, `status` on a fetch failure, and `data.statusCode`
 * on a NuxtError serialised across the SSR boundary.
 */
export function errorStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object')
    return undefined

  const record = error as {
    statusCode?: unknown
    status?: unknown
    data?: { statusCode?: unknown } | null
    cause?: unknown
  }

  const candidates = [record.statusCode, record.status, record.data?.statusCode]
  const status = candidates.find(value => typeof value === 'number') as number | undefined
  if (status !== undefined)
    return status

  return record.cause && record.cause !== error ? errorStatusCode(record.cause) : undefined
}
