import type { D1Database } from '@cloudflare/workers-types'
import type { StripeSubscriptionDelivery } from './stripe-reconciliation'
import { createRequire } from 'node:module'
import { drizzle } from 'drizzle-orm/d1'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as schema from '~~/layers/core/server/db/schema'
import { d1Database, migratedSqlite, seedUser } from '~~/tests/utils/pro-database'
import { bindAndReconcileCheckoutSubscription, reconcileStripeSubscription } from './stripe-reconciliation'

const delivery: StripeSubscriptionDelivery = {
  eventId: 'evt_first',
  customerId: 'cus_test',
  subscriptionId: 'sub_test',
}

const snapshot = {
  customerId: 'cus_test',
  subscriptionId: 'sub_test',
  status: 'active',
  collectionMethod: 'charge_automatically',
  collectionPaused: false,
  live: false,
} as const
const openDatabases: ReturnType<typeof migratedSqlite>[] = []

function fixture(failBatch?: (statements: string[]) => boolean) {
  const sqlite = migratedSqlite()
  openDatabases.push(sqlite)
  seedUser(sqlite, 1)
  sqlite.prepare('INSERT INTO stripe_billing_accounts (id, user_id, customer_id, subscription_id) VALUES (?, ?, ?, ?)')
    .run('binding-1', 1, delivery.customerId, delivery.subscriptionId)
  return {
    db: d1Database(sqlite, { failBatch }),
    readStatus: () => sqlite.prepare('SELECT stripe_status FROM stripe_billing_accounts').get()?.stripe_status,
    readSubscription: () => sqlite.prepare(`
      SELECT stripe_status, stripe_collection_method, stripe_collection_paused FROM stripe_billing_accounts
    `).get(),
  }
}

afterEach(() => {
  for (const database of openDatabases.splice(0))
    database.close()
})

describe('sandbox Stripe reconciliation', () => {
  it('reads the current subscription and skips a durable duplicate', async () => {
    const { db, readStatus } = fixture()
    const retrieve = vi.fn(async () => snapshot)

    await expect(reconcileStripeSubscription(db, delivery, retrieve)).resolves.toEqual({ _tag: 'Reconciled' })
    expect(readStatus()).toBe('active')
    await expect(reconcileStripeSubscription(db, delivery, retrieve)).resolves.toEqual({ _tag: 'Duplicate' })
    expect(retrieve).toHaveBeenCalledTimes(1)
  })

  it.each([
    { status: 'active', collectionMethod: 'charge_automatically', collectionPaused: true },
    { status: 'active', collectionMethod: 'send_invoice', collectionPaused: false },
    { status: 'paused', collectionMethod: 'charge_automatically', collectionPaused: false },
  ] as const)('records $status independently of $collectionMethod and pause $collectionPaused', async (current) => {
    const { db, readSubscription } = fixture()
    const { status, collectionMethod, collectionPaused } = current

    await expect(reconcileStripeSubscription(db, delivery, async () => ({ ...snapshot, ...current }))).resolves.toEqual({ _tag: 'Reconciled' })
    expect(readSubscription()).toEqual({
      stripe_status: status,
      stripe_collection_method: collectionMethod,
      stripe_collection_paused: Number(collectionPaused),
    })
  })

  it('ignores a Stripe subscription that lacks an explicit binding', async () => {
    const { db, readStatus } = fixture()
    const retrieve = vi.fn(async () => snapshot)

    await expect(reconcileStripeSubscription(db, { ...delivery, subscriptionId: 'sub_other' }, retrieve)).resolves.toEqual({ _tag: 'Unbound' })
    expect(retrieve).not.toHaveBeenCalled()
    expect(readStatus()).toBeNull()
  })

  it.each([
    { ...snapshot, customerId: 'cus_other' },
    { ...snapshot, subscriptionId: 'sub_other' },
    { ...snapshot, live: true },
  ])('leaves the local account untouched on an authoritative mismatch', async (wrongSnapshot) => {
    const { db, readStatus } = fixture()
    await expect(reconcileStripeSubscription(db, delivery, async () => wrongSnapshot)).resolves.toEqual({ _tag: 'Mismatch' })
    expect(readStatus()).toBeNull()
  })

  it('retries when a concurrent update wins and re-reads Stripe', async () => {
    const { db, readStatus } = fixture()
    const newer = { ...delivery, eventId: 'evt_second' }
    const staleRead = async () => {
      await reconcileStripeSubscription(db, newer, async () => ({ ...snapshot, status: 'canceled' }))
      return snapshot
    }

    await expect(reconcileStripeSubscription(db, delivery, staleRead)).resolves.toEqual({ _tag: 'Retry' })
    expect(readStatus()).toBe('canceled')
    await expect(reconcileStripeSubscription(db, delivery, async () => ({ ...snapshot, status: 'canceled' }))).resolves.toEqual({ _tag: 'Reconciled' })
    expect(readStatus()).toBe('canceled')
  })

  it('leaves a failed write eligible for Stripe to retry', async () => {
    let fail = true
    const { db, readStatus } = fixture(() => fail)

    await expect(reconcileStripeSubscription(db, delivery, async () => snapshot)).rejects.toThrow()
    expect(readStatus()).toBeNull()
    fail = false
    await expect(reconcileStripeSubscription(db, delivery, async () => snapshot)).resolves.toEqual({ _tag: 'Reconciled' })
  })

  it('binds a completed Checkout subscription and rejects a mismatched customer', async () => {
    const sqlite = migratedSqlite()
    openDatabases.push(sqlite)
    seedUser(sqlite, 2, 'buyer@example.test')
    const db = d1Database(sqlite)

    const checkoutResult = await bindAndReconcileCheckoutSubscription(
      db,
      { eventId: 'evt_checkout_bind', customerId: 'cus_buyer', subscriptionId: 'sub_buyer', userId: 2, teamId: 2 },
      async () => ({
        customerId: 'cus_buyer',
        subscriptionId: 'sub_buyer',
        status: 'active',
        collectionMethod: 'charge_automatically',
        collectionPaused: false,
        live: false,
        billingCycle: 'annual',
        siteQuantity: 4,
        currentPeriodEnd: 1_800_000_000,
        cancelAtPeriodEnd: false,
      }),
    )
    expect(checkoutResult).toEqual({ _tag: 'Reconciled' })
    expect(sqlite.prepare('SELECT stripe_customer_id FROM users WHERE user_id = 2').get()).toEqual({ stripe_customer_id: 'cus_buyer' })
    expect(sqlite.prepare('SELECT team_id, billing_cycle, site_quantity, current_period_end FROM stripe_billing_accounts WHERE user_id = 2').get()).toEqual({
      team_id: 2,
      billing_cycle: 'annual',
      site_quantity: 4,
      current_period_end: 1_800_000_000,
    })

    const hijack = await bindAndReconcileCheckoutSubscription(
      db,
      { eventId: 'evt_checkout_hijack', customerId: 'cus_other', subscriptionId: 'sub_other', userId: 2, teamId: 2 },
      async () => ({ ...snapshot, customerId: 'cus_other', subscriptionId: 'sub_other' }),
    )
    expect(hijack).toEqual({ _tag: 'Mismatch' })
  })

  it('rejects cross-user customer hijack without mutating users.stripe_customer_id', async () => {
    const { sqlite, db } = (() => {
      const s = migratedSqlite()
      openDatabases.push(s)
      seedUser(s, 1, 'victim@example.test')
      seedUser(s, 2, 'attacker@example.test')
      // Simulate a pre-0035 billing account where users.stripe_customer_id is still NULL.
      s.prepare('INSERT INTO stripe_billing_accounts (id, user_id, customer_id, subscription_id) VALUES (?, ?, ?, ?)')
        .run('victim-acct', 1, 'cus_victim', 'sub_victim')
      return { sqlite: s, db: d1Database(s) }
    })()

    const retrieve = vi.fn(async () => ({
      ...snapshot,
      customerId: 'cus_victim',
      subscriptionId: 'sub_attacker',
    }))

    const result = await bindAndReconcileCheckoutSubscription(
      db,
      { eventId: 'evt_cross_user', customerId: 'cus_victim', subscriptionId: 'sub_attacker', userId: 2, teamId: 2 },
      retrieve,
    )
    expect(result).toEqual({ _tag: 'Mismatch' })
    expect(retrieve).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT stripe_customer_id FROM users WHERE user_id = 2').get()).toEqual({ stripe_customer_id: null })
  })
})

it('rolls back the Stripe mirror when its receipt cannot commit on D1', async () => {
  const require = createRequire(import.meta.url)
  const { Miniflare, convertV4MiniflareOptions } = require(require.resolve('miniflare', { paths: [require.resolve('wrangler/package.json')] }))
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: { DB: 'stripe-reconciliation-test' },
  }))
  const sqlite = migratedSqlite()
  try {
    const definitions = sqlite.prepare(`
      SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND type IN ('table', 'index')
      AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index'
    `).all() as Array<{ sql: string }>
    const binding = await runtime.getD1Database('DB') as D1Database
    await binding.batch(definitions.map(definition => binding.prepare(definition.sql)))
    const db = drizzle(binding, { schema })
    await db.insert(schema.teams).values({ teamId: 1, publicId: 't_1', name: 'Owner' })
    await db.insert(schema.users).values({ userId: 1, name: 'Owner', email: 'owner@example.test', avatar: '', lastLogin: 1, sub: 'owner', currentTeamId: 1 })
    await db.insert(schema.stripeBillingAccounts).values({ userId: 1, customerId: delivery.customerId, subscriptionId: delivery.subscriptionId })
    await binding.prepare(`CREATE TRIGGER reject_stripe_receipt BEFORE INSERT ON stripe_webhook_receipts
      BEGIN SELECT RAISE(ABORT, 'injected receipt failure'); END`).run()

    await expect(reconcileStripeSubscription(db, delivery, async () => snapshot)).rejects.toThrow()
    expect(await binding.prepare('SELECT stripe_status FROM stripe_billing_accounts').first('stripe_status')).toBeNull()
    await binding.prepare('DROP TRIGGER reject_stripe_receipt').run()
    await expect(reconcileStripeSubscription(db, delivery, async () => snapshot)).resolves.toEqual({ _tag: 'Reconciled' })
  }
  finally {
    sqlite.close()
    await runtime.dispose()
  }
}, 30_000)
