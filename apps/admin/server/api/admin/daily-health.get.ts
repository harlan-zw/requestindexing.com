import { runDailyCheckin } from '~~/server/utils/daily-checkin'
import { requireAdminOrApiKey } from '../../utils/admin'

export default defineEventHandler(async (event) => {
  await requireAdminOrApiKey(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return runDailyCheckin(event)
})
