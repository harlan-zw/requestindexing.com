import { z } from 'zod'
import { checkWebhookUrl } from '#layers/pro-saas/shared/webhook-url'

/**
 * Minimum number of newly excluded pages before `new-indexing-issues` fires.
 * Ported from nuxtseo.com: a floor of 1 fired on ordinary single-page churn;
 * 5 pages leaving the index in one check is the smallest change worth an alert.
 */
export const NEW_INDEXING_ISSUE_THRESHOLD = 5

/** Default relative coverage drop (20%) for `indexed-pages-drop`. */
export const DEFAULT_INDEXED_DROP_PERCENT = 0.2

/** Minimum prior indexed URLs before relative drop fires (avoids tiny-site noise). */
export const DEFAULT_INDEXED_MIN_PREVIOUS = 10

/** Default absolute indexed floor when using `comparator: 'below'`. */
export const DEFAULT_INDEXED_FLOOR = 100

/** Default monthly digest send day (4th of the month, after Search Console settles). */
export const DEFAULT_MONTHLY_DAY_OF_MONTH = 4

/** Default monthly digest send hour in UTC. */
export const DEFAULT_MONTHLY_HOUR_UTC = 17

export const INDEXING_ALERT_PRESET_IDS = [
  'indexed-pages-drop',
  'new-indexing-issues',
  'sitemap-drop',
  'monthly-recap',
] as const

export type IndexingAlertPresetId = typeof INDEXING_ALERT_PRESET_IDS[number]
export type IndexingAlertKind = 'threshold' | 'cadence'

export interface IndexingAlertPreset {
  id: IndexingAlertPresetId
  kind: IndexingAlertKind
  label: string
  shortLabel: string
  description: string
  defaultParams: Record<string, unknown>
}

export const INDEXING_ALERT_PRESETS: Record<IndexingAlertPresetId, IndexingAlertPreset> = {
  'indexed-pages-drop': {
    id: 'indexed-pages-drop',
    kind: 'threshold',
    label: 'Indexed coverage drop',
    shortLabel: 'Coverage drop',
    description: 'Alert when reported indexed URLs drop by a configured percentage or fall below a floor.',
    defaultParams: {
      comparator: 'relative_drop',
      dropPercent: DEFAULT_INDEXED_DROP_PERCENT,
      minPreviousIndexed: DEFAULT_INDEXED_MIN_PREVIOUS,
      threshold: DEFAULT_INDEXED_FLOOR,
      quietPeriodHours: 24,
    },
  },
  'new-indexing-issues': {
    id: 'new-indexing-issues',
    kind: 'threshold',
    label: 'De-indexed pages and new exclusions',
    shortLabel: 'De-indexing alert',
    description: 'Alert when Google newly excludes at least 5 pages from the index.',
    defaultParams: {
      threshold: NEW_INDEXING_ISSUE_THRESHOLD,
      quietPeriodHours: 24,
    },
  },
  'sitemap-drop': {
    id: 'sitemap-drop',
    kind: 'threshold',
    label: 'Sitemap URL drop',
    shortLabel: 'Sitemap drop',
    description: 'Alert when a persisted sitemap URL count drop is detected across snapshots.',
    defaultParams: {
      quietPeriodHours: 24,
    },
  },
  'monthly-recap': {
    id: 'monthly-recap',
    kind: 'cadence',
    label: 'Monthly indexing summary',
    shortLabel: 'Monthly summary',
    description: 'Monthly indexing change digest: indexed count delta, newly indexed and de-indexed URLs, Submissions sent, and sitemap health.',
    defaultParams: {
      cadence: 'monthly',
      dayOfMonth: DEFAULT_MONTHLY_DAY_OF_MONTH,
      hourUtc: DEFAULT_MONTHLY_HOUR_UTC,
    },
  },
}

export function getIndexingAlertPreset(presetId: string): IndexingAlertPreset | null {
  if (presetId in INDEXING_ALERT_PRESETS)
    return INDEXING_ALERT_PRESETS[presetId as IndexingAlertPresetId]
  return null
}

export interface AlertRuleChannels {
  email?: boolean
  discord?: boolean
  discordWebhookUrl?: string
  slack?: boolean
  slackWebhookUrl?: string
  webhook?: boolean
  webhookUrl?: string
  webhookSecret?: string
}

export interface AlertNoticeEvidenceItem {
  label: string
  value: string
  secondary?: string
  url?: string
  tone?: 'critical' | 'warning' | 'info' | 'success' | 'neutral'
}

export interface AlertDeliveryOutboxPayload {
  deliveryPhase: 'off' | 'shadow' | 'live'
  presetId: IndexingAlertPresetId
  sourceEventKey: string
  label: string
  reason: string
  finding?: string
  evidence?: AlertNoticeEvidenceItem[]
  evidenceTotal?: number
  siteUrl?: string
  link: string
  emailEventKey?: string
}

export const alertRuleChannelsSchema = z.object({
  email: z.boolean().optional(),
  discord: z.boolean().optional(),
  discordWebhookUrl: z.string().trim().max(2000).optional(),
  slack: z.boolean().optional(),
  slackWebhookUrl: z.string().trim().max(2000).optional(),
  webhook: z.boolean().optional(),
  webhookUrl: z.string().trim().max(2000).optional(),
  webhookSecret: z.string().trim().max(500).optional(),
}).superRefine((value, ctx) => {
  if (value.discord) {
    if (!value.discordWebhookUrl) {
      ctx.addIssue({ code: 'custom', path: ['discordWebhookUrl'], message: 'Enter a Discord incoming webhook URL.' })
    }
    else {
      const check = checkWebhookUrl(value.discordWebhookUrl, 'discord')
      if (!check.ok)
        ctx.addIssue({ code: 'custom', path: ['discordWebhookUrl'], message: `Invalid Discord webhook URL: ${check.reason}.` })
    }
  }
  if (value.slack) {
    if (!value.slackWebhookUrl) {
      ctx.addIssue({ code: 'custom', path: ['slackWebhookUrl'], message: 'Enter a Slack incoming webhook URL.' })
    }
    else {
      const check = checkWebhookUrl(value.slackWebhookUrl, 'slack')
      if (!check.ok)
        ctx.addIssue({ code: 'custom', path: ['slackWebhookUrl'], message: `Invalid Slack webhook URL: ${check.reason}.` })
    }
  }
  if (value.webhook) {
    if (!value.webhookUrl) {
      ctx.addIssue({ code: 'custom', path: ['webhookUrl'], message: 'Enter an HTTPS webhook URL.' })
    }
    else {
      const check = checkWebhookUrl(value.webhookUrl, 'public')
      if (!check.ok)
        ctx.addIssue({ code: 'custom', path: ['webhookUrl'], message: `Invalid webhook URL: ${check.reason}.` })
    }
  }
})

export function normalizeAlertRuleChannels(raw: AlertRuleChannels | null | undefined): AlertRuleChannels {
  return {
    email: raw?.email !== false,
    discord: Boolean(raw?.discord && raw?.discordWebhookUrl),
    ...(raw?.discordWebhookUrl ? { discordWebhookUrl: raw.discordWebhookUrl.trim() } : {}),
    slack: Boolean(raw?.slack && raw?.slackWebhookUrl),
    ...(raw?.slackWebhookUrl ? { slackWebhookUrl: raw.slackWebhookUrl.trim() } : {}),
    webhook: Boolean(raw?.webhook && raw?.webhookUrl),
    ...(raw?.webhookUrl ? { webhookUrl: raw.webhookUrl.trim() } : {}),
    ...(raw?.webhookSecret ? { webhookSecret: raw.webhookSecret.trim() } : {}),
  }
}

export function hasRealtimeChannel(channels: AlertRuleChannels | null | undefined): boolean {
  if (!channels)
    return false
  return Boolean(
    (channels.discord && channels.discordWebhookUrl)
    || (channels.slack && channels.slackWebhookUrl)
    || (channels.webhook && channels.webhookUrl),
  )
}

export function hasAnyChannel(channels: AlertRuleChannels | null | undefined): boolean {
  if (!channels)
    return false
  return Boolean(channels.email || hasRealtimeChannel(channels))
}

export const createIndexingAlertRuleSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  presetId: z.enum(INDEXING_ALERT_PRESET_IDS),
  siteId: z.string().trim().min(1).nullable().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  channels: alertRuleChannelsSchema.optional(),
  disabled: z.boolean().optional(),
})

export const updateIndexingAlertRuleSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  siteId: z.string().trim().min(1).nullable().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  channels: alertRuleChannelsSchema.optional(),
  disabled: z.boolean().optional(),
})

export const monthlySummaryOptInSchema = z.object({
  siteId: z.string().trim().min(1),
})

export const createShareDigestSchema = z.object({
  siteId: z.string().trim().min(1).nullable().optional(),
  days: z.number().int().min(7).max(90).optional(),
})

const NUMERIC_KEYS = new Set([
  'threshold',
  'dropPercent',
  'minPreviousIndexed',
  'quietPeriodHours',
  'dayOfMonth',
  'hourUtc',
])

const STRING_KEYS = new Set(['comparator', 'cadence'])

export function normalizeIndexingAlertParams(
  presetId: IndexingAlertPresetId,
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const preset = INDEXING_ALERT_PRESETS[presetId]
  const out: Record<string, unknown> = { ...preset.defaultParams }
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (NUMERIC_KEYS.has(key) && typeof value === 'number' && Number.isFinite(value)) {
      if (key === 'quietPeriodHours')
        out[key] = Math.max(0, Math.min(168, Math.round(value)))
      else if (key === 'dropPercent')
        out[key] = Math.max(0.05, Math.min(0.95, value))
      else if (key === 'dayOfMonth')
        out[key] = Math.max(1, Math.min(28, Math.round(value)))
      else if (key === 'hourUtc')
        out[key] = Math.max(0, Math.min(23, Math.round(value)))
      else if (key === 'threshold')
        out[key] = Math.max(1, Math.round(value))
      else if (key === 'minPreviousIndexed')
        out[key] = Math.max(1, Math.round(value))
      continue
    }
    if (STRING_KEYS.has(key) && typeof value === 'string' && value.trim())
      out[key] = value.trim()
  }
  return out
}

/**
 * Compute the next UTC send time for a monthly indexing summary rule.
 * Defaults to the 4th of the month at 17:00 UTC so Google Search Console data
 * for the closed month has settled.
 */
export function nextMonthlyDigestSendAt(params: Record<string, unknown> | undefined, now: Date): Date {
  const day = typeof params?.dayOfMonth === 'number' && Number.isFinite(params.dayOfMonth)
    ? Math.max(1, Math.min(28, Math.round(params.dayOfMonth)))
    : DEFAULT_MONTHLY_DAY_OF_MONTH
  const hour = typeof params?.hourUtc === 'number' && Number.isFinite(params.hourUtc)
    ? Math.max(0, Math.min(23, Math.round(params.hourUtc)))
    : DEFAULT_MONTHLY_HOUR_UTC

  const candidate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour, 0, 0, 0))
  if (candidate.getTime() > now.getTime())
    return candidate
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day, hour, 0, 0, 0))
}

/** Previous calendar month period key (`YYYY-MM`), readable label (`November 2026`), and inclusive UTC date bounds. */
export function previousMonthPeriod(now: Date): { period: string, periodLabel: string, days: number, startDate: string, endDate: string } {
  const year = now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear()
  const monthIndex = now.getUTCMonth() === 0 ? 11 : now.getUTCMonth() - 1
  const month = String(monthIndex + 1).padStart(2, '0')
  const monthDate = new Date(Date.UTC(year, monthIndex, 1))
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  const periodLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(monthDate)
  return {
    period: `${year}-${month}`,
    periodLabel,
    days: daysInMonth,
    startDate: `${year}-${month}-01`,
    endDate: `${year}-${month}-${String(daysInMonth).padStart(2, '0')}`,
  }
}

export function summarizeIndexingAlertRule(presetId: IndexingAlertPresetId, params: Record<string, unknown> | undefined): string {
  const normalized = normalizeIndexingAlertParams(presetId, params)
  if (presetId === 'monthly-recap') {
    const day = Number(normalized.dayOfMonth ?? DEFAULT_MONTHLY_DAY_OF_MONTH)
    const hour = Number(normalized.hourUtc ?? DEFAULT_MONTHLY_HOUR_UTC)
    return `Monthly on day ${day} at ${String(hour).padStart(2, '0')}:00 UTC`
  }
  if (presetId === 'new-indexing-issues') {
    const threshold = Number(normalized.threshold ?? NEW_INDEXING_ISSUE_THRESHOLD)
    return `${threshold}+ newly excluded pages`
  }
  if (presetId === 'indexed-pages-drop') {
    if (normalized.comparator === 'below')
      return `Indexed pages below ${Number(normalized.threshold ?? DEFAULT_INDEXED_FLOOR).toLocaleString('en-US')}`
    const pct = Math.round(Number(normalized.dropPercent ?? DEFAULT_INDEXED_DROP_PERCENT) * 100)
    return `Indexed pages drop ${pct}%+`
  }
  return 'Persisted sitemap URL drop'
}
