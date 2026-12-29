import { and, eq, or } from 'drizzle-orm'
import { useGscdumpClient } from '#layers/pro-gsc/server/utils/gscdump-client'
import { sites } from '#layers/pro-saas/server/database'
import { defineProApiHandler } from '#layers/pro-saas/server/utils/handler'
import { ProError } from '#layers/pro-saas/shared/errors'
import { createShareDigestSchema } from '../../../../shared/alert-triggers'
import { createGscdumpDigestSnapshotReader } from '../../../utils/build-indexing-digest'
import { createShareableIndexingDigest } from '../../../utils/deliver-indexing-digest'

export default defineProApiHandler(
  { team: { ability: 'write-data' }, body: createShareDigestSchema },
  async ({ event, db, caller, team, body }) => {
    let resolvedSiteId: string | null = null
    if (body.siteId) {
      const site = await db.select({ id: sites.id })
        .from(sites)
        .where(and(
          eq(sites.teamId, team.team.teamId),
          or(eq(sites.id, body.siteId), eq(sites.publicId, body.siteId)),
        ))
        .get()
      if (!site)
        throw new ProError('not_found', { message: 'Site not found in this Team.' })
      resolvedSiteId = site.id
    }

    const config = useRuntimeConfig()
    const origin = getRequestURL(event).origin || config.public.baseUrl
    const readSiteSnapshot = createGscdumpDigestSnapshotReader(useGscdumpClient())

    const { digest, shareUrl } = await createShareableIndexingDigest({
      db,
      now: new Date(),
      baseUrl: origin,
      readSiteSnapshot,
    }, {
      teamId: team.team.teamId,
      userId: caller.user.id,
      siteId: resolvedSiteId,
      windowDays: body.days ?? 28,
    })

    return {
      id: digest.id,
      publicId: digest.publicId,
      shareToken: digest.shareToken,
      shareUrl,
      periodLabel: digest.periodLabel,
      generatedAt: digest.generatedAt.toISOString(),
    }
  },
)
