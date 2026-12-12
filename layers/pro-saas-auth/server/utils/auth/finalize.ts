import type { H3Event } from 'h3'
import type { AuthProviderId, NormalizedIdentity } from '../../../shared/types/auth'
import { eq } from 'drizzle-orm'
import { authenticateUser } from '~~/layers/core/server/app/utils/auth'
import { logError } from '~~/shared/logging'
import { logger } from '~~/shared/server/logger'
import * as schema from '#layers/pro-saas/server/database'
import { createUserWithPersonalTeam } from '#layers/pro-saas/server/utils/create-user-with-personal-team'
import { enrolOnboardingDrip } from '#layers/pro-saas/server/utils/drip-sequences'
import { claimPageTask } from '#layers/pro-saas/server/utils/page-task'
import { clearSignupAttribution, readSignupAttribution } from '#layers/pro-saas/server/utils/signup-attribution'
import { ONBOARDING_AGENT_SETUP_PATH } from '#layers/pro-saas/shared/onboarding'
import { PAGE_TASK_ROUTE } from '#layers/pro-saas/shared/page-task'
import { safeAuthRedirect } from '../../../shared/utils/auth-redirect'
import { useAuthHooks } from './hooks'
import { attachIdentityToUser, resolveExistingUser, upsertIdentity } from './identity'
import { setAuthSession } from './session'

const { users } = schema

const AUTH_SOURCE_VALUES = ['pro-free'] as const
type AuthSource = typeof AUTH_SOURCE_VALUES[number]
function readAuthSource(event: H3Event): AuthSource | null {
  const raw = getCookie(event, 'auth-source')
  return (AUTH_SOURCE_VALUES as readonly string[]).includes(raw ?? '') ? raw as AuthSource : null
}

export interface SignInOrCreateOpts {
  event: H3Event
  provider: AuthProviderId
  identity: NormalizedIdentity
}

export async function signInOrCreate({ event, provider, identity }: SignInOrCreateOpts) {
  const db = useDrizzle(event)
  const source = readAuthSource(event)

  const { user: existing, matchedBy } = await resolveExistingUser(
    db,
    provider,
    identity.providerUserId,
  )

  let account = existing
  let isNewUser = false

  if (!account) {
    // Sign-in is sign-up. This was previously gated on an `auth-source=pro-free`
    // cookie set only by a `?source=` link on the old paid funnel's onboarding
    // page. That page does not exist in this app, nothing links with that query
    // param any more, so the gate was always closed and every new user was
    // turned away with "no account found". The product is free during beta and
    // Google-only, so a verified Google identity is sufficient to create one.
    // Create user via the canonical helper: inserts users row, creates a personal
    // team, and sets currentTeamId. Identity row written inline.
    const created = await createUserWithPersonalTeam(
      db,
      {
        name: identity.name ?? identity.email?.split('@')[0] ?? 'New user',
        email: identity.email ?? `${identity.providerUserId}@${provider}.local`,
        avatar: identity.avatarUrl ?? '',
        lastLogin: Date.now(),
        sub: identity.providerUserId,
        source: source ?? undefined,
      },
      {
        provider,
        providerUserId: identity.providerUserId,
        email: identity.email,
        emailVerified: identity.emailVerified,
        displayName: identity.name ?? null,
        avatarUrl: identity.avatarUrl ?? null,
      },
      readSignupAttribution(event),
    ).catch((err) => {
      // Route through the structured logger, not a bare console.error: the
      // console path never reached Sentry, so this failure was invisible in
      // production and had to be diagnosed by reading the database by hand.
      logError('auth.account_create_failed', err, { provider, providerUserId: identity.providerUserId })
      return null
    })
    if (!created)
      // `/login` renders the error UI; `/pro` does not exist in this app and
      // returned 404, hiding the failure behind a missing page.
      return sendRedirect(event, `/login?error=${encodeURIComponent('Failed to create account')}`)
    account = created.user
    isNewUser = true
  }
  const dbUserId = account.userId
  clearSignupAttribution(event)

  // Upsert identity row.
  const identityRow = await upsertIdentity(db, {
    userId: dbUserId,
    provider,
    identity,
    signIn: { publicId: account.publicId, legacy: matchedBy === 'legacy-sub' },
  })

  // For new users we await the user:created hook to give subscribers the chance
  // to set up team/onboarding/etc. Failures here log but don't block sign-in;
  // best-effort matches createUserWithPersonalTeam convention.
  try {
    if (isNewUser) {
      await useAuthHooks().callHook('user:created', {
        event,
        user: { id: dbUserId, source: source ?? null },
        identity: identityRow,
        isNewUser: true,
        sourceCookie: source ?? null,
      })
    }
    else {
      await useAuthHooks().callHook('user:signed-in', {
        event,
        user: { id: dbUserId, source: source ?? null },
        identity: identityRow,
        sourceCookie: source ?? null,
      })
    }
  }
  catch (err) {
    logger.error('[auth] user hook failed:', err)
  }

  const finalUser = await db.query.users.findFirst({
    where: eq(users.userId, dbUserId),
    columns: { currentTeamId: true, publicId: true, signInRevision: true },
  })
  // The sign-in hooks may have outlived this provider link.
  if (!finalUser || finalUser.publicId !== account.publicId || finalUser.signInRevision !== account.signInRevision)
    return sendRedirect(event, '/login?error=auth_failed')

  const pageTask = await claimPageTask(event, dbUserId, account.publicId)
  await setAuthSession(
    event,
    { id: dbUserId, publicId: account.publicId, signInRevision: account.signInRevision, currentTeamId: finalUser.currentTeamId },
    identityRow,
    pageTask,
  )

  if (isNewUser) {
    await enrolOnboardingDrip({ db, onboardingDripEnabled: useRuntimeConfig().onboardingDripEnabled, now: new Date() }, dbUserId)
      .catch(() => logger.warn('The existing onboarding sequence could not be enrolled.'))
  }

  // Source-driven onboarding redirects (preserve current GitHub flow behaviour).
  if (isNewUser) {
    if (source)
      deleteCookie(event, 'auth-source')
    // A saved page continues first. Otherwise a new user opens Agent setup.
    // Skip agent setup moves on to About you.
    return sendRedirect(event, pageTask ? PAGE_TASK_ROUTE : ONBOARDING_AGENT_SETUP_PATH)
  }

  // Honour stashed deep-link for returning users only.
  const stashed = getCookie(event, 'auth-redirect')
  if (stashed)
    deleteCookie(event, 'auth-redirect')
  const safe = safeAuthRedirect(stashed)
  return sendRedirect(event, safe ?? (pageTask ? PAGE_TASK_ROUTE : '/pro/dashboard'))
}

export interface AttachIdentityOpts {
  event: H3Event
  provider: AuthProviderId
  identity: NormalizedIdentity
}

export async function attachIdentityToCurrentSession({ event, provider, identity }: AttachIdentityOpts) {
  const session = await getUserSession(event)
  if (!session?.user?.id)
    return sendRedirect(event, '/login?error=link_requires_session')
  const sameOriginOk = (() => {
    const sec = getHeader(event, 'sec-fetch-site')
    return !sec || sec === 'same-origin' || sec === 'same-site' || sec === 'none'
  })()
  if (!sameOriginOk)
    throw createError({ statusCode: 403, statusMessage: 'cross_origin_link_blocked' })

  const { userId } = await authenticateUser(event)
  const db = useDrizzle(event)
  const result = await attachIdentityToUser(db, userId, provider, identity)
  if (!result.ok) {
    if (result.reason === 'already_linked_other_user')
      return sendRedirect(event, `/account?error=link_conflict&provider=${provider}`)
    return sendRedirect(event, `/account?notice=already_linked&provider=${provider}`)
  }

  try {
    await useAuthHooks().callHook('user:identity-linked', {
      event,
      user: { id: userId, source: null },
      identity: result.identity,
    })
  }
  catch (err) {
    logger.error('[auth] identity-linked hook failed:', err)
  }

  return sendRedirect(event, `/account?notice=linked&provider=${provider}`)
}
