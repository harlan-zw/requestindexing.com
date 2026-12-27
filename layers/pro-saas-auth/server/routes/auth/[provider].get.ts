import type { RequestEvent } from 'nuxt/server'
import type { ProSaasFeatures } from '#layers/pro-saas/shared/features'
import { isEvent } from 'nitro/h3'
import { createError, defineHandler, deleteCookie, getCookie, getQuery, getRouterParam, sendRedirect, setCookie, useAppConfig } from 'nuxt/server'
import { logger } from '~~/shared/server/logger'
import { proSaasFeatureEnabled } from '#layers/pro-saas/shared/features'
import { safeAuthRedirect } from '../../../shared/utils/auth-redirect'
import { attachIdentityToCurrentSession, signInOrCreate } from '../../utils/auth/finalize'
import { getAuthIntent } from '../../utils/auth/intent'
import { getAuthProvider } from '../../utils/auth/providers'

// Single dynamic OAuth route. URL path = provider id (e.g. /auth/github,
// /auth/google). The registry resolves icon, scopes, and identity normaliser.
// onSuccess dispatches by ?intent= to sign-in vs link-to-current-session.

function retryGoogleSignIn(event: RequestEvent) {
  const query = getQuery(event)
  const redirect = safeAuthRedirect('code' in query || 'error' in query
    ? getCookie(event, 'auth-redirect')
    : query.redirect)
  const params = new URLSearchParams({ error: 'Google sign-in did not finish. Try again.' })
  if (redirect)
    params.set('redirect', redirect)

  if (!('error' in query) || (query.state && query.state === getCookie(event, 'nuxt-auth-state'))) {
    deleteCookie(event, 'nuxt-auth-state', { path: '/' })
    deleteCookie(event, 'auth-redirect', { path: '/' })
    deleteCookie(event, 'auth-intent', { path: '/' })
  }
  return sendRedirect(event, `/login?${params}`)
}

function retryEmailCheck(event: RequestEvent, provider: string, error: 'email_lookup_failed' | 'email_not_verified') {
  const params = new URLSearchParams({ error, provider })
  const redirect = safeAuthRedirect(getCookie(event, 'auth-redirect'))
  if (redirect)
    params.set('redirect', redirect)
  return sendRedirect(event, `/login?${params}`)
}

function buildHandler(providerId: string) {
  const provider = getAuthProvider(providerId)
  if (!provider)
    return null

  const sharedOnError = (event: RequestEvent, error: unknown) => {
    logger.error(`[auth/${providerId}] OAuth error:`, error)
    if (providerId === 'google')
      return retryGoogleSignIn(event)
    const message = error instanceof Error ? error.message : 'auth_failed'
    // `/login` renders the error UI; `/pro` does not exist in this app and
    // returned 404, hiding the failure behind a missing page.
    return sendRedirect(event, `/login?error=${encodeURIComponent(message)}`)
  }

  const sharedOnSuccess = async (event: RequestEvent, context: unknown) => {
    if (!isEvent(event))
      throw createError({ status: 500, message: 'The OAuth callback needs an H3 request.' })
    const identity = await provider.resolveIdentity(context)
    // The provider was unreachable, so verification is unknown. That is a
    // retryable failure, not an unverified email.
    if (identity.emailLookupFailed) {
      logger.error(`[auth/${providerId}] refusing sign-in: email lookup failed`)
      return retryEmailCheck(event, providerId, 'email_lookup_failed')
    }
    // Every provider needs a verified email, as on nuxtseo.com. Invitations
    // and the admin gate trust the email, so an unverified one would let any
    // account claim someone else's address.
    if (!identity.emailVerified) {
      logger.warn(`[auth/${providerId}] refusing unverified email`)
      return retryEmailCheck(event, providerId, 'email_not_verified')
    }
    const intent = getAuthIntent(event)
    if (intent === 'link')
      return attachIdentityToCurrentSession({ event, provider: provider.id, identity })
    return signInOrCreate({ event, provider: provider.id, identity })
  }

  if (providerId === 'github') {
    return defineOAuthGitHubEventHandler({
      config: { scope: provider.scope },
      onError: sharedOnError,
      onSuccess: sharedOnSuccess,
    })
  }
  if (providerId === 'google') {
    return defineOAuthGoogleEventHandler({
      config: {
        scope: provider.scope,
        authorizationParams: provider.authorizationParams,
      },
      onError: sharedOnError,
      onSuccess: sharedOnSuccess,
    })
  }
  return null
}

export default defineHandler(async (event) => {
  if (import.meta.prerender)
    throw new Error('Should not be prerendering auth endpoints')

  const providerId = getRouterParam(event, 'provider')
  if (!providerId)
    throw createError({ statusCode: 404 })

  // Both providers are feature-flagged. GitHub is off by default: Search
  // Console access needs Google, so a GitHub-only account cannot use the
  // product. Enforced here, not just hidden in the UI, so hitting the route
  // directly cannot create one.
  // Read through `proSaasFeatureEnabled` so an absent `proSaas` key means
  // "defaults", not "everything off". Nothing in this app defines
  // `appConfig.proSaas`, so the previous `features?.googleSignIn` read was
  // always undefined and `/auth/google` 404'd for every visitor.
  const features = useAppConfig().proSaas?.features as Partial<ProSaasFeatures> | undefined
  if (providerId === 'google' && !proSaasFeatureEnabled(features, 'googleSignIn'))
    throw createError({ statusCode: 404, statusMessage: 'Google sign-in is disabled' })
  if (providerId === 'github' && !proSaasFeatureEnabled(features, 'githubSignIn'))
    throw createError({ statusCode: 404, statusMessage: 'GitHub sign-in is disabled' })

  const handler = buildHandler(providerId)
  if (!handler)
    throw createError({ statusCode: 404, statusMessage: `Unknown provider: ${providerId}` })

  const query = getQuery(event)
  const isCallback = 'code' in query || 'error' in query
  const stateCookie = getCookie(event, 'nuxt-auth-state')

  // A callback must belong to a browser transaction. The provider wrapper
  // accepts two absent state values as equal, so reject them before exchange.
  if ('code' in query && (typeof query.state !== 'string' || !query.state || !stateCookie || query.state !== stateCookie)) {
    throw createError({ statusCode: 401, statusMessage: 'Invalid state' })
  }

  // nuxt-auth-utils treats a Google error without a code as a new sign-in.
  if (providerId === 'google' && 'error' in query)
    return retryGoogleSignIn(event)

  logger.log(`[auth/${providerId}] request:`, {
    hasCode: !!query.code,
    hasState: !!query.state,
    hasStateCookie: !!stateCookie,
    intent: query.intent,
  })

  if (!isCallback) {
    // Store the signup source for attribution before bouncing to provider.
    if (typeof query.source === 'string' && query.source)
      setCookie(event, 'auth-source', query.source, { maxAge: 600, httpOnly: true })

    // The finalizer re-parses the destination after the OAuth round-trip.
    const redirect = safeAuthRedirect(query.redirect)
    if (redirect)
      setCookie(event, 'auth-redirect', redirect, { maxAge: 600, httpOnly: true })
    else if (getCookie(event, 'auth-redirect'))
      deleteCookie(event, 'auth-redirect', { path: '/' })

    // The provider callback omits the sign-in URL's query string.
    if (query.intent === 'link')
      setCookie(event, 'auth-intent', 'link', { maxAge: 600, httpOnly: true })
    else if (getCookie(event, 'auth-intent'))
      deleteCookie(event, 'auth-intent', { path: '/' })
  }

  // Workaround for nuxt-auth-utils stale state cookie:
  // https://github.com/atinux/nuxt-auth-utils/issues/461
  if (!isCallback && !query.state && stateCookie) {
    logger.log(`[auth/${providerId}] clearing stale state cookie`)
    deleteCookie(event, 'nuxt-auth-state', { path: '/' })
    return sendRedirect(event, `${event.url.pathname}${event.url.search}`)
  }

  return handler(event)
})
