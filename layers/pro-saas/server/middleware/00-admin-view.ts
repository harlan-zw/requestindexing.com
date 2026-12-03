import { createError, getRequestHeader, getRequestURL } from 'h3'
import { isAdminViewRequestAllowed } from '../../shared/admin-view-policy'
import { requireAdminViewState } from '../utils/admin-view'

export default defineEventHandler(async (event) => {
  const pathname = getRequestURL(event).pathname
  const method = event.method.toUpperCase()

  // Exiting must work even after a sealed user view has expired. Clearing the
  // cookie cannot grant or restore operator authority.
  if ((method === 'DELETE' && pathname === '/api/_auth/session')
    || (method === 'GET' && pathname === '/auth/logout')) {
    return
  }

  if (!await requireAdminViewState(event))
    return

  // An operator view must never switch principal through another credential.
  if (getRequestHeader(event, 'x-api-key')
    || getRequestHeader(event, 'authorization')
    || !isAdminViewRequestAllowed(method, pathname)) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }
})
