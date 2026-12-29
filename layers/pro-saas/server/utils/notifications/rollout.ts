/**
 * Notification rollout gate (`off | shadow | live`), ported from nuxtseo.com.
 *
 * Defaults safely to `off` so nothing sends until an operator flips a category
 * (or per-type / per-preset override) to `shadow` or `live`.
 *
 * - `off`:    persist delivery row as skipped (`rollout-<category>-disabled`).
 * - `shadow`: redirect email to `shadowTo` with `[→recipient]` subject prefix;
 *             hold non-email channels (`rollout-<category>-shadow-held`) unless
 *             the recipient is in `liveTo`.
 * - `live`:   deliver normally to the intended recipient.
 */

export const NOTIFICATION_ROLLOUT_CATEGORIES = ['alerts', 'reports', 'lifecycle'] as const

export type NotificationRolloutCategory = typeof NOTIFICATION_ROLLOUT_CATEGORIES[number]
export type NotificationRolloutState = 'off' | 'shadow' | 'live'

export type NotificationRolloutFlags = Record<NotificationRolloutCategory, NotificationRolloutState>

export const NOTIFICATION_TYPE_CATEGORY: Record<string, NotificationRolloutCategory> = {
  alert_notice: 'alerts',
  monthly_digest: 'reports',
}

export function normalizeRolloutState(value: unknown): NotificationRolloutState {
  if (value === true || value === 'true' || value === 'live')
    return 'live'
  if (value === 'shadow')
    return 'shadow'
  return 'off'
}

export function parseRolloutTypeOverrides(value: unknown): ReadonlyMap<string, NotificationRolloutState> {
  const overrides = new Map<string, NotificationRolloutState>()
  if (typeof value !== 'string')
    return overrides
  for (const entry of value.split(/[\s,]+/)) {
    const [key, state, ...rest] = entry.split('=')
    if (!key || rest.length || (state !== 'off' && state !== 'shadow' && state !== 'live'))
      continue
    overrides.set(key.trim(), state)
  }
  return overrides
}

export function parseRolloutLiveTo(value: unknown): string[] {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,]+/)
      : []
  const seen = new Set<string>()
  for (const raw of rawValues) {
    if (typeof raw !== 'string')
      continue
    const email = raw.trim().toLowerCase()
    if (email)
      seen.add(email)
  }
  return [...seen]
}

export function isValidShadowTarget(value: unknown): value is string {
  if (typeof value !== 'string')
    return false
  const trimmed = value.trim()
  return /^[^\s,;@]+@[^\s,;@][^\s,.;@]*\.[^\s,;@]+$/.test(trimmed)
}

const ROLLOUT_STATE_RANK: Record<NotificationRolloutState, number> = { off: 0, shadow: 1, live: 2 }

export function mostRestrictiveRolloutState(states: readonly NotificationRolloutState[]): NotificationRolloutState {
  let result: NotificationRolloutState = 'live'
  for (const state of states) {
    if (ROLLOUT_STATE_RANK[state] < ROLLOUT_STATE_RANK[result])
      result = state
  }
  return result
}

export interface NotificationRolloutConfig {
  flags: NotificationRolloutFlags
  overrides?: ReadonlyMap<string, NotificationRolloutState>
  shadowTo?: string
  liveTo?: readonly string[]
}

export function resolveRolloutState(input: {
  type: string
  presetId?: string | null
  flags: NotificationRolloutFlags
  overrides?: ReadonlyMap<string, NotificationRolloutState>
}): { _tag: 'unclassified' } | { _tag: 'resolved', category: NotificationRolloutCategory, state: NotificationRolloutState } {
  const category = NOTIFICATION_TYPE_CATEGORY[input.type]
  if (!category)
    return { _tag: 'unclassified' }

  if (input.overrides?.size) {
    if (input.presetId) {
      const presetOverride = input.overrides.get(`${input.type}:${input.presetId}`)
      if (presetOverride)
        return { _tag: 'resolved', category, state: presetOverride }
    }
    const typeOverride = input.overrides.get(input.type)
    if (typeOverride)
      return { _tag: 'resolved', category, state: typeOverride }
  }

  return {
    _tag: 'resolved',
    category,
    state: normalizeRolloutState(input.flags[category]),
  }
}

export type RolloutDecision
  = | { action: 'send' }
    | { action: 'shadow', redirectTo: string }
    | { action: 'hold', reason: string }

export function evaluateNotificationRollout(input: {
  type: string
  channel: 'email' | 'discord' | 'slack' | 'webhook'
  recipient?: string
  presetIds?: readonly (string | null | undefined)[]
  config: NotificationRolloutConfig
}): RolloutDecision {
  const presetIds = input.presetIds?.filter((id): id is string => typeof id === 'string' && id.length > 0) ?? []
  const resolutions = (presetIds.length ? presetIds : [null])
    .map(presetId => resolveRolloutState({
      type: input.type,
      presetId,
      flags: input.config.flags,
      overrides: input.config.overrides,
    }))

  const first = resolutions[0]!
  if (first._tag === 'unclassified')
    return { action: 'hold', reason: `rollout-unclassified:${input.type}` }

  const category = first.category
  const state = mostRestrictiveRolloutState(
    resolutions.map(r => (r as Extract<typeof r, { _tag: 'resolved' }>).state),
  )

  if (state === 'off')
    return { action: 'hold', reason: `rollout-${category}-disabled` }

  if (state === 'live')
    return { action: 'send' }

  // Shadow state: email allowlisted recipients go live; other emails redirect to shadowTo;
  // non-email channels are held because they cannot preview to an operator inbox.
  if (input.channel === 'email' && input.recipient) {
    const normalized = input.recipient.trim().toLowerCase()
    const liveAllowlist = new Set((input.config.liveTo ?? []).map(e => e.trim().toLowerCase()))
    if (liveAllowlist.has(normalized))
      return { action: 'send' }
    if (isValidShadowTarget(input.config.shadowTo))
      return { action: 'shadow', redirectTo: input.config.shadowTo.trim() }
    return { action: 'hold', reason: `rollout-${category}-shadow-no-target` }
  }

  return { action: 'hold', reason: `rollout-${category}-shadow-held` }
}

/** Read rollout config from Nitro `useRuntimeConfig()` safely, defaulting to `off`. */
export function readNotificationRolloutConfig(runtimeConfig: Record<string, unknown> = {}): NotificationRolloutConfig {
  const rollout = (runtimeConfig.notificationRollout ?? {}) as Record<string, unknown>
  return {
    flags: {
      alerts: normalizeRolloutState(rollout.alerts),
      reports: normalizeRolloutState(rollout.reports),
      lifecycle: normalizeRolloutState(rollout.lifecycle),
    },
    overrides: parseRolloutTypeOverrides(runtimeConfig.notificationRolloutTypes),
    shadowTo: typeof runtimeConfig.notificationRolloutShadowTo === 'string'
      ? runtimeConfig.notificationRolloutShadowTo.trim()
      : undefined,
    liveTo: parseRolloutLiveTo(runtimeConfig.notificationRolloutLiveTo),
  }
}
