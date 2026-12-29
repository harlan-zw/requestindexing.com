import { H3 } from 'h3'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'
import { createStripeClient, retrieveStripeSubscription } from '../../utils/stripe-webhook'
import handler from './stripe.post'

const { reconcile, bindCheckout } = vi.hoisted(() => ({
  reconcile: vi.fn(),
  bindCheckout: vi.fn(),
}))
vi.mock('../../utils/stripe-reconciliation', () => ({
  reconcileStripeSubscription: reconcile,
  bindAndReconcileCheckoutSubscription: bindCheckout,
}))

const sandboxConfig = {
  stripeBillingEnabled: false,
  stripeReconciliationEnabled: true,
  stripeSecretKey: 'sk_test_fixture',
  stripeWebhookSecret: 'whsec_fixture',
}
const billingConfig = {
  stripeBillingEnabled: true,
  stripeReconciliationEnabled: false,
  stripeSecretKey: 'sk_test_fixture',
  stripeWebhookSecret: 'whsec_fixture',
}
const path = '/api/webhooks/stripe'
const app = new H3().post(path, handler)

const openDatabases: ReturnType<typeof migratedSqlite>[] = []

function setupDb() {
  const sqlite = migratedSqlite()
  openDatabases.push(sqlite)
  seedUser(sqlite, 1)
  const db = d1Database(sqlite)
  vi.stubGlobal('useDrizzle', () => db)
  return { sqlite, db }
}

function deliver(options: {
  id?: string
  live?: boolean
  connected?: boolean
  tampered?: boolean
  type?: string
  dataObject?: Record<string, unknown>
} = {}) {
  const body = JSON.stringify({
    id: options.id ?? 'evt_fixture',
    type: options.type ?? 'customer.subscription.updated',
    livemode: options.live ?? false,
    ...(options.connected ? { account: 'acct_other' } : {}),
    data: {
      object: options.dataObject ?? {
        object: 'subscription',
        id: 'sub_fixture',
        customer: 'cus_fixture',
        status: 'paused',
      },
    },
  })
  const stripe = createStripeClient(sandboxConfig.stripeSecretKey)
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret: sandboxConfig.stripeWebhookSecret })
  return app.fetch(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'stripe-signature': signature },
    body: options.tampered ? body.replace('paused', 'active') : body,
  }))
}

beforeEach(() => {
  reconcile.mockReset()
  bindCheckout.mockReset()
  setupDb()
  vi.stubGlobal('useRuntimeConfig', () => sandboxConfig)
})
afterEach(() => {
  vi.unstubAllGlobals()
  for (const sqlite of openDatabases.splice(0))
    sqlite.close()
})

describe('stripe webhook handler and inbox', () => {
  it('stays off until sandbox reconciliation or live billing is enabled', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ ...sandboxConfig, stripeReconciliationEnabled: false }))
    expect((await deliver()).status).toBe(404)
    vi.stubGlobal('useRuntimeConfig', () => ({ ...sandboxConfig, stripeSecretKey: 'sk_live_fixture' }))
    expect((await deliver()).status).toBe(404)
    expect(reconcile).not.toHaveBeenCalled()
  })

  it.each([{ tampered: true }, { live: true }, { connected: true }])('rejects a delivery outside this environment', async (input) => {
    expect((await deliver(input)).status).toBe(400)
    expect(reconcile).not.toHaveBeenCalled()
  })

  it('ignores unrelated events, reconciles signed subscription deliveries, and dedupes replays via inbox', async () => {
    expect((await deliver({ id: 'evt_ignored', type: 'invoice.created' })).status).toBe(200)
    expect(reconcile).not.toHaveBeenCalled()

    reconcile.mockResolvedValue({ _tag: 'Reconciled' })
    const first = await deliver({ id: 'evt_sub_1' })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ received: true })
    expect(reconcile.mock.calls[0]?.[1]).toEqual({ eventId: 'evt_sub_1', subscriptionId: 'sub_fixture', customerId: 'cus_fixture' })

    const replay = await deliver({ id: 'evt_sub_1' })
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ received: true, deduped: true })
    expect(reconcile).toHaveBeenCalledTimes(1)
  })

  it('returns 503 and marks inbox failed on retryable reconciliation, then succeeds on retry', async () => {
    reconcile.mockResolvedValueOnce({ _tag: 'Retry' }).mockResolvedValueOnce({ _tag: 'Reconciled' })

    expect((await deliver({ id: 'evt_retry_sub' })).status).toBe(503)
    expect((await deliver({ id: 'evt_retry_sub' })).status).toBe(200)
    expect(reconcile).toHaveBeenCalledTimes(2)
  })

  it('returns 503 when an identical event already holds an active inbox lease', async () => {
    const { sqlite } = setupDb()
    const nowSeconds = Math.floor(Date.now() / 1000)
    sqlite.prepare(`
      INSERT INTO stripe_webhook_events (event_id, event_type, status, attempts, processing_started_at, lease_id, processed_at)
      VALUES (?, ?, 'processing', 1, ?, 'other-worker', ?)
    `).run('evt_busy_http', 'customer.subscription.updated', nowSeconds, nowSeconds)

    const res = await deliver({ id: 'evt_busy_http' })
    expect(res.status).toBe(503)
    expect(reconcile).not.toHaveBeenCalled()
  })

  it('does not record ignored or sandbox checkout events in the inbox so replay works after billing enables', async () => {
    const { sqlite } = setupDb()
    const payload = {
      id: 'evt_sandbox_checkout',
      type: 'checkout.session.completed',
      dataObject: {
        object: 'checkout.session',
        mode: 'subscription',
        customer: 'cus_replay_1',
        subscription: 'sub_replay_1',
        metadata: { userId: '1', teamId: '1' },
      },
    }

    expect((await deliver(payload)).status).toBe(200)
    expect(bindCheckout).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT event_id FROM stripe_webhook_events WHERE event_id = ?').get('evt_sandbox_checkout')).toBeUndefined()

    vi.stubGlobal('useRuntimeConfig', () => billingConfig)
    bindCheckout.mockResolvedValue({ _tag: 'Reconciled' })
    expect((await deliver(payload)).status).toBe(200)
    expect(bindCheckout).toHaveBeenCalledTimes(1)
  })

  it('binds checkout.session.completed subscriptions only when stripeBillingEnabled is true', async () => {
    vi.stubGlobal('useRuntimeConfig', () => billingConfig)
    bindCheckout.mockResolvedValue({ _tag: 'Reconciled' })

    const res = await deliver({
      id: 'evt_checkout_1',
      type: 'checkout.session.completed',
      dataObject: {
        object: 'checkout.session',
        mode: 'subscription',
        customer: 'cus_checkout_1',
        subscription: 'sub_checkout_1',
        metadata: { userId: '1', teamId: '1' },
      },
    })
    expect(res.status).toBe(200)
    expect(bindCheckout).toHaveBeenCalledTimes(1)
    expect(bindCheckout.mock.calls[0]?.[1]).toEqual({
      eventId: 'evt_checkout_1',
      customerId: 'cus_checkout_1',
      subscriptionId: 'sub_checkout_1',
      userId: 1,
      teamId: 1,
    })
  })
})

it.each([
  { method: 'charge_automatically', pause: { behavior: 'void' }, collectionPaused: true },
  { method: 'send_invoice', pause: null, collectionPaused: false },
] as const)('reads Stripe $method without changing the subscription status', async ({ method, pause, collectionPaused }) => {
  const stripe = new Stripe(sandboxConfig.stripeSecretKey, {
    httpClient: Stripe.createFetchHttpClient(async () => Response.json({
      id: 'sub_fixture',
      customer: 'cus_fixture',
      status: 'active',
      collection_method: method,
      pause_collection: pause,
      cancel_at_period_end: false,
      livemode: false,
      items: {
        data: [{
          quantity: 6,
          current_period_end: 1_800_000_000,
          price: { recurring: { interval: 'month' } },
        }],
      },
    })),
  })

  await expect(retrieveStripeSubscription(stripe, 'sub_fixture')).resolves.toEqual({
    customerId: 'cus_fixture',
    subscriptionId: 'sub_fixture',
    status: 'active',
    collectionMethod: method,
    collectionPaused,
    live: false,
    billingCycle: 'monthly',
    siteQuantity: 6,
    currentPeriodEnd: 1_800_000_000,
    cancelAtPeriodEnd: false,
  })
})
