import type { FreeAllowanceView } from '#layers/pro-gsc/shared/free-allowance'
import type { BillingStatusResponse } from '#layers/pro-saas/shared/billing-contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, Suspense } from 'vue'

const fixture = vi.hoisted(() => ({
  billingFlag: false,
  canManageBilling: true,
  routeQuery: {} as Record<string, string>,
  appFetch: vi.fn(),
  toasts: [] as Array<{ title?: string, description?: string }>,
  assignedUrls: [] as string[],
}))

vi.mock('~~/layers/core/app/utils/app-fetch', () => ({
  getAppFetch: () => fixture.appFetch,
}))

Object.assign(globalThis, {
  computed,
  ref,
  definePageMeta: () => {},
  useRoute: () => ({ query: fixture.routeQuery }),
  useRuntimeConfig: () => ({
    public: {
      features: { bing: true, billing: fixture.billingFlag },
    },
  }),
  useToast: () => ({
    add: (toast: { title?: string, description?: string }) => fixture.toasts.push(toast),
  }),
  useCurrentWorkspace: () => ({
    currentTeamId: ref(1),
  }),
  useTeamPolicy: () => ({
    can: (ability: string) => ability === 'manage-billing' ? fixture.canManageBilling : true,
  }),
  useAsyncData: async (_key: string | (() => string), handler: () => Promise<unknown>) => {
    const data = ref<unknown>(null)
    const error = ref<unknown>(null)
    const status = ref<'pending' | 'success' | 'error'>('pending')
    const refresh = async () => {
      try {
        data.value = await handler()
        error.value = null
        status.value = 'success'
      }
      catch (err) {
        error.value = err
        status.value = 'error'
      }
    }
    await refresh()
    return { data, error, status, refresh }
  },
})

const { default: BillingPage } = await import('./billing.vue')

const apps: ReturnType<typeof createApp>[] = []

const nearCapAllowance: FreeAllowanceView = {
  _tag: 'Metered',
  entitlements: {
    mode: 'metered',
    phase: 'beta',
    heldSites: [],
    sizeLimitRowsPerDay: 50_000,
    meters: {
      sites: { used: 3, allowance: 3 },
      preservedRows: { used: 1_200, allowance: 10_000 },
      urlInspections: { used: 420, allowance: 500, resetsAt: '2027-01-01' },
    },
  },
}

async function mountPage() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(Suspense, null, { default: () => h(BillingPage) }) })

  for (const name of ['ProSectionHeader', 'ProCard', 'UiHelpLabel', 'UIcon']) {
    app.component(name, defineComponent({
      props: ['title', 'description', 'text'],
      setup: (props, { slots }) => () => h('div', [props.title, props.description, props.text, slots.default?.()]),
    }))
  }
  app.component('UiAlert', defineComponent({
    props: ['title', 'description', 'status'],
    setup: (props, { slots, attrs }) => () => h('div', { ...attrs, 'data-status': props.status }, [
      h('strong', props.title),
      h('p', props.description),
      slots.action?.(),
      slots.default?.(),
    ]),
  }))
  app.component('UBadge', defineComponent({
    props: ['label'],
    setup: props => () => h('span', props.label),
  }))
  app.component('UProgress', defineComponent({
    props: ['modelValue'],
    setup: props => () => h('progress', { value: props.modelValue, max: 100 }),
  }))
  app.component('USelect', defineComponent({
    props: ['modelValue', 'items'],
    emits: ['update:modelValue'],
    setup: (props, { emit }) => () => h('select', {
      value: props.modelValue,
      onChange: (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value),
    }, (props.items as Array<{ label: string, value: string }> ?? []).map(item => h('option', { value: item.value }, item.label))),
  }))
  app.component('UButton', defineComponent({
    props: ['label', 'to'],
    emits: ['click'],
    setup: (props, { emit, attrs }) => () => props.to
      ? h('a', { ...attrs, href: props.to }, props.label)
      : h('button', { ...attrs, type: 'button', onClick: () => emit('click') }, props.label),
  }))

  app.mount(host)
  apps.push(app)
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }
  return host
}

beforeEach(() => {
  fixture.billingFlag = false
  fixture.canManageBilling = true
  fixture.routeQuery = {}
  fixture.toasts = []
  fixture.assignedUrls = []
  fixture.appFetch.mockReset()
  vi.spyOn(window.location, 'assign').mockImplementation((url) => {
    fixture.assignedUrls.push(String(url))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('billing settings page', () => {
  it('shows only Free allowance status when the billing feature flag is off and hides checkout query banners', async () => {
    fixture.routeQuery = { checkout: 'success' }
    fixture.appFetch.mockImplementation(async (url: string) => {
      if (url === '/api/pro/usage')
        return { allowance: nearCapAllowance }
      throw new Error(`Unexpected request: ${url}`)
    })

    const host = await mountPage()
    expect(host.querySelector('[data-testid="billing-subscription-section"]')).toBeNull()
    expect(host.textContent).not.toContain('Checkout completed')
    expect(host.querySelector('[data-testid="free-allowance-status-note"]')?.textContent).toContain('free within your Free allowance')
    expect(host.querySelector('[data-testid="allowance-threshold-alert"] button')).toBeNull()
    expect(fixture.appFetch).toHaveBeenCalledTimes(1)
    expect(fixture.appFetch).toHaveBeenCalledWith('/api/pro/usage')
  })

  it('hides the Free allowance footer note for exempt accounts when billing is off', async () => {
    fixture.appFetch.mockResolvedValue({ allowance: { _tag: 'Hidden' } satisfies FreeAllowanceView })
    const host = await mountPage()
    expect(host.querySelector('[data-testid="free-allowance-status-note"]')).toBeNull()
  })

  it('hides the Start subscription action in the allowance alert when billing is disabled on the server', async () => {
    fixture.billingFlag = true
    fixture.appFetch.mockImplementation(async (url: string) => {
      if (url === '/api/pro/usage')
        return { allowance: nearCapAllowance }
      if (url === '/api/pro/billing/status')
        throw Object.assign(new Error('Not found'), { statusCode: 404 })
      throw new Error(`Unexpected request: ${url}`)
    })

    const host = await mountPage()
    expect(host.querySelector('[data-testid="billing-disabled-server"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="allowance-threshold-alert"] button')).toBeNull()
  })

  it('shows owner-only notice for non-owners when billing is enabled', async () => {
    fixture.billingFlag = true
    fixture.canManageBilling = false
    fixture.appFetch.mockResolvedValue({ allowance: nearCapAllowance })

    const host = await mountPage()
    expect(host.querySelector('[data-testid="billing-owner-only"]')?.textContent).toContain('Only the Team owner')
    expect(fixture.appFetch).toHaveBeenCalledTimes(1)
  })

  it('shows site-scaled pricing preview and starts Stripe Checkout for the Team owner', async () => {
    fixture.billingFlag = true
    const statusResponse: BillingStatusResponse = {
      enabled: true,
      teamId: 1,
      siteCount: 6,
      hasCustomer: false,
      subscription: null,
      action: { mode: 'checkout', intent: 'subscribe' },
      allowance: nearCapAllowance,
    }
    fixture.appFetch.mockImplementation(async (url: string, opts?: { method?: string, body?: unknown }) => {
      if (url === '/api/pro/usage')
        return { allowance: nearCapAllowance }
      if (url === '/api/pro/billing/status')
        return statusResponse
      if (url === '/api/pro/billing/checkout' && opts?.method === 'POST')
        return { url: 'https://checkout.stripe.com/c/pay/cs_1', mode: 'checkout', cycle: 'monthly', siteCount: 6 }
      throw new Error(`Unexpected request: ${url}`)
    })

    const host = await mountPage()
    expect(host.querySelector('[data-testid="billing-price-estimate"]')?.textContent?.trim()).toBe('$23')
    expect(host.querySelector('[data-testid="allowance-threshold-alert"]')?.textContent).toContain('Free allowance reached')

    const checkoutBtn = host.querySelector('[data-testid="billing-checkout-btn"]') as HTMLButtonElement
    checkoutBtn.click()
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(fixture.appFetch).toHaveBeenCalledWith('/api/pro/billing/checkout', {
      method: 'POST',
      body: { cycle: 'monthly' },
    })
    expect(fixture.assignedUrls).toEqual(['https://checkout.stripe.com/c/pay/cs_1'])
  })

  it('shows active subscription status and opens Stripe Billing Portal', async () => {
    fixture.billingFlag = true
    const statusResponse: BillingStatusResponse = {
      enabled: true,
      teamId: 1,
      siteCount: 7,
      hasCustomer: true,
      subscription: {
        status: 'active',
        collectionMethod: 'charge_automatically',
        collectionPaused: false,
        billingCycle: 'annual',
        siteQuantity: 7,
        currentPeriodEnd: 1_800_000_000,
        cancelAtPeriodEnd: false,
        reconciledAt: 1_798_000_000,
      },
      action: { mode: 'portal', intent: 'manage' },
      allowance: nearCapAllowance,
    }
    fixture.appFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/pro/usage')
        return { allowance: nearCapAllowance }
      if (url === '/api/pro/billing/status')
        return statusResponse
      if (url === '/api/pro/billing/portal' && opts?.method === 'POST')
        return { url: 'https://billing.stripe.com/p/session/live' }
      throw new Error(`Unexpected request: ${url}`)
    })

    const host = await mountPage()
    expect(host.querySelector('[data-testid="billing-active-card"]')?.textContent).toContain('Active')
    expect(host.querySelector('[data-testid="allowance-threshold-alert"]')).toBeNull()

    const portalBtn = host.querySelector('[data-testid="billing-portal-btn"]') as HTMLButtonElement
    portalBtn.click()
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(fixture.appFetch).toHaveBeenCalledWith('/api/pro/billing/portal', { method: 'POST' })
    expect(fixture.assignedUrls).toEqual(['https://billing.stripe.com/p/session/live'])
  })
})
