import { z } from 'zod'
import { authenticateUser } from '~~/layers/core/server/app/utils/auth'
import { useAuthHooks } from '../../utils/auth/hooks'
import { disconnectIdentity } from '../../utils/auth/identity'

const Body = z.object({
  provider: z.enum(['github', 'google']),
})

// Removing a provider ends the account's previous browser sessions.
export default defineEventHandler(async (event) => {
  const account = await authenticateUser(event)
  const { provider } = await readValidatedBody(event, Body.parse)

  const db = useDrizzle(event)
  const result = await disconnectIdentity(db, account, provider, useAppConfig().proSaas?.features)
  if (!result.ok) {
    if (result.reason === 'last_identity')
      throw createError({ statusCode: 422, statusMessage: 'Cannot disconnect your only sign-in method' })
    throw createError({ statusCode: 404, statusMessage: 'Identity not found' })
  }

  await useAuthHooks().callHook('user:identity-removed', { event, userId: account.userId, provider })

  await clearUserSession(event)
  return { ok: true, forceLogout: true }
})
