import type { GscdumpKeyProbe } from '#layers/pro-gsc/server/utils/gscdump-key-repair'
import type { GscCallbackError } from '#layers/pro-gsc/shared/gsc-grant'
import { and, eq, isNull, lt, lte, or } from 'drizzle-orm'
import { exchangeAuthCodeResult, introspectAccessTokenResult } from 'gscdump'
import { $fetch } from 'ofetch'
import { withQuery } from 'ufo'
import { logError } from '~~/shared/logging'
import { logger } from '~~/shared/server/logger'
import { takeGscAttempt } from '#layers/pro-gsc/server/utils/gsc-oauth-attempt'
import { forgetGscdumpAccountStatus } from '#layers/pro-gsc/server/utils/gscdump-account-status'
import { probeGscdumpUserKey, shouldRepairGscdumpKey } from '#layers/pro-gsc/server/utils/gscdump-key-repair'
import { scheduleGscdumpOnboardingReconcile } from '#layers/pro-gsc/server/utils/reconcile-gscdump-onboarding'
import { recoverMissingGscdumpUser } from '#layers/pro-gsc/server/utils/recover-missing-gscdump-user'
import { releaseRefusedSites } from '#layers/pro-gsc/server/utils/site-registration-refusal'
import { GSC_CONNECT_CANCELLED_ERROR, GSC_CONNECT_FAILED_ERROR, GSC_SCOPE_MISSING_ERROR, resolveGoogleOAuthError, resolveGscGrant } from '#layers/pro-gsc/shared/gsc-grant'
import { safeAuthRedirect } from '#layers/pro-saas-auth/shared/utils/auth-redirect'
import { readCurrentTeam } from '#layers/pro-saas/server/utils/current-team'
import { enrolConnectSiteDrip } from '#layers/pro-saas/server/utils/drip-sequences'
import { recordGoogleConnectEvent } from '#layers/pro-saas/server/utils/pro-events'
import { setSecureSession } from '#layers/pro-saas/server/utils/secure-session'
import { gscCallbackErrorRedirect } from '#layers/pro-saas/shared/onboarding'

function errorDetails(error: unknown) {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const data = typeof record.data === 'object' && record.data !== null ? record.data as Record<string, unknown> : {}
  return {
    message: typeof data.message === 'string' ? data.message : error instanceof Error ? error.message : null,
    reason: typeof data.reason === 'string' ? data.reason : typeof data.error === 'string' ? data.error : null,
  }
}

export default defineEventHandler(async (event) => {
  const { state, code, error } = getQuery(event)
  const session = await getUserSession(event)

  if (!session.user?.id) {
    return sendRedirect(event, '/login?redirect=%2Fpro%2Fdashboard%2Fintegrations')
  }
  const userId = session.user.id

  // Every way back from Google without a grant returns the reader to the page
  // that asked, marked, so that page says what happened and offers the retry.
  // These used to end on `/pro/dashboard?error=google_auth_failed`, which
  // nothing read, or on a 422 page whose Try again repeated the failure.
  // The connect route already parsed `returnTo`; the session is still
  // untrusted storage.
  const accountPublicId = session.secure?.accountPublicId
  if (!accountPublicId) {
    if (error !== 'access_denied')
      logError('google.gsc_connection_failed', null, { reason: 'session_expired' })
    return sendRedirect(event, gscCallbackErrorRedirect(null, GSC_CONNECT_FAILED_ERROR))
  }
  const signInRevision = session.secure?.signInRevision ?? 0
  const pending = await takeGscAttempt(event, state, accountPublicId, signInRevision)
  // A legacy attempt must also belong to a bound sign-in.
  const legacy = !pending && typeof state === 'string' && !!state && state === session.secure?.googleOauthState
  const returnTo = safeAuthRedirect(pending ? pending.returnTo : session.secure?.googleOauthReturnTo)
  const attempt = pending ? pending.attempt : session.secure?.googleOauthAttempt

  // Only a callback whose state matches this session's attempt may record an
  // outcome and end the attempt. Each outcome names the attempt, so a retry
  // records again and the funnel reads the latest.
  async function stop(marker: GscCallbackError, type: 'gsc_connect_cancelled' | 'gsc_connect_failed' | 'gsc_scope_missing', payload?: Record<string, unknown>) {
    if (type !== 'gsc_connect_cancelled' && payload?.reason !== 'connect_in_progress' && payload?.reason !== 'superseded') {
      const reason = type === 'gsc_scope_missing' ? 'scope_missing' : payload?.reason
      // Keep provider errors and callback parameters out of the alert.
      const stage = typeof reason === 'string' && ['missing_code', 'missing_oauth_config', 'token_exchange', 'scope_unavailable', 'scope_missing', 'refresh_token', 'userinfo', 'credential_write'].includes(reason)
        ? reason
        : 'provider'
      logError('google.gsc_connection_failed', null, { reason: stage })
    }
    if (attempt)
      event.waitUntil(recordGoogleConnectEvent(useDrizzle(event), userId, type, attempt, payload))
    const target = gscCallbackErrorRedirect(returnTo, marker)
    return sendRedirect(event, payload?.reason === 'refresh_token'
      ? withQuery(target, { gsc_sync_warning: '1', gsc_sync_reason: 'MISSING_REFRESH_TOKEN' })
      : target)
  }

  // A state that does not match this session: a second Connect tab, the back
  // button, or a forged request. Do not exchange a token or record a funnel outcome.
  // The session keeps its pending attempt, so the newer tab can still finish.
  if (!pending && !legacy) {
    if (error !== 'access_denied')
      logError('google.gsc_connection_failed', null, { reason: 'state_expired' })
    return sendRedirect(event, gscCallbackErrorRedirect(returnTo, GSC_CONNECT_FAILED_ERROR))
  }

  if (legacy) {
    await setSecureSession(event, {
      googleOauthState: undefined,
      googleOauthReturnTo: undefined,
      googleOauthAttempt: undefined,
    })
  }

  if (error) {
    const googleError = resolveGoogleOAuthError(error)
    logger.warn('[google auth] Google returned without a grant:', googleError._tag === 'Failed' ? googleError.reason : 'access_denied')
    return googleError._tag === 'Cancelled'
      ? stop(GSC_CONNECT_CANCELLED_ERROR, 'gsc_connect_cancelled')
      : stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: googleError.reason })
  }

  if (typeof code !== 'string' || !code)
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'missing_code' })

  const { clientId, clientSecret } = useRuntimeConfig().oauth?.google ?? {}
  if (!clientId || !clientSecret)
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'missing_oauth_config' })
  const host = getRequestHeader(event, 'host')
  const protocol = host?.includes('localhost') ? 'http' : 'https'
  const redirectUri = `${protocol}://${host}/auth/integrations/gsc/callback`

  const tokenResult = await exchangeAuthCodeResult(
    code,
    clientId,
    clientSecret,
    redirectUri,
  ).catch(() => {
    logger.error('[google auth] token exchange unavailable')
    return null
  })
  if (!tokenResult?.ok) {
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'token_exchange' })
  }
  const tokenRes = tokenResult.value

  // Google's consent screen lets the user untick Search Console and still
  // finish. Check the grant before any side effect: a grant without the scope
  // must not reach gscdump, set the session as connected, or record the
  // `gsc_connected` funnel milestone. The token response carries the scope
  // list; introspection covers the rare response without one.
  const grantedScope = tokenRes.scope ?? await introspectAccessTokenResult(tokenRes.accessToken).then((result) => {
    if (result.ok)
      return result.value.scope
    logger.warn('[google auth] token introspection failed, grant not checked:', result.error)
    return undefined
  })
  const grant = resolveGscGrant(grantedScope)
  if (grant._tag === 'Unknown')
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'scope_unavailable' })
  const scopes = new Set(grantedScope?.split(/\s+/))
  if (grant._tag === 'ScopeMissing' || pending?.requiredScopes.some(scope => !scopes.has(scope))) {
    logger.warn('[google auth] Search Console scope not granted for user:', userId, 'granted:', grantedScope)
    return stop(GSC_SCOPE_MISSING_ERROR, 'gsc_scope_missing')
  }

  // Only a complete Search Console grant can reserve the account.
  // Indexing API tokens belong to a separate OAuth client.
  const refreshToken = tokenRes.refreshToken
  if (!refreshToken)
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'refresh_token' })

  // Get user info (id, email, name)
  const googleUser = await $fetch<{ id: string, email: string, name?: string }>('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
  }).catch((error: unknown) => {
    logger.error('[google auth] failed to get user info:', errorDetails(error).message)
    return null
  })

  if (!googleUser?.id || !googleUser.email)
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'userinfo' })

  const db = useDrizzle(event)

  // Registration rotates the partner key. Acquire the user's lease and
  // read the current key in one D1 statement, even across Workers.
  const account = and(eq(schema.users.userId, userId), eq(schema.users.publicId, accountPublicId), eq(schema.users.signInRevision, signInRevision))
  const now = Date.now()
  const leaseUntil = now + 120_000
  // A delayed tab must not downgrade a newer saved grant. A cancelled
  // attempt never advances this timestamp. Legacy attempts sort first.
  const startedAtMs = pending?.startedAtMs ?? 0
  const reserved = await db.update(schema.users)
    .set({ gscConnectLeaseUntil: leaseUntil })
    .where(and(
      account,
      or(isNull(schema.users.gscConnectedAttemptAt), lt(schema.users.gscConnectedAttemptAt, startedAtMs)),
      or(isNull(schema.users.gscConnectLeaseUntil), lte(schema.users.gscConnectLeaseUntil, now)),
    ))
    .returning({
      gscdumpUserId: schema.users.gscdumpUserId,
      gscdumpApiKey: schema.users.gscdumpApiKey,
    })
    .catch(() => {
      logger.error('[google auth] connection lease failed', { attempt })
      return null
    })
  if (!reserved)
    return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: 'credential_write' })
  const [existingUser] = reserved
  if (!existingUser) {
    const owner = await db.select({ savedAt: schema.users.gscConnectedAttemptAt }).from(schema.users).where(account).get().catch(() => {
      logger.warn('[google auth] could not check the previous connection', { attempt })
      return null
    })
    if (owner) {
      const superseded = owner.savedAt !== null && owner.savedAt >= startedAtMs
      return stop(GSC_CONNECT_FAILED_ERROR, 'gsc_connect_failed', { reason: superseded ? 'superseded' : 'connect_in_progress' })
    }
    return sendRedirect(event, gscCallbackErrorRedirect(returnTo, GSC_CONNECT_FAILED_ERROR))
  }

  try {
    // Sync user with gscdump.com partner API
    let gscdumpUserId = existingUser?.gscdumpUserId
    let gscdumpApiKey = existingUser?.gscdumpApiKey
    // A key minted moments ago needs no probe, and probing one while the user's
    // database is still provisioning would read as a rejection.
    let mintedThisRequest = false
    // The stored key's probe, when it ran beside the token update.
    let keyProbe: GscdumpKeyProbe | null = null
    let gscdumpSyncFailed = false
    // The stored key was rejected and no replacement was adopted.
    let keyRejected = false
    // The credential write to D1 did not land.
    let credentialWriteFailed = false
    let reservationLost = false
    let gscdumpSyncReason: string | null = null

    let recoveredMissingGscdumpUser = false
    const gscdump = useGscdumpClient()
    const tokenParams = {
      accessToken: tokenRes.accessToken,
      refreshToken,
      tokenExpiresAt: tokenRes.expiresAt,
    }

    if (gscdumpUserId) {
      const existingGscdumpUserId = gscdumpUserId
      // Existing user — update tokens (also validates GSC scope and returns sites)
      // Retry once on failure since gscdump may have transient issues
      let lastError: unknown = null
      const updateTokens = async () => {
        for (const attempt of [1, 2]) {
          const result = await gscdump.updateUserTokens(existingGscdumpUserId, tokenParams).catch((error: unknown) => {
            lastError = error
            const details = errorDetails(error)
            logger.warn(`[google auth] gscdump token update failed (attempt ${attempt}):`, details.message, details.reason)
            return null
          })
          if (result)
            return result
        }
        return null
      }
      // The probe asks only whether the stored key still authenticates, so it
      // does not wait on the token update. Sampled reconnects ran them one
      // after the other: the update took 2.2 to 4.9 s, then the probe 0.5 to
      // 1.2 s more.
      const storedKey = gscdumpApiKey
      const [updated, probe] = await Promise.all([
        updateTokens(),
        storedKey ? probeGscdumpUserKey(event, existingGscdumpUserId, storedKey) : Promise.resolve<GscdumpKeyProbe>('skipped'),
      ])
      keyProbe = probe
      if (updated) {
        logger.log('[google auth] gscdump tokens updated:', gscdumpUserId, `${updated.sites.length} GSC properties accessible`)
        // This response carries no credential — `updateUserTokens` returns only
        // `{ userId, updated, sites }`. Credentials come from registration,
        // which the repair block below drives.
      }
      else {
        const recovery = await recoverMissingGscdumpUser(lastError, () => gscdump.registerUser({
          userGoogleId: googleUser.id,
          userEmail: googleUser.email,
          userName: googleUser.name,
          ...tokenParams,
        }))
        if (recovery._tag === 'Recovered') {
          // The engine confirmed the old user is absent. Adopt both fields
          // together, then let reconciliation restore this Team's Site links.
          gscdumpUserId = recovery.userId
          gscdumpApiKey = recovery.apiKey
          recoveredMissingGscdumpUser = true
          mintedThisRequest = true
          logger.log('[google auth] missing gscdump user recovered:', gscdumpUserId)
        }
        else {
          const details = errorDetails(recovery._tag === 'Failed' ? recovery.error : lastError)
          logger.error('[google auth] gscdump token update failed for user:', gscdumpUserId, details.reason)
          gscdumpSyncFailed = true
          gscdumpSyncReason = details.reason || 'UNKNOWN'
        }
      }
    }
    else {
      // New user — register
      const registration = await gscdump.registerUser({
        userGoogleId: googleUser.id,
        userEmail: googleUser.email,
        userName: googleUser.name,
        ...tokenParams,
      }).catch((error: unknown) => {
        const details = errorDetails(error)
        logger.warn('[google auth] gscdump registration failed:', details.message, details.reason)
        gscdumpSyncFailed = true
        gscdumpSyncReason = details.reason || 'REGISTER_FAILED'
        return null
      })
      if (registration) {
        gscdumpUserId = registration.userId
        if (registration.apiKey) {
          gscdumpApiKey = registration.apiKey
          mintedThisRequest = true
        }
        logger.log('[google auth] gscdump user registered:', gscdumpUserId)
      }
    }

    // Repair seam for a missing OR dead credential. Holding a key proves
    // nothing: gscdump compares hashes, so a key we lost track of looks
    // identical to a working one and fails only at read time, leaving every
    // browser query on `gscdump_api_key_missing`/401 while the dashboard reads
    // as connected. Probe first, then re-mint only on an explicit rejection —
    // a transient gscdump failure must not rotate a working credential.
    // Registration is gscdump's repair path: idempotent, and scoped to this
    // partner, so re-minting here cannot disturb another partner's credential
    // for the same person.
    if (gscdumpUserId && !mintedThisRequest && !gscdumpSyncFailed) {
      const probe = keyProbe ?? (gscdumpApiKey
        ? await probeGscdumpUserKey(event, gscdumpUserId, gscdumpApiKey)
        : 'skipped')

      if (shouldRepairGscdumpKey({ storedKey: gscdumpApiKey ?? null, probe })) {
        logger.warn('[google auth] gscdump credential needs repair:', gscdumpUserId, `probe=${probe}`)
        const reminted = await gscdump.registerUser({
          userGoogleId: googleUser.id,
          userEmail: googleUser.email,
          userName: googleUser.name,
          ...tokenParams,
        }).catch((error: unknown) => {
          const details = errorDetails(error)
          logger.warn('[google auth] gscdump api key remint failed:', details.message, details.reason)
          return null
        })
        // Adopt the key only when the idempotent call returned the same user.
        // A different id would mean a second gscdump user was created, which is
        // worth an error rather than silently binding this account to it.
        if (reminted?.userId === gscdumpUserId && reminted.apiKey) {
          gscdumpApiKey = reminted.apiKey
          logger.log('[google auth] gscdump api key reminted for:', gscdumpUserId)
        }
        else {
          keyRejected = true
          if (reminted && reminted.userId !== gscdumpUserId)
            logger.error('[google auth] gscdump remint returned a different user:', reminted.userId, 'expected', gscdumpUserId)
        }
      }
    }

    // The credential write must land before the redirect: the next page reads
    // the connection from it. The team read does not depend on it, so the two
    // share one wait on D1.
    // The sealed cookie's `currentTeamId` outlives a removal from that team, so
    // the team this callback acts on and reseals comes from the database.
    const accepted = !!gscdumpUserId && !!gscdumpApiKey && !gscdumpSyncFailed && !keyRejected
    const [, currentTeam] = await Promise.all([
      db.update(schema.users)
        .set({
          ...(accepted && {
            gscdumpUserId,
            gscdumpApiKey,
            gscConnectedAttemptAt: startedAtMs,
            gscAuthFailingSince: null,
            ...(recoveredMissingGscdumpUser && { gscdumpRecoveryLinkReconcileUserId: gscdumpUserId }),
          }),
          updatedAt: Date.now(),
        })
        .where(and(account, eq(schema.users.gscConnectLeaseUntil, leaseUntil)))
        .returning({ userId: schema.users.userId })
        .then((rows) => {
          reservationLost = rows.length === 0
        })
        .catch(() => {
          credentialWriteFailed = true
          logger.error('[google auth] credential write failed', { attempt })
        }),
      readCurrentTeam(db, session.user.id).catch(() => {
        logger.warn('[google auth] could not read the current team', { attempt })
        return null
      }),
    ])

    if (reservationLost)
      return sendRedirect(event, gscCallbackErrorRedirect(returnTo, GSC_CONNECT_FAILED_ERROR))

    // The funnel milestone gates nothing on the next page, so it runs after the
    // response. It needs an engine key the next read can use, from this round
    // trip: Google named the account, gscdump took the tokens, the key was not
    // rejected, and D1 stored it. Otherwise it records as a failed connect
    // against this attempt, and the admin stop table counts it.
    const engineReady = accepted && !credentialWriteFailed
    // The first connect also enrols the connect-a-Site email, which sends only
    // while the Team has no Site. A reconnect is not a first connect, so no one
    // who connected Google before that email shipped is enrolled.
    if (engineReady) {
      const connectedUserId = session.user.id
      event.waitUntil(emitFirstProEvent(db, connectedUserId, 'gsc_connected', {
        email: googleUser.email,
      }).then(async (firstConnect) => {
        if (firstConnect)
          await enrolConnectSiteDrip({ db, onboardingDripEnabled: useRuntimeConfig().onboardingDripEnabled, now: new Date() }, connectedUserId)
      }).catch((error: unknown) => logger.error('[google auth] gsc_connected follow-up failed:', errorDetails(error).message)))
    }
    else {
      const reason = credentialWriteFailed ? 'credential_write' : 'engine'
      logError('google.gsc_connection_failed', null, { reason })
      if (attempt)
        event.waitUntil(recordGoogleConnectEvent(db, session.user.id, 'gsc_connect_failed', attempt, { reason }))
    }

    // Reconcile gscdump-dependent side effects asynchronously. User database
    // provisioning can lag OAuth; this waits in the background and avoids turning
    // a healthy provisioning state into a callback warning.
    if (engineReady && gscdumpUserId) {
      const connectedGscdumpUserId = gscdumpUserId
      await Promise.all([
        // The grant just changed, so a cached `scope_missing` from the old one
        // must not greet the user on the page they return to. Only a fresh
        // lifecycle read may say what the new grant is.
        forgetGscdumpAccountStatus(connectedGscdumpUserId)
          .catch((error: unknown) => logger.error('[google auth] cached gscdump account status not cleared:', errorDetails(error).message)),
        // A reconnect is the user acting on a refused Site, so the reconcile below
        // may ask gscdump about it once more.
        releaseRefusedSites(db, {
          teamIds: currentTeam ? [currentTeam.teamId] : [],
          ownerId: session.user.id,
        }).catch((error: unknown) => logger.error('[google auth] refused Sites not released:', errorDetails(error).message)),
      ])
      scheduleGscdumpOnboardingReconcile(event, {
        userId: session.user.id,
        gscdumpUserId,
        ...(recoveredMissingGscdumpUser && { linkScope: 'all' }),
      })
    }

    // Identity hints only; teams/currentTeam come from /api/pro/caller on
    // first paint after the redirect (ADR-0001/0002).
    if (engineReady) {
      await setUserSession(event, {
        user: {
          ...session.user,
          currentTeamId: currentTeam?.teamId ?? null,
        },
        gscConnected: true,
        gscEmail: googleUser.email,
      })
    }

    // Redirect back to original page or dashboard. A round trip that left no
    // usable key marks the return as failed, so the page that asked shows the
    // failed alert; a connected account keeps its grant and sees none.
    const redirectUrl = engineReady ? returnTo || '/pro/dashboard' : gscCallbackErrorRedirect(returnTo, GSC_CONNECT_FAILED_ERROR)
    return sendRedirect(event, gscdumpSyncFailed
      ? withQuery(redirectUrl, { gsc_sync_warning: '1', gsc_sync_reason: gscdumpSyncReason })
      : redirectUrl)
  }
  finally {
    await db.update(schema.users)
      .set({ gscConnectLeaseUntil: null })
      .where(and(account, eq(schema.users.gscConnectLeaseUntil, leaseUntil)))
      .catch(() => {
        // The lease expires on its own. Preserve the callback's result.
        logger.warn('[google auth] connection lease release failed', { attempt })
      })
  }
})
