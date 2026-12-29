// Typed Stripe billing and webhook runtime configuration parser.
// Live billing stays off until `stripeBillingEnabled` and valid Stripe keys
// are explicitly configured; sandbox reconciliation keeps its own test-only gate.

export interface StripeRuntimeConfigInput {
  stripeBillingEnabled?: unknown
  stripeReconciliationEnabled?: unknown
  stripeSecretKey?: string
  stripeWebhookSecret?: string
  stripePriceIdMonthly?: string
  stripePriceIdAnnual?: string
  public?: {
    baseUrl?: string
  }
}

export type StripeBillingConfig
  = | { _tag: 'Disabled' }
    | {
      _tag: 'Enabled'
      secretKey: string
      livemode: boolean
      priceIds: {
        monthly: string | null
        annual: string | null
      }
      baseUrl: string
    }

export type StripeWebhookConfig
  = | { _tag: 'Disabled' }
    | {
      _tag: 'Sandbox' | 'Billing'
      key: string
      webhookSecret: string
      livemode: boolean
    }

function flagEnabled(value: unknown): boolean {
  return value === true || value === 'true'
}

function isTestStripeKey(key: string): boolean {
  return /^(?:sk|rk)_test_/.test(key)
}

function isLiveStripeKey(key: string): boolean {
  return /^(?:sk|rk)_live_/.test(key)
}

function cleanPriceId(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed && trimmed.startsWith('price_') ? trimmed : null
}

function cleanBaseUrl(value: string | undefined): string {
  const trimmed = value?.trim().replace(/\/+$/, '')
  return trimmed || 'https://requestindexing.com'
}

export function stripeBillingConfiguration(config: StripeRuntimeConfigInput): StripeBillingConfig {
  if (!flagEnabled(config.stripeBillingEnabled))
    return { _tag: 'Disabled' }
  const secretKey = config.stripeSecretKey?.trim() ?? ''
  const livemode = isLiveStripeKey(secretKey)
  if (!livemode && !isTestStripeKey(secretKey))
    return { _tag: 'Disabled' }

  return {
    _tag: 'Enabled',
    secretKey,
    livemode,
    priceIds: {
      monthly: cleanPriceId(config.stripePriceIdMonthly),
      annual: cleanPriceId(config.stripePriceIdAnnual),
    },
    baseUrl: cleanBaseUrl(config.public?.baseUrl),
  }
}

export function stripeWebhookConfiguration(config: StripeRuntimeConfigInput): StripeWebhookConfig {
  const secretKey = config.stripeSecretKey?.trim() ?? ''
  const webhookSecret = config.stripeWebhookSecret?.trim() ?? ''
  if (!webhookSecret.startsWith('whsec_'))
    return { _tag: 'Disabled' }

  if (flagEnabled(config.stripeBillingEnabled)) {
    const livemode = isLiveStripeKey(secretKey)
    if (livemode || isTestStripeKey(secretKey))
      return { _tag: 'Billing', key: secretKey, webhookSecret, livemode }
    return { _tag: 'Disabled' }
  }

  if (flagEnabled(config.stripeReconciliationEnabled) && isTestStripeKey(secretKey))
    return { _tag: 'Sandbox', key: secretKey, webhookSecret, livemode: false }

  return { _tag: 'Disabled' }
}

/** Only allow internal `/pro/dashboard/*` paths as Stripe redirect targets. */
export function safeDashboardRedirectPath(value: string | undefined): string | null {
  if (!value || !value.startsWith('/pro/dashboard/'))
    return null
  if (value.includes('//') || value.includes('/../') || value.includes('\\'))
    return null
  return value
}

export async function createBillingIdempotencyKey(prefix: string, parts: readonly string[]): Promise<string> {
  const payload = new TextEncoder().encode(parts.join(':'))
  const digest = await crypto.subtle.digest('SHA-256', payload)
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return `${prefix}-${hex.slice(0, 48)}`
}
