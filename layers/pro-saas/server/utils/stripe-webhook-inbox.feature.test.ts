import { afterEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite } from '~~/tests/utils/pro-database'
import { createStripeWebhookInboxStore, runStripeWebhookInbox } from './stripe-webhook-inbox'

const openDatabases: ReturnType<typeof migratedSqlite>[] = []

function createFixture() {
  const sqlite = migratedSqlite()
  openDatabases.push(sqlite)
  const db = d1Database(sqlite)
  return {
    db,
    store: createStripeWebhookInboxStore(db),
    readRow: (eventId: string) => sqlite.prepare(`
      SELECT event_id, event_type, status, attempts, processing_started_at, lease_id, last_error, processed_at
      FROM stripe_webhook_events
      WHERE event_id = ?
    `).get(eventId) as {
      event_id: string
      event_type: string
      status: string
      attempts: number
      processing_started_at: number | null
      lease_id: string | null
      last_error: string | null
      processed_at: number
    } | undefined,
  }
}

afterEach(() => {
  for (const sqlite of openDatabases.splice(0))
    sqlite.close()
})

describe('stripe webhook inbox', () => {
  it('processes an event once and dedupes completed replays', async () => {
    const { store, readRow } = createFixture()
    const now = new Date('2026-12-01T00:00:00Z')
    const process = vi.fn(async () => ({ received: true }))

    const first = await runStripeWebhookInbox(
      store,
      { eventId: 'evt_dedupe_1', eventType: 'customer.subscription.updated' },
      process,
      { now: () => now, createLeaseId: () => 'lease-1' },
    )
    expect(first).toEqual({ outcome: 'processed', value: { received: true } })
    expect(process).toHaveBeenCalledTimes(1)

    const second = await runStripeWebhookInbox(
      store,
      { eventId: 'evt_dedupe_1', eventType: 'customer.subscription.updated' },
      process,
      { now: () => now, createLeaseId: () => 'lease-2' },
    )
    expect(second).toEqual({ outcome: 'deduped' })
    expect(process).toHaveBeenCalledTimes(1)

    const row = readRow('evt_dedupe_1')
    expect(row?.status).toBe('completed')
    expect(row?.attempts).toBe(1)
    expect(row?.lease_id).toBeNull()
    expect(row?.processing_started_at).toBeNull()
    expect(row?.last_error).toBeNull()
  })

  it('returns busy while another live lease is processing the same event', async () => {
    const { store } = createFixture()
    const baseTime = new Date('2026-12-01T00:00:00Z')
    const secondProcess = vi.fn(async () => 'should-not-run')
    let secondOutcome: Awaited<ReturnType<typeof runStripeWebhookInbox<string>>> | null = null

    const firstOutcome = await runStripeWebhookInbox(
      store,
      { eventId: 'evt_busy_1', eventType: 'customer.subscription.updated' },
      async () => {
        secondOutcome = await runStripeWebhookInbox(
          store,
          { eventId: 'evt_busy_1', eventType: 'customer.subscription.updated' },
          secondProcess,
          {
            now: () => new Date(baseTime.getTime() + 60_000),
            leaseMs: 10 * 60_000,
            createLeaseId: () => 'lease-2',
          },
        )
        return 'first-won'
      },
      { now: () => baseTime, createLeaseId: () => 'lease-1' },
    )

    expect(secondOutcome).toEqual({ outcome: 'busy' })
    expect(secondProcess).not.toHaveBeenCalled()
    expect(firstOutcome).toEqual({ outcome: 'processed', value: 'first-won' })
  })

  it('takes over a stale lease and rejects completion from the superseded worker', async () => {
    const { store, readRow } = createFixture()
    const startTime = new Date('2026-12-01T00:00:00Z')
    const staleTime = new Date(startTime.getTime() + 11 * 60_000)

    await expect(runStripeWebhookInbox(
      store,
      { eventId: 'evt_stale_1', eventType: 'checkout.session.completed' },
      async () => {
        const takeover = await runStripeWebhookInbox(
          store,
          { eventId: 'evt_stale_1', eventType: 'checkout.session.completed' },
          async () => 'recovered',
          { now: () => staleTime, leaseMs: 10 * 60_000, createLeaseId: () => 'lease-new' },
        )
        expect(takeover).toEqual({ outcome: 'processed', value: 'recovered' })
        return 'stale-worker'
      },
      { now: () => startTime, leaseMs: 10 * 60_000, createLeaseId: () => 'lease-old' },
    )).rejects.toThrow('Stripe webhook processing lease lost for evt_stale_1')

    const row = readRow('evt_stale_1')
    expect(row?.status).toBe('completed')
    expect(row?.attempts).toBe(2)
    expect(row?.lease_id).toBeNull()
  })

  it('records failure state and allows immediate retry to succeed', async () => {
    const { store, readRow } = createFixture()
    const now = new Date('2026-12-01T00:00:00Z')
    const longMessage = 'x'.repeat(2500)

    await expect(runStripeWebhookInbox(
      store,
      { eventId: 'evt_retry_1', eventType: 'invoice.payment_failed' },
      async () => {
        throw new Error(longMessage)
      },
      { now: () => now, createLeaseId: () => 'lease-1' },
    )).rejects.toThrow(longMessage)

    const failedRow = readRow('evt_retry_1')
    expect(failedRow?.status).toBe('failed')
    expect(failedRow?.attempts).toBe(1)
    expect(failedRow?.lease_id).toBeNull()
    expect(failedRow?.last_error?.length).toBe(2000)

    const retry = await runStripeWebhookInbox(
      store,
      { eventId: 'evt_retry_1', eventType: 'invoice.payment_failed' },
      async () => 'retried-ok',
      { now: () => new Date(now.getTime() + 1000), createLeaseId: () => 'lease-2' },
    )
    expect(retry).toEqual({ outcome: 'processed', value: 'retried-ok' })

    const completedRow = readRow('evt_retry_1')
    expect(completedRow?.status).toBe('completed')
    expect(completedRow?.attempts).toBe(2)
    expect(completedRow?.last_error).toBeNull()
  })

  it('rejects a replayed event id carrying a different event type', async () => {
    const { store } = createFixture()
    const now = new Date('2026-12-01T00:00:00Z')

    await runStripeWebhookInbox(
      store,
      { eventId: 'evt_mismatch_1', eventType: 'customer.subscription.created' },
      async () => 'ok',
      { now: () => now, createLeaseId: () => 'lease-1' },
    )

    await expect(runStripeWebhookInbox(
      store,
      { eventId: 'evt_mismatch_1', eventType: 'customer.subscription.deleted' },
      async () => 'nope',
      { now: () => now, createLeaseId: () => 'lease-2' },
    )).rejects.toThrow('Stripe webhook event type mismatch for evt_mismatch_1')
  })
})
