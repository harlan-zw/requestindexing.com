import type { H3Event } from 'h3'
import type { PageTask } from '#layers/pro-saas/shared/page-task'
import type { AuthIdentityRow, AuthProviderId, SessionUser } from '../../../shared/types/auth'

export function buildSessionUser(
  user: { id: number, currentTeamId?: number | null },
  primaryIdentity: AuthIdentityRow,
): SessionUser {
  return {
    id: user.id,
    email: primaryIdentity.email,
    name: primaryIdentity.displayName,
    avatarUrl: primaryIdentity.avatarUrl,
    authProvider: primaryIdentity.provider,
    currentTeamId: user.currentTeamId ?? null,
  }
}

export async function setAuthSession(
  event: H3Event,
  user: { id: number, publicId: string, signInRevision: number, currentTeamId: number | null },
  identity: AuthIdentityRow,
  claimedPage: PageTask | null,
) {
  // Only the claimed page may cross an account change. Never transfer an
  // earlier account's pending integrations to the new sign-in.
  const { secure, gscEmail } = await getUserSession(event)
  const sameAccount = secure?.accountPublicId === user.publicId && (secure.signInRevision ?? 0) === user.signInRevision
  await replaceUserSession(event, {
    user: buildSessionUser(user, identity),
    gscEmail: sameAccount ? gscEmail : undefined,
    secure: {
      accountPublicId: user.publicId,
      signInRevision: user.signInRevision,
      pageTask: claimedPage ?? undefined,
      ...(sameAccount && {
        googleIndexingAuth: secure.googleIndexingAuth,
        bingPartnerConsent: secure.bingPartnerConsent,
      }),
    },
  })
}

export function rememberLastProvider(_event: H3Event, _providerId: AuthProviderId) {
  // No-op on the server: the last-used hint is browser-local (localStorage),
  // written by the login page on click. Server doesn't track it; kept here as a
  // seam for analytics/auditing if we ever change our minds.
}
