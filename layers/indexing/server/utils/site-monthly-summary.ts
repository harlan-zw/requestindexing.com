import type { IndexingAlertRuleRow } from '#layers/pro-saas/server/database'
import { and, eq, isNull, or } from 'drizzle-orm'
import { indexingAlertRules, sites } from '#layers/pro-saas/server/database'
import { INDEXING_ALERT_PRESETS, nextMonthlyDigestSendAt } from '../../shared/alert-triggers'

type Db = ReturnType<typeof useDrizzle>

export type MonthlySummaryOptInOutcome
  = | { _tag: 'Created', rule: IndexingAlertRuleRow }
    | { _tag: 'Covered', rule: IndexingAlertRuleRow }
    | { _tag: 'SiteNotFound' }

/**
 * 1-click "Turn on monthly summary" for a Site.
 * Idempotent: if an active `monthly-recap` rule already covers this Site
 * (either scoped to this Site or to all Sites in the Team), returns `Covered`
 * without creating a duplicate rule.
 */
export async function enableSiteMonthlySummary(
  db: Db,
  input: { teamId: number, userId: number, siteId: string, now?: Date },
): Promise<MonthlySummaryOptInOutcome> {
  const now = input.now ?? new Date()
  const site = await db.select({
    id: sites.id,
    publicId: sites.publicId,
    domain: sites.domain,
    property: sites.property,
  })
    .from(sites)
    .where(and(
      eq(sites.teamId, input.teamId),
      or(eq(sites.id, input.siteId), eq(sites.publicId, input.siteId)),
    ))
    .get()

  if (!site)
    return { _tag: 'SiteNotFound' }

  const existing = await db.select()
    .from(indexingAlertRules)
    .where(and(
      eq(indexingAlertRules.teamId, input.teamId),
      eq(indexingAlertRules.presetId, 'monthly-recap'),
      eq(indexingAlertRules.disabled, false),
      or(eq(indexingAlertRules.siteId, site.id), isNull(indexingAlertRules.siteId)),
    ))
    .get()

  if (existing)
    return { _tag: 'Covered', rule: existing }

  const preset = INDEXING_ALERT_PRESETS['monthly-recap']
  const siteLabel = site.domain || site.property
  const [created] = await db.insert(indexingAlertRules)
    .values({
      teamId: input.teamId,
      userId: input.userId,
      siteId: site.id,
      name: `Monthly indexing summary · ${siteLabel}`,
      presetId: 'monthly-recap',
      kind: 'cadence',
      params: { ...preset.defaultParams },
      channels: { email: true },
      disabled: false,
      nextSendAt: nextMonthlyDigestSendAt(preset.defaultParams, now),
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  return { _tag: 'Created', rule: created! }
}
