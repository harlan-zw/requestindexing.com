/**
 * Per-recipient rolling 24h burst cap, ported from nuxtseo.com.
 *
 * Counts deliveries by intended recipient (`recipient_key`), so shadow previews
 * exercise the same cap that live sends will. Operator addresses (`shadowTo`
 * and `liveTo`) are exempt.
 */

import { parseRolloutLiveTo } from './rollout'

export const DEFAULT_NOTIFICATION_RECIPIENT_DAILY_CAP = 8
export const BURST_WINDOW_MS = 24 * 60 * 60 * 1000

export interface BurstCapConfig {
  dailyCap?: unknown
  shadowTo?: unknown
  liveTo?: unknown
}

export function resolveRecipientDailyCap(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_NOTIFICATION_RECIPIENT_DAILY_CAP
}

export function buildBurstExemptRecipients(config: BurstCapConfig): Set<string> {
  const exempt = new Set<string>()
  if (typeof config.shadowTo === 'string' && config.shadowTo.trim())
    exempt.add(config.shadowTo.trim().toLowerCase())
  for (const email of parseRolloutLiveTo(config.liveTo))
    exempt.add(email)
  return exempt
}

export function normalizeBurstRecipient(value: string): string {
  return value.trim().toLowerCase()
}

export async function isRecipientBurstCapped(opts: {
  recipientKey: string
  cap: number
  exemptRecipients?: ReadonlySet<string>
  countSentLast24h: (recipientKey: string) => Promise<number>
}): Promise<boolean> {
  const normalized = normalizeBurstRecipient(opts.recipientKey)
  if (!normalized || opts.exemptRecipients?.has(normalized))
    return false
  const sentCount = await opts.countSentLast24h(normalized)
  return sentCount >= opts.cap
}
