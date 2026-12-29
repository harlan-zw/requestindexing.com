import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { readPublicOrTeamDigest } from '../../../utils/deliver-indexing-digest'

// Publicly readable when a valid `?token=` is supplied, or by an authenticated
// member of the owning Team. Constant-time token verification prevents leaking
// token prefixes; invalid or missing tokens always answer 404.
export default defineProApiHandler({ caller: false }, async ({ event, db, caller }) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')

  const idOrPublic = getRouterParam(event, 'id')
  if (!idOrPublic)
    throw createError({ statusCode: 404, statusMessage: 'Digest not found' })

  const query = getQuery(event)
  const token = typeof query.token === 'string' ? query.token : undefined

  const digest = await readPublicOrTeamDigest(db, {
    idOrPublic,
    token,
    hasTeamAccess: teamId =>
      caller?.isAdmin === true
      || caller?.memberships.some(membership => membership.teamId === teamId) === true,
  })

  if (!digest)
    throw createError({ statusCode: 404, statusMessage: 'Digest not found' })

  return digest
})
