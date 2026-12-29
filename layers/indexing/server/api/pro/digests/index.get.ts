import { and, desc, eq, or } from 'drizzle-orm'
import { indexingDigests, sites } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { buildDigestShareUrl } from '../../../utils/deliver-indexing-digest'

export default defineProApiHandler({ team: { ability: 'read-data' } }, async ({ event, db, team }) => {
  const query = getQuery(event)
  const rawSiteId = typeof query.siteId === 'string' && query.siteId.trim() ? query.siteId.trim() : null
  const config = useRuntimeConfig()
  const origin = getRequestURL(event).origin || config.public.baseUrl

  let resolvedSiteId: string | null = null
  if (rawSiteId) {
    const site = await db.select({ id: sites.id })
      .from(sites)
      .where(and(
        eq(sites.teamId, team.team.teamId),
        or(eq(sites.id, rawSiteId), eq(sites.publicId, rawSiteId)),
      ))
      .get()
    resolvedSiteId = site?.id ?? null
  }

  const rows = await db.select()
    .from(indexingDigests)
    .where(and(
      eq(indexingDigests.teamId, team.team.teamId),
      ...(resolvedSiteId ? [eq(indexingDigests.siteId, resolvedSiteId)] : []),
    ))
    .orderBy(desc(indexingDigests.generatedAt))
    .limit(20)
    .all()

  return {
    digests: rows.map(row => ({
      id: row.id,
      publicId: row.publicId,
      siteId: row.siteId,
      period: row.period,
      periodLabel: row.periodLabel,
      scopeLabel: row.payload.scopeLabel,
      generatedAt: row.generatedAt.toISOString(),
      sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      deliveryStatus: row.deliveryStatus,
      shareUrl: buildDigestShareUrl(origin, row),
      totals: row.payload.totals,
    })),
  }
})
