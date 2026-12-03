import { desc } from 'drizzle-orm'
import { failedJobs, jobs } from '~~/layers/core/server/db/schema'
import { requireAdminOrApiKey } from '../../utils/admin'

export default defineEventHandler(async (e) => {
  await requireAdminOrApiKey(e)
  const db = useDrizzle()
  const recentJobs = await db.select().from(jobs).orderBy(desc(jobs.createdAt)).limit(1000)
  const recentFailed = await db.select().from(failedJobs).orderBy(desc(failedJobs.failedAt)).limit(100)
  return { jobs: recentJobs, failedJobs: recentFailed }
})
