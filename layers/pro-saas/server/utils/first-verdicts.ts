// What the first-verdicts email says, ported from gscdump.com's initial URL
// Inspection digest (#1831). gscdump skips that email for a partner's Site and
// sends `site.indexing.ready` instead, so this app sends its own.
//
// The numbers come from gscdump's saved URL Inspection results, read when the
// email sends. The reason is one of COPY.md's five plain reasons, never an
// engine code.

import type { EmailValues } from './email-template'
import { and, eq, inArray } from 'drizzle-orm'
import { AGENT_SETUP_OPTIONS } from '#layers/pro-gsc/shared/agent-setup'
import { proEvents } from '../database'

type Db = ReturnType<typeof useDrizzle>

/**
 * COPY.md, Landing page assets, Reason 1 to 5 and each First fix, word for
 * word. Each reason sums gscdump issue types, grouped as
 * `indexingDiagnosisCounts` groups them for the Indexing page. The canonical
 * reason reads Google's not-indexed coverage states instead of
 * `canonical_mismatch`, because gscdump counts a canonical mismatch on an
 * indexed URL too. A tie goes to the earlier reason, as the stages run in
 * that order.
 */
const FIRST_VERDICT_REASONS: ReadonlyArray<{ issueTypes: readonly string[], reason: string, fix: string }> = [
  { issueTypes: ['unknown_to_google'], reason: 'Google does not know the URL.', fix: 'Add it to your sitemap. Link to it from a page Google already indexed.' },
  { issueTypes: ['discovered_not_indexed'], reason: 'Google knows the URL but has not crawled it.', fix: 'Link to it from your indexed pages. Cut thin URLs, such as empty tag pages.' },
  {
    issueTypes: ['blocked_robots', 'server_error', 'access_denied', 'access_forbidden', 'blocked_4xx', 'redirect_error', 'crawl_error', 'not_found', 'soft_404'],
    reason: 'Google could not fetch the URL.',
    fix: 'Check robots.txt, server errors, logins, and redirects.',
  },
  { issueTypes: ['noindex', 'alternate_canonical', 'duplicate_no_canonical'], reason: 'A signal tells Google to skip the URL.', fix: 'If this URL should appear separately in search, check for an unintended noindex tag or canonical pointing elsewhere.' },
  { issueTypes: ['crawled_not_indexed'], reason: 'Google crawled the page and chose not to index it.', fix: 'Compare it with similar pages on your Site. Improve it, or merge it into the stronger page.' },
]

export interface FirstVerdictsReason {
  reason: string
  fix: string
  /** URLs with this reason, at most the not-indexed count. Reasons can overlap, so they never add up to it. */
  urls: number
}

export type FirstVerdicts
  /** gscdump has saved no URL Inspection result for the Site yet. */
  = | { _tag: 'NotReady' }
    | { _tag: 'Ready', inspected: number, indexed: number, topReason: FirstVerdictsReason | null }

/** The diagnostics fields the email reads, from `partner.sites.indexing.diagnostics.get`. */
export interface FirstVerdictsDiagnostics {
  summary: { totalUrls: number, indexed: number }
  issues: ReadonlyArray<{ type: string, label: string, count: number }>
}

export function summarizeFirstVerdicts(diagnostics: FirstVerdictsDiagnostics): FirstVerdicts {
  const inspected = Math.max(0, Math.round(diagnostics.summary.totalUrls))
  if (inspected === 0)
    return { _tag: 'NotReady' }
  const indexed = Math.min(inspected, Math.max(0, Math.round(diagnostics.summary.indexed)))
  const notIndexed = inspected - indexed
  const countOf = (type: string) => diagnostics.issues
    .filter(issue => issue.type === type)
    .reduce((sum, issue) => sum + Math.max(0, issue.count), 0)
  let topReason: FirstVerdictsReason | null = null
  if (notIndexed > 0) {
    for (const entry of FIRST_VERDICT_REASONS) {
      const urls = Math.min(notIndexed, entry.issueTypes.reduce((sum, type) => sum + countOf(type), 0))
      if (urls > (topReason?.urls ?? 0))
        topReason = { reason: entry.reason, fix: entry.fix, urls }
    }
  }
  return { _tag: 'Ready', inspected, indexed, topReason }
}

const formatCount = (value: number) => new Intl.NumberFormat('en').format(value)

/** The email's values. A null leaves its paragraph out of the email. */
export function firstVerdictsValues(input: {
  verdicts: Extract<FirstVerdicts, { _tag: 'Ready' }>
  domain: string
  siteIndexingUrl: string
  chatApp: string | null
}): EmailValues {
  const { verdicts } = input
  const top = verdicts.topReason
  return {
    DOMAIN: input.domain,
    SITE_INDEXING_URL: input.siteIndexingUrl,
    INDEXED_COUNT: formatCount(verdicts.indexed),
    INSPECTED_COUNT: formatCount(verdicts.inspected),
    TOP_REASON_URLS: top ? `${formatCount(top.urls)} ${top.urls === 1 ? 'URL' : 'URLs'}` : null,
    TOP_REASON: top?.reason ?? null,
    FIRST_FIX: top?.fix ?? null,
    AGENT_NAME: input.chatApp,
  }
}

/**
 * The chat apps Agent setup offers, by the names people know. A coding agent
 * names no single product, so it gets no line, as on gscdump.com (#1716).
 */
const CHAT_APP_NAMES: ReadonlyMap<string, string> = new Map(
  AGENT_SETUP_OPTIONS.filter(option => option.route !== 'coding-agent').map(option => [option.route, option.label]),
)

/**
 * The chat app the user chose in Agent setup, or null. The latest of
 * `agent_setup_selected` and `agent_setup_skipped` decides, as the admin
 * funnel reads it, so a later Skip agent setup wins over an earlier choice.
 */
export async function readChosenChatApp(db: Db, userId: number): Promise<string | null> {
  const rows = await db.select({ id: proEvents.proEventId, type: proEvents.type, payload: proEvents.payload, createdAt: proEvents.createdAt })
    .from(proEvents)
    .where(and(eq(proEvents.userId, userId), inArray(proEvents.type, ['agent_setup_selected', 'agent_setup_skipped'])))
    .all()
  const latest = rows.reduce<typeof rows[number] | null>(
    (last, row) => !last || row.createdAt > last.createdAt || (row.createdAt === last.createdAt && row.id > last.id) ? row : last,
    null,
  )
  if (latest?.type !== 'agent_setup_selected')
    return null
  const agent = (latest.payload as { agent?: unknown } | null)?.agent
  return typeof agent === 'string' ? CHAT_APP_NAMES.get(agent) ?? null : null
}
