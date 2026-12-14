import type { PublicThumbsFeedbackResponse } from '../utils/public-feedback'
import { and, eq, gte, sql } from 'drizzle-orm'
import { boundFeedbackContext } from '#layers/pro-saas/server/utils/feedback-operator-alert'
import { checkAnonymousFeedbackRateLimit } from '#layers/pro-saas/server/utils/rate-limit'
import { FEEDBACK_REASON_UPDATE_WINDOW_MS, PublicThumbsFeedbackSchema, resolveFeedbackPath } from '../utils/public-feedback'

export default defineEventHandler(async (event): Promise<PublicThumbsFeedbackResponse> => {
  await checkAnonymousFeedbackRateLimit(event, 'thumbs')
  const body = await readValidatedBody(event, PublicThumbsFeedbackSchema.parse)
  const { thumbs, toolId, context, feedbackId, reason } = body
  const path = resolveFeedbackPath({ toolId, referer: getHeader(event, 'referer') })

  const db = useDrizzle(event)
  let resolvedFeedbackId: number | undefined

  if (feedbackId !== undefined) {
    // Annotate an existing recent thumbs-down row on the same path without inserting a duplicate.
    if (reason !== undefined) {
      const cutoff = new Date(Date.now() - FEEDBACK_REASON_UPDATE_WINDOW_MS)
      const updated = await db.update(tables.feedback)
        .set({
          metadata: sql`CASE WHEN json_valid(${tables.feedback.metadata}) THEN json_set(${tables.feedback.metadata}, '$.reason', ${reason}) ELSE ${JSON.stringify({ reason })} END`,
        })
        .where(and(
          eq(tables.feedback.feedbackId, feedbackId),
          eq(tables.feedback.path, path),
          eq(tables.feedback.thumb, 'down'),
          gte(tables.feedback.createdAt, cutoff),
        ))
        .returning({ id: tables.feedback.feedbackId })
      resolvedFeedbackId = updated[0]?.id
    }
  }
  else {
    const [inserted] = await db.insert(tables.feedback).values({
      path,
      thumb: thumbs,
      metadata: {
        source: toolId ? 'tool-feedback' : 'site-feedback',
        ...(toolId ? { toolId } : {}),
        ...(reason ? { reason } : {}),
        ...(context ? { context: boundFeedbackContext(context) } : {}),
      },
    }).returning({ id: tables.feedback.feedbackId })
    resolvedFeedbackId = inserted?.id
  }

  const stats = await db
    .select({
      up: sql<number>`sum(case when thumb = 'up' then 1 else 0 end)`,
      down: sql<number>`sum(case when thumb = 'down' then 1 else 0 end)`,
    })
    .from(tables.feedback)
    .where(sql`path = ${path} and thumb is not null`)
    .get()

  return {
    ...(resolvedFeedbackId !== undefined ? { feedbackId: resolvedFeedbackId } : {}),
    thumbs,
    stats: { up: Number(stats?.up || 0), down: Number(stats?.down || 0) },
  }
})
