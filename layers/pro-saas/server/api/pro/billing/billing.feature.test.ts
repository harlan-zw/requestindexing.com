import type Stripe from 'stripe'
import type { Caller } from '../../../shared/caller'
import { createError, defineEventHandler, getRequestHeader, getRouterParam, H3, readBody, setResponseHeader } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { d1Database, migratedSqlite, seedMembership, seedSite, seedUser } from '~~/tests/utils/pro-database'

const state = vi.hoisted(() => ({
  caller: null as Caller | null,
  config: {
    stripeBillingEnabled: true,
    stripeReconciliationEnabled: false,
    stripeSecretKey: 'sk_test_fixture',
    stripeWebhookSecret: 'whsec_fixture',
    stripePriceIdMonthly: 'price_monthly_fixture',
    stripePriceIdAnnual: 'price_annual_fixture',
    public: {
      baseUrl: 'https://requestindexing.com',
      features: { bing: true, billing: true },
    },
  },
  stripeCustomersCreate: vi.fn(),
  stripeCheckoutCreate: vi.fn(),
  stripePortalCreate: vi.fn(),
  entitlementsRead: vi.fn(),
}))

vi.mock('../../../utils/get-caller', () => ({
  requireCaller: async () => {
    if (!state.caller)
      throw Object.assign(new Error('Unauthorized'), { statusCode: 401 })
    return state.caller
  },
  getCaller: async () => state.caller,
}))

vi.mock('../../../utils/stripe-webhook', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/stripe-webhook')>()
  return {
    ...actual,
    createStripeClient: () => ({
      customers: { create: state.stripeCustomersCreate },
      checkout: { sessions: { create: state.stripeCheckoutCreate } },
      billingPortal: { sessions: { create: state.stripePortalCreate } },
    }) as unknown as Stripe,
  }
})

vi.mock('#layers/pro-gsc/server/utils/user-entitlements', () => ({
  readOptionalUserEntitlements: (...args: unknown[]) => state.entitlementsRead(...args),
}))

vi.mock('#layers/pro-gsc/server/utils/gscdump-client', () => ({
  useGscdumpClient: vi.fn(),
}))

Object.assign(globalThis, {
  defineEventHandler,
  createError,
  setResponseHeader,
  readBody,
  getRouterParam,
  getRequestHeader,
})

const [
  { default: checkoutHandler },
  { default: portalHandler },
  { default: statusHandler },
] = await Promise.all([
  import('./checkout.post'),
  import('./portal.post'),
  import('./status.get'),
])

const app = new H3()
  .get('/api/pro/billing/status', statusHandler)
  .post('/api/pro/billing/checkout', checkoutHandler)
  .post('/api/pro/billing/portal', portalHandler)

const openDatabases: ReturnType<typeof migratedSqlite>[] = []

function callerFor(userId: number, membership: Caller['memberships'][number]): Caller {
  return {
    user: {
      id: userId,
      publicId: `u_${userId}`,
      email: `user-${userId}@example.test`,
      name: `User ${userId}`,
      avatarUrl: null,
      gscdumpUserId: null,
      gscConnected: false,
      onboardingCompletedAt: null,
    },
    currentTeamId: membership.teamId,
    memberships: [membership],
    isAdmin: false,
  }
}

function setupDb() {
  const sqlite = migratedSqlite()
  openDatabases.push(sqlite)
  seedUser(sqlite, 1, 'owner@example.test')
  seedUser(sqlite, 2, 'admin@example.test')
  seedUser(sqlite, 3, 'viewer@example.test')
  seedMembership(sqlite, 1, 2, 'admin')
  seedMembership(sqlite, 1, 3, 'viewer')
  seedSite(sqlite, { id: 'site-1', teamId: 1, ownerId: 1, domain: 'one.example.com' })
  seedSite(sqlite, { id: 'site-2', teamId: 1, ownerId: 1, domain: 'two.example.com' })
  const db = d1Database(sqlite)
  vi.stubGlobal('useDrizzle', () => db)
  return { sqlite, db }
}

beforeEach(() => {
  state.caller = callerFor(1, {
    teamId: 1,
    teamName: 'team-1',
    role: 'owner',
    isOwner: true,
    isPersonal: true,
    firstVisitDismissedAt: null,
  })
  state.config = {
    stripeBillingEnabled: true,
    stripeReconciliationEnabled: false,
    stripeSecretKey: 'sk_test_fixture',
    stripeWebhookSecret: 'whsec_fixture',
    stripePriceIdMonthly: 'price_monthly_fixture',
    stripePriceIdAnnual: 'price_annual_fixture',
    public: {
      baseUrl: 'https://requestindexing.com',
      features: { bing: true, billing: true },
    },
  }
  state.stripeCustomersCreate.mockReset()
  state.stripeCheckoutCreate.mockReset()
  state.stripePortalCreate.mockReset()
  state.entitlementsRead.mockReset().mockResolvedValue({ _tag: 'Skipped' })

  vi.stubGlobal('useRuntimeConfig', () => state.config)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  vi.stubGlobal('readBody', readBody)
  vi.stubGlobal('getRouterParam', getRouterParam)
  vi.stubGlobal('getRequestHeader', getRequestHeader)
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const sqlite of openDatabases.splice(0))
    sqlite.close()
})

describe('billing API authorization and flag gating', () => {
  it.each([
    { method: 'GET', path: '/api/pro/billing/status' },
    { method: 'POST', path: '/api/pro/billing/checkout', body: { cycle: 'monthly' } },
    { method: 'POST', path: '/api/pro/billing/portal' },
  ])('rejects unauthenticated requests to $method $path with 401', async ({ method, path, body }) => {
    setupDb()
    state.caller = null
    const res = await app.fetch(new Request(`http://localhost${path}`, {
      method,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }))
    expect(res.status).toBe(401)
  })

  it.each(['admin', 'viewer'] as const)('rejects non-owner Team %s across billing endpoints with 403', async (role) => {
    setupDb()
    const userId = role === 'admin' ? 2 : 3
    state.caller = callerFor(userId, {
      teamId: 1,
      teamName: 'team-1',
      role,
      isOwner: false,
      isPersonal: true,
      firstVisitDismissedAt: null,
    })

    for (const req of [
      new Request('http://localhost/api/pro/billing/status', { method: 'GET' }),
      new Request('http://localhost/api/pro/billing/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cycle: 'monthly' }),
      }),
      new Request('http://localhost/api/pro/billing/portal', { method: 'POST' }),
    ]) {
      const res = await app.fetch(req)
      expect(res.status).toBe(403)
    }
  })

  it('returns 404 on status, checkout, and portal while stripeBillingEnabled is false', async () => {
    setupDb()
    state.config.stripeBillingEnabled = false

    for (const req of [
      new Request('http://localhost/api/pro/billing/status', { method: 'GET' }),
      new Request('http://localhost/api/pro/billing/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cycle: 'monthly' }),
      }),
      new Request('http://localhost/api/pro/billing/portal', { method: 'POST' }),
    ]) {
      const res = await app.fetch(req)
      expect(res.status).toBe(404)
    }
    expect(state.stripeCheckoutCreate).not.toHaveBeenCalled()
    expect(state.stripePortalCreate).not.toHaveBeenCalled()
  })
})

describe('billing status, checkout, and portal endpoints', () => {
  it('returns Team site count, subscription state, and Free allowance for the Team owner', async () => {
    setupDb()
    const res = await app.fetch(new Request('http://localhost/api/pro/billing/status'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      enabled: true,
      teamId: 1,
      siteCount: 2,
      hasCustomer: false,
      subscription: null,
      action: { mode: 'checkout', intent: 'subscribe' },
      allowance: { _tag: 'Hidden' },
    })
  })

  it('creates a Stripe customer and site-scaled Checkout session for the Team active site count', async () => {
    const { sqlite } = setupDb()
    state.stripeCustomersCreate.mockResolvedValue({ id: 'cus_created_1' })
    state.stripeCheckoutCreate.mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' })

    const res = await app.fetch(new Request('http://localhost/api/pro/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cycle: 'annual',
        returnTo: 'https://evil.example/phish',
        cancelTo: '/pro/dashboard/usage',
      }),
    }))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_test_1',
      mode: 'checkout',
      cycle: 'annual',
      siteCount: 2,
    })

    expect(state.stripeCustomersCreate).toHaveBeenCalledTimes(1)
    const saved = sqlite.prepare('SELECT stripe_customer_id FROM users WHERE user_id = 1').get() as { stripe_customer_id: string | null }
    expect(saved.stripe_customer_id).toBe('cus_created_1')

    const checkoutArgs = state.stripeCheckoutCreate.mock.calls[0]?.[0]
    expect(checkoutArgs).toMatchObject({
      mode: 'subscription',
      customer: 'cus_created_1',
      line_items: [{ price: 'price_annual_fixture', quantity: 2 }],
      success_url: 'https://requestindexing.com/pro/dashboard/settings/billing?checkout=success',
      cancel_url: 'https://requestindexing.com/pro/dashboard/usage',
      metadata: { userId: '1', teamId: '1', billingCycle: 'annual' },
    })
  })

  it('refuses Checkout with 409 when an active subscription already exists', async () => {
    const { sqlite } = setupDb()
    sqlite.prepare('UPDATE users SET stripe_customer_id = ? WHERE user_id = 1').run('cus_existing_1')
    sqlite.prepare(`
      INSERT INTO stripe_billing_accounts (id, user_id, team_id, customer_id, subscription_id, stripe_status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('acct-1', 1, 1, 'cus_existing_1', 'sub_active_1', 'active')

    const res = await app.fetch(new Request('http://localhost/api/pro/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cycle: 'monthly' }),
    }))
    expect(res.status).toBe(409)
    expect(state.stripeCheckoutCreate).not.toHaveBeenCalled()
  })

  it('opens a Stripe Billing Portal session for an owner with a Stripe customer', async () => {
    const { sqlite } = setupDb()
    sqlite.prepare('UPDATE users SET stripe_customer_id = ? WHERE user_id = 1').run('cus_portal_1')
    state.stripePortalCreate.mockResolvedValue({ url: 'https://billing.stripe.com/p/session/test' })

    const res = await app.fetch(new Request('http://localhost/api/pro/billing/portal', { method: 'POST' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ url: 'https://billing.stripe.com/p/session/test' })
    expect(state.stripePortalCreate.mock.calls[0]?.[0]).toEqual({
      customer: 'cus_portal_1',
      return_url: 'https://requestindexing.com/pro/dashboard/settings/billing',
    })
  })

  it('returns 400 from portal when the Team owner has no Stripe customer yet', async () => {
    setupDb()
    const res = await app.fetch(new Request('http://localhost/api/pro/billing/portal', { method: 'POST' }))
    expect(res.status).toBe(400)
    expect(state.stripePortalCreate).not.toHaveBeenCalled()
  })

  it('rejects path-traversal and control-char Checkout redirect paths and counts Sites across all owned Teams', async () => {
    const { sqlite } = setupDb()
    // Second owned Team with an extra active Site.
    sqlite.prepare('INSERT INTO teams (team_id, public_id, name, personal_team, owner_id) VALUES (?, ?, ?, 0, ?)').run(9, 't_9', 'Agency', 1)
    seedSite(sqlite, { id: 'site-3', teamId: 9, ownerId: 1, domain: 'three.example.com' })

    state.stripeCustomersCreate.mockResolvedValue({ id: 'cus_multi_1' })
    state.stripeCheckoutCreate
      .mockResolvedValueOnce({ id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' })
      .mockResolvedValueOnce({ id: 'cs_2', url: 'https://checkout.stripe.com/c/pay/cs_2' })

    const first = await app.fetch(new Request('http://localhost/api/pro/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cycle: 'monthly',
        returnTo: '/pro/dashboard/..',
        cancelTo: '/pro/dashboard/usage\r\nEvil: 1',
      }),
    }))
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_1',
      mode: 'checkout',
      cycle: 'monthly',
      siteCount: 3,
    })

    const firstCall = state.stripeCheckoutCreate.mock.calls[0]
    expect(firstCall?.[0]).toMatchObject({
      line_items: [{ price: 'price_monthly_fixture', quantity: 3 }],
      success_url: 'https://requestindexing.com/pro/dashboard/settings/billing?checkout=success',
      cancel_url: 'https://requestindexing.com/pro/dashboard/settings/billing?checkout=canceled',
    })

    // A second checkout request without an Idempotency-Key gets a fresh Stripe key.
    const second = await app.fetch(new Request('http://localhost/api/pro/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cycle: 'monthly' }),
    }))
    expect(second.status).toBe(200)
    const secondCall = state.stripeCheckoutCreate.mock.calls[1]
    expect(firstCall?.[1]?.idempotencyKey).not.toBe(secondCall?.[1]?.idempotencyKey)
  })
})
