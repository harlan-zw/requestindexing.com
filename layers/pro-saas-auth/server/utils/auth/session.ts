import type { H3Event } from 'h3'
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
  user: { id: number, publicId: string, currentTeamId: number | null },
  identity: AuthIdentityRow,
) {
  // Only the claimed page may cross an account change. Never transfer an
  // earlier account's pending integrations to the new sign-in.
  const { secure } = await getUserSession(event)
  const pageTask = secure?.pageTask?.ownerId === user.id ? secure.pageTask : undefined
  await replaceUserSession(event, {
    user: buildSessionUser(user, identity),
    secure: {
      accountPublicId: user.publicId,
      pageTask,
      ...(secure?.accountPublicId === user.publicId && {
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
