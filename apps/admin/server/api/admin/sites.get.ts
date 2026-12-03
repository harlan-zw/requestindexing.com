import { and, eq, isNull, not } from 'drizzle-orm'
import { sites } from '~~/layers/core/server/db/schema'
import { requireAdminOrApiKey } from '../../utils/admin'

export default defineEventHandler(async (e) => {
  await requireAdminOrApiKey(e)
  const db = useDrizzle()
  return db.query.sites.findMany({
    where: and(
      eq(sites.active, true),
      not(isNull(sites.domain)),
    ),
  })
})
