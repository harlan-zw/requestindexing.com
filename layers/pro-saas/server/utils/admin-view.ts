import type { H3Event } from 'h3'
import { createError } from 'h3'
import { isAdminEmail } from '~~/apps/admin/server/utils/admin'
import { isValidAdminViewActor, parseAdminView } from '../../shared/admin-view-policy'

/** Set only after validating the server-sealed marker in the request middleware. */
export function isAdminView(event: H3Event): boolean {
  return (event.context as Record<string, unknown> | undefined)?.adminViewReadOnly === true
}

export async function requireAdminViewState(event: H3Event): Promise<boolean> {
  const session = await getUserSession(event)
  if (session.secure?.adminView === undefined)
    return false
  const parsed = parseAdminView(session.secure.adminView, session.user?.id, Date.now())
  if (parsed._tag === 'Err'
    || !isValidAdminViewActor(parsed.view, isAdminEmail)
    || isAdminEmail(session.user?.email)) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }
  ;(event.context as Record<string, unknown>).adminViewReadOnly = true
  return true
}
