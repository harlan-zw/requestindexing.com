// gscdump.com Partner API client (Nuxt server adapter).
//
// Frozen public-v1 operations use the registry-driven SDK. The legacy client
// is kept only as a source of parameter types for the handful of user-management
// operations below; every request now goes through the v1 client.

import type {
  BuilderStateWire,
  CanonicalWebhookEventType,
  DataDetailOptions,
  DataQueryOptions,
  EntitlementRefusal,
  GscdumpAvailableSite,
  IndexingDiagnosticsParams,
  IndexingUrlsParams,
  RegisterPartnerUserParams,
  UpdatePartnerUserTokensParams,
} from '@gscdump/contracts'
import type { SiteVersionCandidate, SiteVersionIdentity, SiteVersionIdentityResponse, SiteVersionPreview } from '@gscdump/contracts/partner'
import type { PartnerSiteRegistrationV1Response, PartnerUserEntitlementsV1 } from '@gscdump/contracts/v1'
import type {
  GscdumpDataDetailResponse,
  GscdumpDataResponse,
  GscdumpSyncStatusResponse,
  PartnerLifecycleResponse,
  PartnerLifecycleSite,
} from '../../shared/gscdump-api'
import { GSCDUMP_ONBOARDING_CONTRACT_VERSION, parseEntitlementRefusal } from '@gscdump/contracts'
import { withDefaultSearchType } from '@gscdump/sdk/hosted-query'
import {
  findLifecycleSite as findSdkLifecycleSite,
  lifecycleSiteToSyncStatus as lifecycleSdkSiteToSyncStatus,
} from '@gscdump/sdk/lifecycle'
import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { registeredSiteHostMatches } from '#layers/pro-gsc/shared/registered-site-host'
import { refusalMessage } from '../../shared/entitlement-copy'

import { createGscdumpPublicV1Client } from './gscdump-origin'

export type { GscdumpAvailableSite }

// gscdump rejects an event its deployed contracts do not know, so a newer SDK pin must not widen this list.
// A Billing-owner notice such as `user.allowance.notice` is not a Site event.
const SITE_WEBHOOK_EVENTS = [
  'user.lifecycle.changed',
  'site.lifecycle.changed',
  'site.analytics.ready',
  'site.indexing.ready',
  'site.auth.failed',
  'job.failed',
] as const satisfies readonly CanonicalWebhookEventType[]

/**
 * The outcome of `partner.users.sites.create`. An entitlement refusal is an
 * expected answer once the partner is metered, so it is a value, not a throw.
 */
export type SiteRegistrationResult
  = | { _tag: 'Registered', registration: PartnerSiteRegistrationV1Response['data'] }
    | { _tag: 'Refused', refusal: EntitlementRefusal }

/**
 * Whether this app's partner key can read a gscdump Site. gscdump answers
 * `site_not_found` for a Site that another partner or gscdump.com registered,
 * and for a deleted Site.
 */
export type GscdumpSiteAccess
  = | { _tag: 'Readable' }
    | { _tag: 'NotFound' }

export { registeredSiteHostMatches }

export function findLifecycleSite(lifecycle: PartnerLifecycleResponse, siteIdOrPropertyUrl: string): PartnerLifecycleSite | null {
  return findSdkLifecycleSite(lifecycle as never, siteIdOrPropertyUrl) as PartnerLifecycleSite | null
}

export function lifecycleSiteToSyncStatus(site: PartnerLifecycleSite): ReturnType<typeof lifecycleSdkSiteToSyncStatus> {
  return lifecycleSdkSiteToSyncStatus(site as never)
}

/**
 * The ceiling on every partner call, from nuxtseo.com's
 * `DEFAULT_PARTNER_TIMEOUT_MS`. With no deadline a hung upstream held the
 * request open: a lifecycle read took 57 s on 2026-10-01, and two dashboard
 * renders waited on it for 60 s and 23 s.
 */
export const DEFAULT_PARTNER_TIMEOUT_MS = 20_000

/**
 * Ceiling for `verifyRegisteredHost` and `promoteRegisteredHost`, which run
 * full Iceberg wave coverage proofs on gscdump (45 to 90 s on a 56-day wave;
 * server budget is 10 min).
 */
export const REGISTERED_HOST_PROOF_TIMEOUT_MS = 300_000

/**
 * The deadline for a gscdump read that a signed-in page waits on before it
 * renders. Each such read already has a fallback when gscdump does not answer,
 * so a slow answer costs the page this much at most. The lifecycle read took
 * 1.1 s at p50, 1.7 s at p90 and 2.0 s at p95 over the 24 hours to
 * 2026-10-01 09:00 UTC (Sentry `http.client` spans), so 2.5 s keeps the
 * normal answers and drops the stalls.
 */
export const RENDER_PATH_TIMEOUT_MS = 2_500

export interface GscdumpClientOptions {
  /** One deadline per call. It covers the SDK's retries as well as each attempt. */
  timeoutMs?: number
  /** Total SDK attempts per call. Omit to retain the SDK's retry policy. */
  attempts?: number
}

export function useGscdumpClient(options: GscdumpClientOptions = {}) {
  const client = createGscdumpPublicV1Client(undefined, options)
  const timeoutMs = options.timeoutMs ?? DEFAULT_PARTNER_TIMEOUT_MS
  const proofTimeoutMs = options.timeoutMs ?? REGISTERED_HOST_PROOF_TIMEOUT_MS
  let proofClient: ReturnType<typeof createGscdumpPublicV1Client> | undefined
  const getProofClient = () => proofClient ??= createGscdumpPublicV1Client(undefined, {
    ...options,
    attempts: options.attempts ?? 1,
  })
  // A fresh signal per call, so a client reused across calls never shares a
  // spent deadline. When a caller passes a request signal, abort on whichever
  // fires first. The SDK stops retrying once the signal aborts.
  const deadline = (signal?: AbortSignal) => ({
    signal: signal
      ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
      : AbortSignal.timeout(timeoutMs),
  })
  const proofDeadline = () => ({ signal: AbortSignal.timeout(proofTimeoutMs) })

  function rethrowV1AsH3(err: unknown, callerSignal?: AbortSignal): never {
    if (callerSignal?.aborted)
      throw callerSignal.reason ?? new DOMException('Request aborted', 'AbortError')
    if (isGscdumpV1Error(err)) {
      // gscdump's own message for an entitlement refusal points the reader to
      // Local mode. Render the refusal in this app's copy; the tag stays in
      // `details` for any caller that branches on it.
      const refusal = parseEntitlementRefusal(err.details)
      throw createError({
        // An aborted call is this app's deadline, not a gscdump answer.
        statusCode: err.status ?? (err.code === 'aborted' ? 504 : 500),
        message: refusal ? refusalMessage(refusal) : err.message,
        data: {
          code: err.code,
          details: err.details,
          requestId: err.requestId,
          retryable: err.retryable,
        },
        // Sentry's transient rule reads the deadline's TimeoutError down this chain.
        cause: err,
      })
    }
    throw err
  }

  function toV1ReportState(state: BuilderStateWire, searchType?: DataQueryOptions['searchType']): BuilderStateWire & Record<string, unknown> {
    return withDefaultSearchType(state, searchType)
  }

  async function getUserLifecycle(userId: string): Promise<PartnerLifecycleResponse> {
    return client.getUserLifecycle({ params: { userId } }, deadline())
      .then(response => ({
        contractVersion: GSCDUMP_ONBOARDING_CONTRACT_VERSION,
        ...response.data,
        sites: response.data.sites.map(site => ({
          intId: null,
          catalogSiteId: null,
          lifecycleRevision: 0,
          ...site,
        })),
      }))
      .catch(rethrowV1AsH3)
  }

  async function getSiteSyncStatus(siteId: string, userId: string, expectedSiteUrl: string): Promise<GscdumpSyncStatusResponse> {
    const lifecycle = await getUserLifecycle(userId)
    const site = findLifecycleSite(lifecycle, siteId)
    if (!site || !registeredSiteHostMatches(site.requestedUrl, expectedSiteUrl))
      throw createError({ statusCode: 404, message: 'Site not found in gscdump lifecycle' })
    return lifecycleSiteToSyncStatus(site) as GscdumpSyncStatusResponse
  }

  async function waitForUserReady(userId: string, options: {
    attempts?: number
    intervalMs?: number
  } = {}): Promise<PartnerLifecycleResponse> {
    const attempts = options.attempts ?? 12
    const intervalMs = options.intervalMs ?? 1000
    let latest: PartnerLifecycleResponse | null = null

    for (let attempt = 0; attempt < attempts; attempt++) {
      latest = await getUserLifecycle(userId)
      if (latest.account.status === 'ready')
        return latest
      if (latest.account.status === 'refresh_missing' || latest.account.status === 'scope_missing' || latest.account.status === 'reauth_required') {
        throw createError({
          statusCode: 401,
          statusMessage: 'GSCDUMP_REAUTH_REQUIRED',
          message: 'Google Search Console authorization must be refreshed',
          data: latest.account,
        })
      }
      if (latest.account.status === 'disconnected' || latest.account.status === 'oauth_received') {
        throw createError({
          statusCode: 409,
          statusMessage: 'GSCDUMP_NOT_CONNECTED',
          message: 'gscdump user is not fully connected',
          data: latest.account,
        })
      }
      if (attempt < attempts - 1)
        await new Promise(resolve => setTimeout(resolve, intervalMs))
    }

    throw createError({
      statusCode: 409,
      statusMessage: 'GSCDUMP_USER_PROVISIONING',
      message: 'gscdump user database is still provisioning',
      data: latest,
    })
  }

  return {
    // User management
    registerUser: (body: RegisterPartnerUserParams) =>
      client.createUser({ body }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    updateUserTokens: (userId: string, body: UpdatePartnerUserTokensParams) =>
      client.updateUserTokens({ params: { userId }, body }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    getUserLifecycle,
    getSiteSyncStatus,
    waitForUserReady,
    // gscdump answers from its stored copy of the Google list. `refresh` makes
    // it read Google live, for a property the user verified a moment ago.
    // Platform profiles support performance reporting only. A Site needs a
    // website property for inspection, sitemaps, and submissions.
    getAvailableSites: (userId: string, options: { refresh?: boolean } = {}) =>
      client.listAvailableSites({ params: { userId }, query: options.refresh ? { refresh: true } : {} }, deadline())
        .then(({ data }) => ({ ...data, sites: data.sites.filter(property => !property.siteUrl.startsWith('sc-creator-profile:')) }))
        .catch(rethrowV1AsH3),

    getUserEntitlements: (userId: string): Promise<PartnerUserEntitlementsV1> =>
      client.getUserEntitlements({ params: { userId } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),

    // Site management
    registerSite: (params: {
      userId: string
      siteUrl?: string
      requestedUrl?: string
      gscPropertyUrl?: string
      webhookUrl?: string
    }): Promise<SiteRegistrationResult> =>
      client.createSite({
        params: { userId: params.userId },
        body: {
          siteUrl: (params.requestedUrl || params.siteUrl)!,
          ...(params.requestedUrl && { requestedUrl: params.requestedUrl }),
          ...(params.gscPropertyUrl && { gscPropertyUrl: params.gscPropertyUrl }),
          ...(params.webhookUrl && { webhookUrl: params.webhookUrl }),
          webhookEvents: [...SITE_WEBHOOK_EVENTS],
        },
      }, deadline()).then((response): SiteRegistrationResult => ({ _tag: 'Registered', registration: response.data })).catch((err: unknown) => {
        const refusal = isGscdumpV1Error(err) ? parseEntitlementRefusal(err.details) : null
        if (refusal)
          return { _tag: 'Refused', refusal } satisfies SiteRegistrationResult
        return rethrowV1AsH3(err)
      }),
    deleteSite: (siteId: string) =>
      client.deleteSite({ params: { siteId } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    getRegisteredHostIdentity: (siteId: string): Promise<SiteVersionIdentityResponse> =>
      // This proof gates the data read and has no fallback. Use the configured
      // operation budget rather than the short deadline for optional SSR reads.
      client.getRegisteredHostIdentity({ params: { siteId } }, deadline()).then(response => response.data),
    previewRegisteredHost: (siteId: string, body: { requestedUrl: string, catalogSiteId: number, window: { startDate: string, endDate: string } }): Promise<SiteVersionPreview> =>
      client.previewRegisteredHost({ params: { siteId }, body }, deadline()).then(response => response.data),
    beginRegisteredHost: (siteId: string, body: { preview: Extract<SiteVersionPreview, { _tag: 'eligible' }> }): Promise<SiteVersionCandidate> =>
      client.beginRegisteredHost({ params: { siteId }, body }, deadline()).then(response => response.data),
    verifyRegisteredHost: (siteId: string, body: { version: number, identity: SiteVersionIdentity }): Promise<SiteVersionCandidate> =>
      getProofClient().verifyRegisteredHost({ params: { siteId }, body }, proofDeadline()).then(response => response.data),
    promoteRegisteredHost: (siteId: string, body: { version: number, identity: SiteVersionIdentity }): Promise<SiteVersionCandidate> =>
      getProofClient().promoteRegisteredHost({ params: { siteId }, body }, proofDeadline()).then(response => response.data),
    abortRegisteredHost: (siteId: string, body: { version: number, identity: SiteVersionIdentity }): Promise<SiteVersionCandidate> =>
      client.abortRegisteredHost({ params: { siteId }, body }, deadline()).then(response => response.data),
    // The IndexNow connection read is the cheapest Site read on the partner
    // surface. Its authorization is the answer; the body is not used.
    readSiteAccess: (siteId: string): Promise<GscdumpSiteAccess> =>
      client.getSiteIndexNowConnection({ params: { siteId } }, deadline())
        .then((): GscdumpSiteAccess => ({ _tag: 'Readable' }))
        .catch((err: unknown) => {
          if (isGscdumpV1Error(err) && err.code === 'site_not_found')
            return { _tag: 'NotFound' } satisfies GscdumpSiteAccess
          return rethrowV1AsH3(err)
        }),

    // Analytics
    getData: (siteId: string, state: BuilderStateWire, queryOptions?: DataQueryOptions): Promise<GscdumpDataResponse> =>
      client.queryAnalyticsReport({
        params: { siteId },
        body: {
          state: toV1ReportState(state, queryOptions?.searchType),
          ...(queryOptions?.comparison ? { comparison: toV1ReportState(queryOptions.comparison, queryOptions.searchType) } : {}),
          ...(queryOptions?.filter ? { filter: queryOptions.filter } : {}),
        },
      }, deadline()).then(response => response.data as unknown as GscdumpDataResponse).catch(rethrowV1AsH3),
    getDataDetail: (siteId: string, state: BuilderStateWire, queryOptions?: DataDetailOptions): Promise<GscdumpDataDetailResponse> =>
      client.queryAnalyticsReportDetail({
        params: { siteId },
        body: {
          state: toV1ReportState(state, queryOptions?.searchType),
          ...(queryOptions?.comparison ? { comparison: toV1ReportState(queryOptions.comparison, queryOptions.searchType) } : {}),
        },
      }, deadline()).then(response => response.data as unknown as GscdumpDataDetailResponse).catch(rethrowV1AsH3),

    // Sitemaps: all v1 since `partner.sites.sitemaps.action.create` (submit/delete/refresh).
    getSitemaps: (siteId: string) =>
      client.getSiteSitemaps({ params: { siteId } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    getSitemapChanges: (siteId: string, days = 28) =>
      client.getSiteSitemapChanges({ params: { siteId }, query: { days } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    submitSitemap: (siteId: string, sitemapUrl: string, action: 'submit' | 'delete') =>
      client.createSitemapAction({ params: { siteId }, body: { action, sitemapUrl } }, deadline())
        .then(response => response.data)
        .catch(rethrowV1AsH3),
    refreshSitemaps: (siteId: string) =>
      client.createSitemapAction({ params: { siteId }, body: { action: 'refresh' } }, deadline())
        .then(response => response.data)
        .catch(rethrowV1AsH3),

    // Indexing
    getIndexing: (siteId: string, days = 28) =>
      client.getSiteIndexing({ params: { siteId }, query: { days } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    getIndexingUrls: (siteId: string, query: IndexingUrlsParams = {}, options?: { signal?: AbortSignal }) =>
      client.listSiteIndexingUrls({ params: { siteId }, query }, deadline(options?.signal))
        .then(response => response.data)
        .catch(err => rethrowV1AsH3(err, options?.signal)),
    getIndexingDiagnostics: (siteId: string, query: IndexingDiagnosticsParams = {}) =>
      client.getSiteIndexingDiagnostics({ params: { siteId }, query }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    listIndexingTransitions: (
      siteId: string,
      query: {
        startDate?: string
        endDate?: string
        field?: 'indexStatus' | 'googleCanonical' | 'coverageState' | 'robotsTxtState' | 'indexingState' | 'pageFetchState'
        fromValue?: string
        toValue?: string
        limit?: number
        offset?: number
      } = {},
    ) =>
      client.listSiteIndexingTransitions({ params: { siteId }, query }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    listIndexNowSubmissions: (siteId: string, query: { limit?: number, offset?: number } = {}) =>
      client.listSiteIndexNowSubmissionReceipts({ params: { siteId }, query }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    listGoogleSubmissions: (siteId: string, query: { limit?: number, offset?: number } = {}) =>
      client.listSiteGoogleSubmissionReceipts({ params: { siteId }, query }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
    getIndexNowConnection: (siteId: string) =>
      client.getSiteIndexNowConnection({ params: { siteId } }, deadline()).then(response => response.data).catch(rethrowV1AsH3),
  }
}
