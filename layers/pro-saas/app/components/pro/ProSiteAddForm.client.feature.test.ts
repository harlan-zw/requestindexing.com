import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, Suspense } from 'vue'
import ProSiteAddForm from './ProSiteAddForm.vue'

// The form reads two routes. Each test sets what they answer.
const reads = {
  preview: ref<Record<string, unknown> | undefined>({ sites: [], siteAllowance: { _tag: 'Uncapped' } }),
  properties: ref<Record<string, unknown> | undefined>({ connected: true, properties: [] }),
  status: ref('success'),
}
const post = vi.fn()
let toast: { add: ReturnType<typeof vi.fn> }

// The Add and verify dialog has its own test. Here it is the action it offers,
// and the address it starts from.
vi.mock('#layers/pro-gsc/app/components/pro/ProGscAddVerify.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['domain', 'label'],
      setup: props => () => h('button', { 'type': 'button', 'data-add-verify': props.domain ?? '' }, props.label ?? 'Add and verify'),
    }),
  }
})

function addVerifyDomains(host: HTMLElement): string[] {
  return [...host.querySelectorAll('[data-add-verify]')].map(el => el.getAttribute('data-add-verify')!)
}

const refreshSpy = vi.fn(async () => undefined)
Object.assign(globalThis, {
  useFetch: (url: string) => ({
    data: url === '/api/sites/preview' ? reads.preview : reads.properties,
    status: reads.status,
    refresh: url === '/api/sites/preview' ? vi.fn(async () => undefined) : refreshSpy,
  }),
  useUserSession: () => ({ session: ref({ gscEmail: 'agent@example.com' }) }),
  $fetch: post,
})

const apps: ReturnType<typeof createApp>[] = []

function mount(onBlocked = vi.fn(), { suspense = true, targetUrl = undefined as string | undefined, onUnblocked = vi.fn() } = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const form = () => h(ProSiteAddForm, { gscReturnTo: '/pro/dashboard/onboarding?step=sites', onBlocked, onUnblocked, targetUrl })
  const app = createApp({
    render: () => suspense ? h(Suspense, null, { default: form }) : form(),
  })
  // Each button reports its colour and variant, so a test can tell the one
  // solid primary action from the secondary ones.
  app.component('UButton', defineComponent({
    props: ['label', 'to', 'disabled', 'type', 'loading', 'color', 'variant'],
    setup: (props, { attrs, slots }) => () => props.to
      ? h('a', { href: props.to }, props.label)
      : h('button', { 'type': props.type || 'button', 'disabled': props.disabled, 'data-color': props.color, 'data-variant': props.variant ?? 'solid', 'onClick': attrs.onClick as () => void }, slots.default?.() ?? props.label),
  }))
  app.component('ULink', defineComponent({
    props: ['to'],
    setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()),
  }))
  app.component('UIcon', defineComponent({ setup: () => () => null }))
  app.component('UBadge', defineComponent({
    props: ['label'],
    setup: props => () => h('span', { 'data-badge': props.label }, props.label),
  }))
  app.component('UiTooltip', defineComponent({
    props: ['text'],
    setup: (props, { slots }) => () => h('span', { 'data-tooltip': props.text }, slots.default?.()),
  }))
  app.component('UiDisclosure', defineComponent({
    props: ['label', 'count'],
    setup: (props, { slots }) => () => h('details', [h('summary', props.label), slots.default?.()]),
  }))
  app.component('ProAlert', defineComponent({
    props: ['title', 'description'],
    setup: props => () => h('div', { role: 'alert' }, [props.title, props.description]),
  }))
  app.component('UFormField', defineComponent({
    props: ['label', 'help', 'error'],
    setup: (props, { slots }) => () => h('label', [props.label, slots.default?.(), props.error ?? props.help]),
  }))
  app.component('UiInput', defineComponent({
    inheritAttrs: false,
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup: (props, { attrs, emit }) => () => h('input', {
      'data-testid': attrs['data-testid'],
      'value': props.modelValue,
      'onInput': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
    }),
  }))
  app.mount(host)
  apps.push(app)
  return host
}

async function flush() {
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }
}

beforeEach(() => {
  post.mockReset()
  refreshSpy.mockReset()
  reads.preview.value = { sites: [], siteAllowance: { _tag: 'Uncapped' } }
  reads.status.value = 'success'
  toast = { add: vi.fn() }
  Object.assign(globalThis, { useToast: () => toast })
})

afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('connect a Site', () => {
  it('offers the exact www Site even when its root Site is already connected', async () => {
    reads.preview.value = { sites: [{ siteId: 's_root', domain: 'example.com', property: 'sc-domain:example.com' }], siteAllowance: { _tag: 'Uncapped' } }
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] }
    post.mockResolvedValue({ site: { id: 's_www', domain: 'www.example.com' } })
    const host = mount(vi.fn(), { targetUrl: 'https://www.example.com/Article' })
    await flush()
    expect(host.textContent).toContain('www.example.com')
    const connect = [...host.querySelectorAll('button')].find(button => button.textContent === 'Connect Site')!
    expect(connect).toBeDefined()
    connect.click()
    await flush()
    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://www.example.com', propertyUrl: 'sc-domain:example.com' } })
  })

  it('names the property selector and excludes folder, wrong protocol, www and path prefixes', async () => {
    reads.properties.value = { connected: true, properties: ['sc-domain:example.com', 'https://www.example.com/', 'https://www.example.com/shop/', 'http://www.example.com/shop/', 'https://example.com/shop/', 'https://www.example.com/blog/'].map(siteUrl => ({ siteUrl, permissionLevel: 'siteOwner' })) }
    const host = mount(vi.fn(), { targetUrl: 'https://www.example.com/shop/item' })
    await flush()
    const select = host.querySelector('select')!
    expect(select.getAttribute('aria-label')).toBe('Matching property')
    expect([...select.options].map(option => option.value)).toEqual(['', 'sc-domain:example.com', 'https://www.example.com/'])
  })

  it('refuses a saved page covered only by a folder property', async () => {
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'https://www.example.com/shop/', permissionLevel: 'siteOwner' }] }
    const host = mount(vi.fn(), { targetUrl: 'https://www.example.com/shop/item' })
    await flush()
    expect(host.textContent).toContain('covers one folder')
    expect(host.querySelector('select')).toBeNull()
  })

  it('keeps account repair read-only when the saved-page account has no property', async () => {
    reads.properties.value = { connected: true, properties: [] }
    const host = mount(vi.fn(), { targetUrl: 'https://www.example.com/Article' })
    await flush()
    const account = [...host.querySelectorAll('a')].find(link => link.textContent === 'Connect another Google account')!
    expect(new URL(account.href).searchParams.get('scope')).toBe('read')
    expect(new URL(account.href).searchParams.get('account')).toBe('choose')
  })
  // The 2026-10-01 replay: the Manage Sites modal showed an empty body for
  // about 3 s. The form awaited both reads in setup, and a modal opened after
  // load has no Suspense fallback to show meanwhile.
  it('shows its loading text before either read answers, with no Suspense to wait on', async () => {
    reads.preview.value = undefined
    reads.properties.value = undefined
    reads.status.value = 'pending'

    const host = mount(vi.fn(), { suspense: false })
    await flush()

    expect(host.textContent).toContain('Reading your Search Console properties.')
  })

  // The 2026-10-01 replay: a Google account with no property saw only an
  // address box, no reason, and no way past the step but typing something.
  it('tells an account with no property why, offers the fixes, and lets the wizard skip', async () => {
    reads.properties.value = { connected: true, properties: [] }
    const onBlocked = vi.fn()

    const host = mount(onBlocked)
    await flush()

    expect(host.textContent).toContain('agent@example.com has no Search Console property')
    expect([...host.querySelectorAll('a')].map(a => a.textContent?.trim())).toEqual(
      expect.arrayContaining(['Open Search Console', 'Connect another Google account', 'How to verify a site']),
    )
    expect(addVerifyDomains(host)).toEqual([''])
    expect(host.querySelector('input')).toBeNull()
    expect(onBlocked).toHaveBeenCalled()
  })

  it('offers Verify on a property Google has not verified for this account, never Connect', async () => {
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'sc-domain:mysite.dev', permissionLevel: 'siteUnverifiedUser' }] }

    const host = mount()
    await flush()

    const row = host.querySelector('[data-testid="gsc-property"]')!
    expect(row.querySelector('[data-add-verify]')?.getAttribute('data-add-verify')).toBe('mysite.dev')
    expect([...row.querySelectorAll('button')].some(button => button.textContent === 'Connect')).toBe(false)
    expect(row.querySelector('[data-badge="Unverified"]')).not.toBeNull()
    expect(row.querySelector('[data-tooltip]')?.getAttribute('data-tooltip')).toContain('Unverified for this Google account.')
  })

  // The 2026-10-01 replay, N8: a screen reader heard "Refresh your Search
  // Console properties" for a button that reads "Refresh list" (WCAG 2.5.3).
  it('names Refresh list by the words it shows', async () => {
    const host = mount()
    await flush()

    const refresh = host.querySelector<HTMLElement>('[data-testid="gsc-refresh"]')!
    const visible = refresh.textContent!.trim()
    expect(visible).toBe('Refresh list')
    expect(refresh.getAttribute('aria-label') ?? visible).toContain(visible)
  })

  it('lists the verified properties of the account, one Connect each', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:mysite.dev', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://mysite.dev/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:othersite.dev', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockResolvedValue({ site: { id: 's_new', domain: 'mysite.dev' } })

    const host = mount()
    await flush()
    const connect = [...host.querySelectorAll('button')].filter(button => button.textContent === 'Connect')
    connect[0]!.click()
    await flush()

    expect(connect).toHaveLength(3) // one row per host, one address field
    expect(host.querySelector('[data-testid="gsc-single-property"]')).toBeNull()
    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://mysite.dev' } })
    expect(toast.add).toHaveBeenCalledWith({ title: 'Connected mysite.dev', color: 'success' })
  })

  it('shows the server refusal for an address the account does not own, never Connected', async () => {
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'sc-domain:mysite.dev', permissionLevel: 'siteOwner' }] }
    const refusal = 'No Search Console property in this Google account covers example.com. Add and verify it, or connect the Google account that owns it.'
    post.mockRejectedValue({ data: { data: { message: refusal, details: { reason: 'not_owned' } } } })

    const host = mount()
    await flush()
    const input = host.querySelector('input')!
    input.value = 'example.com'
    input.dispatchEvent(new Event('input'))
    await flush()
    host.querySelector('form')!.dispatchEvent(new Event('submit'))
    await flush()

    expect(host.textContent).toContain(refusal)
    expect(addVerifyDomains(host)).toEqual(['example.com'])
    expect(toast.add).not.toHaveBeenCalled()
  })

  it('asks for Google before it lists anything when Search Console is not connected', async () => {
    reads.properties.value = { connected: false, properties: [] }

    const host = mount()
    await flush()

    expect([...host.querySelectorAll('a')].find(a => a.textContent === 'Connect Google')?.getAttribute('href'))
      .toBe('/auth/integrations/gsc/connect?scope=read&returnTo=%2Fpro%2Fdashboard%2Fonboarding%3Fstep%3Dsites')
    expect(host.querySelector('input')).toBeNull()
  })

  it('shows allowance summary in the header, type badges, and filter chrome only above 8 properties', async () => {
    reads.preview.value = {
      sites: Array.from({ length: 6 }, (_, i) => ({ siteId: `s_${i}`, domain: `connected-${i}.com`, property: `sc-domain:connected-${i}.com` })),
      siteAllowance: { _tag: 'Capped', used: 6, allowance: 25 },
    }
    reads.properties.value = {
      connected: true,
      properties: Array.from({ length: 10 }, (_, i) => ({
        siteUrl: i % 2 === 0 ? `sc-domain:site-${i}.com` : `https://site-${i}.org/`,
        permissionLevel: 'siteOwner',
      })),
    }

    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="site-allowance-pill"]')?.textContent).toContain('6 of 25 Sites in your Free allowance.')
    expect(host.querySelector('details summary')?.textContent).toBe('Connected (6)')
    expect(host.querySelector('[data-testid="gsc-property-filter"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="gsc-property"]')).toHaveLength(10)
    expect([...host.querySelectorAll('[data-badge]')].map(el => el.textContent)).toEqual(
      expect.arrayContaining(['Domain', 'URL prefix']),
    )

    const filterInput = host.querySelector<HTMLInputElement>('[data-testid="gsc-property-filter"]')!
    filterInput.value = 'site-3'
    filterInput.dispatchEvent(new Event('input'))
    await flush()

    expect(host.querySelectorAll('[data-testid="gsc-property"]')).toHaveLength(1)
    expect(host.textContent).toContain('1 of 10 matching')
  })

  it('omits filter chrome when 8 or fewer properties are available', async () => {
    reads.properties.value = {
      connected: true,
      properties: Array.from({ length: 8 }, (_, i) => ({
        siteUrl: `sc-domain:small-${i}.com`,
        permissionLevel: 'siteOwner',
      })),
    }

    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="gsc-property-filter"]')).toBeNull()
    expect(host.querySelectorAll('[data-testid="gsc-property"]')).toHaveLength(8)
  })

  it('does not block onboarding while gscdump is provisioning, polls automatically, and emits unblocked when properties arrive', async () => {
    vi.useFakeTimers()
    try {
      reads.properties.value = { connected: true, properties: [], error: { reason: 'USER_PROVISIONING', message: 'Preparing your Search Console workspace.' } }
      const onBlocked = vi.fn()
      const onUnblocked = vi.fn()

      const host = mount(onBlocked, { onUnblocked })
      await vi.advanceTimersByTimeAsync(10)

      expect(host.textContent).toContain('Search Console setup is in progress')
      expect(onBlocked).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(3100)
      expect(refreshSpy).toHaveBeenCalledTimes(1)

      reads.properties.value = { connected: true, properties: [{ siteUrl: 'sc-domain:ready.dev', permissionLevel: 'siteOwner' }] }
      await vi.advanceTimersByTimeAsync(10)

      expect(onBlocked).not.toHaveBeenCalled()
      expect(onUnblocked).toHaveBeenCalled()
      // The one verified property arrives as the lead.
      expect(host.querySelector('[data-testid="gsc-single-property"]')?.textContent).toContain('Connect ready.dev')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('demotes and badges ephemeral preview mirrors below production properties', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://aaa-preview.vercel.app/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://bbb-preview.lovable.app/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:real-site.example', permissionLevel: 'siteOwner' },
      ],
    }

    const host = mount()
    await flush()

    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('real-site.example'),
      expect.stringContaining('aaa-preview.vercel.app'),
      expect.stringContaining('bbb-preview.lovable.app'),
    ])
    expect(rows[0]!.querySelector('[data-badge="Preview"]')).toBeNull()
    expect(rows[1]!.querySelector('[data-badge="Preview"]')).not.toBeNull()
    expect(rows[2]!.querySelector('[data-badge="Preview"]')).not.toBeNull()
  })

  // gscdump parity: the list says which of an apex and www pair to connect
  // before the reader picks one, and why.
  it('marks the host the apex redirects to as Recommended and explains the pair before the choice', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string, opts?: { query?: { host?: string } }) => {
      if (url === '/api/pro/gsc-host-check' && opts?.query?.host === 'studio-example.de')
        return { redirect: { _tag: 'host-redirects', from: 'studio-example.de', to: 'www.studio-example.de' } }
      return { redirect: null }
    })

    const host = mount()
    await flush()

    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows.map(row => row.querySelector('[data-badge="Recommended"]') !== null)).toEqual([false, true])
    // Two verified hosts: no single property leads, the badge decides.
    expect(host.querySelector('[data-testid="gsc-single-property"]')).toBeNull()
    // One notice for the pair, on the recommended row, naming its host.
    expect(rows.map(row => row.querySelector('[data-testid="gsc-apex-www-notice"]')?.textContent?.trim() ?? null)).toEqual([
      null,
      'Search Console lists studio-example.de and www.studio-example.de. Request Indexing inspects only the host you connect. Connect www.studio-example.de, the host your site redirects to.',
    ])
    expect(post).not.toHaveBeenCalledWith('/api/pro/sites', expect.anything())
  })

  it('recommends the www host when neither host of the pair redirects', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockResolvedValue({ redirect: null })

    const host = mount()
    await flush()

    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows.map(row => row.querySelector('[data-badge="Recommended"]') !== null)).toEqual([false, true])
    // No redirect was found, so the notice names the host without claiming one.
    expect(rows.map(row => row.querySelector('[data-testid="gsc-apex-www-notice"]')?.textContent?.trim() ?? null)).toEqual([
      null,
      'Search Console lists studio-example.de and www.studio-example.de. Request Indexing inspects only the host you connect. Request Indexing found no permanent redirect between them. Connect www.studio-example.de.',
    ])
  })

  it.each([
    ['refused', () => Promise.reject(Object.assign(new Error('Forbidden'), { statusCode: 403 }))],
    ['unreachable', () => Promise.reject(new TypeError('fetch failed'))],
    ['answered as unknown', () => Promise.resolve({ redirect: null, unknown: true })],
    // gsc-host-check skips a host no verified property covers, such as an
    // unverified sibling or an http:// property, and answers unknown.
    ['skipped for a host no verified property covers', () => Promise.resolve({ redirect: null, unknown: true })],
  ])('recommends neither host when the redirect check is %s, and keeps the pair notice', async (_, fail) => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string) => url === '/api/pro/gsc-host-check' ? fail() : { site: { id: 's_studio', domain: 'studio-example.de' } })

    const host = mount()
    await flush()

    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows).toHaveLength(2)
    expect(host.querySelector('[data-badge="Recommended"]')).toBeNull()
    expect([...host.querySelectorAll('[data-testid="gsc-apex-www-notice"]')].map(notice => notice.textContent?.trim())).toEqual([
      'Search Console lists studio-example.de and www.studio-example.de. Request Indexing inspects only the host you connect. Connect the host your site redirects to.',
    ])
  })

  // An unknown check saw nothing, so a fresh read of the property list (Refresh
  // list, Add and verify) runs it again. A decided check stands.
  it('checks an unknown pair again when the property list is read again, and then recommends', async () => {
    const properties = () => ({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    })
    reads.properties.value = properties()
    let answer: (host?: string) => unknown = () => ({ redirect: null, unknown: true })
    post.mockImplementation(async (url: string, opts?: { query?: { host?: string } }) => url === '/api/pro/gsc-host-check' ? answer(opts?.query?.host) : { site: { id: 's_studio', domain: 'studio-example.de' } })
    const hostChecks = () => post.mock.calls.filter(([url]) => url === '/api/pro/gsc-host-check').length

    const host = mount()
    await flush()
    expect(hostChecks()).toBe(2)
    expect(host.querySelector('[data-badge="Recommended"]')).toBeNull()

    answer = target => target === 'studio-example.de'
      ? { redirect: { _tag: 'host-redirects', from: 'studio-example.de', to: 'www.studio-example.de' } }
      : { redirect: null }
    reads.properties.value = properties()
    await flush()
    expect(hostChecks()).toBe(4)
    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows.map(row => row.querySelector('[data-badge="Recommended"]') !== null)).toEqual([false, true])
  })

  it('checks an unknown pair again when a newer property list arrived while it ran', async () => {
    const properties = () => ({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    })
    reads.properties.value = properties()
    const firstRound = Promise.withResolvers<unknown>()
    let round = 0
    post.mockImplementation(async (url: string, opts?: { query?: { host?: string } }) => {
      if (url !== '/api/pro/gsc-host-check')
        return { site: { id: 's_studio', domain: 'studio-example.de' } }
      round += 1
      if (round <= 2)
        return firstRound.promise
      return opts?.query?.host === 'studio-example.de'
        ? { redirect: { _tag: 'host-redirects', from: 'studio-example.de', to: 'www.studio-example.de' } }
        : { redirect: null }
    })

    const host = mount()
    await flush()
    reads.properties.value = properties()
    await flush()
    firstRound.resolve({ redirect: null, unknown: true })
    await flush()
    expect(round).toBe(4)
    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows.map(row => row.querySelector('[data-badge="Recommended"]') !== null)).toEqual([false, true])
  })

  it('drops a recommendation once its pair changes and falls outside the checked pairs', async () => {
    const pair = (name: string, apex = `https://${name}/`) => [
      { siteUrl: apex, permissionLevel: 'siteOwner' },
      { siteUrl: `https://www.${name}/`, permissionLevel: 'siteOwner' },
    ]
    reads.properties.value = { connected: true, properties: ['b', 'c', 'd', 'e', 'f'].flatMap(letter => pair(`${letter}-example.de`)) }
    post.mockImplementation(async (url: string, opts?: { query?: { host?: string } }) => url === '/api/pro/gsc-host-check' && opts?.query?.host === 'f-example.de'
      ? { redirect: { _tag: 'host-redirects', from: 'f-example.de', to: 'www.f-example.de' } }
      : { redirect: null })

    const host = mount()
    await flush()
    const recommendedForF = () => [...host.querySelectorAll('[data-testid="gsc-property"]')]
      .some(row => row.textContent?.includes('www.f-example.de') && row.querySelector('[data-badge="Recommended"]') !== null)
    expect(recommendedForF()).toBe(true)

    // A new pair sorts first and pushes f past the checked pairs, and f's
    // apex becomes a Domain property.
    reads.properties.value = { connected: true, properties: [...pair('a-example.de'), ...['b', 'c', 'd', 'e'].flatMap(letter => pair(`${letter}-example.de`)), ...pair('f-example.de', 'sc-domain:f-example.de')] }
    await flush()
    expect(host.querySelector('[data-testid="gsc-property-filter"]')).not.toBeNull()
    expect(recommendedForF()).toBe(false)
  })

  it('does not check a pair again once a newer list pushed it past the checked pairs', async () => {
    const pair = (name: string) => [
      { siteUrl: `https://${name}/`, permissionLevel: 'siteOwner' },
      { siteUrl: `https://www.${name}/`, permissionLevel: 'siteOwner' },
    ]
    reads.properties.value = { connected: true, properties: ['b', 'c', 'd', 'e', 'f'].flatMap(letter => pair(`${letter}-example.de`)) }
    const fChecks = Promise.withResolvers<unknown>()
    post.mockImplementation(async (url: string, opts?: { query?: { host?: string } }) => {
      if (url === '/api/pro/gsc-host-check' && opts?.query?.host?.endsWith('f-example.de'))
        return fChecks.promise
      return { redirect: null }
    })
    const checksOfF = () => post.mock.calls.filter(([url, opts]) => url === '/api/pro/gsc-host-check' && (opts as { query: { host: string } }).query.host.endsWith('f-example.de')).length

    mount()
    await flush()
    expect(checksOfF()).toBe(2)
    reads.properties.value = { connected: true, properties: ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(letter => pair(`${letter}-example.de`)) }
    await flush()
    fChecks.resolve({ redirect: null, unknown: true })
    await flush()
    expect(checksOfF()).toBe(2)
  })

  it('keeps a decided pair check when the same properties are read again', async () => {
    const properties = () => ({
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    })
    reads.properties.value = properties()
    post.mockResolvedValue({ redirect: null })
    const hostChecks = () => post.mock.calls.filter(([url]) => url === '/api/pro/gsc-host-check').length

    const host = mount()
    await flush()
    expect(hostChecks()).toBe(2)
    reads.properties.value = properties()
    await flush()
    expect(hostChecks()).toBe(2)
    expect(host.querySelectorAll('[data-badge="Recommended"]')).toHaveLength(1)
  })

  it('checks a pair again when the verification of one of its properties changes', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteUnverifiedUser' },
      ],
    }
    post.mockResolvedValue({ redirect: null })
    const hostChecks = () => post.mock.calls.filter(([url]) => url === '/api/pro/gsc-host-check').length

    mount()
    await flush()
    expect(hostChecks()).toBe(2)
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }
    await flush()
    expect(hostChecks()).toBe(4)
  })

  it('warns before connecting when a property permanently redirects to www and offers the canonical property', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://example.com/', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string, opts?: { method?: string, body?: Record<string, unknown> }) => {
      if (url === '/api/pro/gsc-host-check')
        return { redirect: { _tag: 'host-redirects', from: 'example.com', to: 'www.example.com' } }
      return { site: { id: 's_www', domain: opts?.body?.url === 'https://www.example.com' ? 'www.example.com' : 'example.com' } }
    })

    const host = mount()
    await flush()

    const firstRowConnect = host.querySelectorAll('[data-testid="gsc-property"]')[0]!.querySelector('button')!
    firstRowConnect.click()
    await flush()

    expect(post).not.toHaveBeenCalledWith('/api/pro/sites', expect.anything())
    const warning = host.querySelector('[data-testid="gsc-connect-redirect-warning"]')
    expect(warning?.textContent).toContain('example.com redirects to www.example.com')

    const connectCanonical = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Connect www.example.com')!
    expect(connectCanonical).toBeDefined()
    connectCanonical.click()
    await flush()

    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://www.example.com' } })
  })

  it('allows overriding the redirect warning when the user explicitly chooses Connect anyway', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://demo.blogspot.com/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string) => {
      if (url === '/api/pro/gsc-host-check')
        return { redirect: { _tag: 'host-redirects', from: 'demo.blogspot.com', to: 'www.customblog.example' } }
      return { site: { id: 's_blog', domain: 'demo.blogspot.com' } }
    })

    const host = mount()
    await flush()

    // The only property leads, and its action keeps the redirect check.
    host.querySelector<HTMLButtonElement>('[data-testid="gsc-single-property"] button')!.click()
    await flush()

    expect(host.querySelector('[data-testid="gsc-connect-redirect-warning"]')?.textContent).toContain('www.customblog.example')
    expect(addVerifyDomains(host)).toContain('www.customblog.example')

    const anyway = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Connect demo.blogspot.com anyway')!
    anyway.click()
    await flush()

    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://demo.blogspot.com', keepHost: true } })
  })
  // gscdump.com #1681: one verified property leads with its own Connect action.
  it('leads with Connect <host> when the account has one verified property, and keeps the other options below', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:draft-example.dev', permissionLevel: 'siteUnverifiedUser' },
        { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://studio-example.de/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string) => url === '/api/pro/gsc-host-check'
      ? { redirect: null }
      : { site: { id: 's_studio', domain: 'studio-example.de' } })

    const host = mount()
    await flush()

    const lead = host.querySelector('[data-testid="gsc-single-property"]')!
    expect(lead.textContent).toContain('One verified Search Console property is ready to connect.')
    const action = [...lead.querySelectorAll('button')].find(button => button.textContent === 'Connect studio-example.de')
    expect(action).toBeDefined()
    // The lead is not listed twice. The unverified host, the address field,
    // and Add and verify stay below.
    expect([...host.querySelectorAll('[data-testid="gsc-property"]')].map(row => row.textContent)).toEqual([expect.stringContaining('draft-example.dev')])
    expect(host.querySelector('form input')).not.toBeNull()
    expect(addVerifyDomains(host)).toEqual(expect.arrayContaining(['draft-example.dev', '']))

    action!.click()
    await flush()
    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://studio-example.de' } })
    expect(toast.add).toHaveBeenCalledWith({ title: 'Connected studio-example.de', color: 'success' })
  })

  // The account holds two verified properties, and one is already a Site. The
  // lead must not say the account has one.
  it('leads with the one property left to connect, and says only what is true', async () => {
    reads.preview.value = { sites: [{ siteId: 's_shop', domain: 'shop-example.de', property: 'sc-domain:shop-example.de' }], siteAllowance: { _tag: 'Uncapped' } }
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:shop-example.de', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
      ],
    }

    const host = mount()
    await flush()

    const lead = host.querySelector('[data-testid="gsc-single-property"]')!
    expect(lead.textContent).toContain('One verified Search Console property is ready to connect.')
    expect(lead.textContent).not.toContain('This Google account has one')
    expect([...lead.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Connect studio-example.de'])
  })

  it('keeps one solid primary Connect: the lead\'s while it shows, else the address field\'s', async () => {
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' }] }
    const lead = mount()
    await flush()
    const solidPrimary = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('button[data-color="primary"][data-variant="solid"]')].map(button => button.textContent)
    expect(solidPrimary(lead)).toEqual(['Connect studio-example.de'])
    expect(lead.querySelector<HTMLButtonElement>('form button[type="submit"]')?.dataset.color).toBe('neutral')

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:studio-example.de', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:agency-example.com', permissionLevel: 'siteOwner' },
      ],
    }
    const list = mount()
    await flush()
    expect(list.querySelector('[data-testid="gsc-single-property"]')).toBeNull()
    expect(solidPrimary(list)).toEqual(['Connect'])
    expect(list.querySelector<HTMLButtonElement>('form button[type="submit"]')?.dataset.color).toBe('primary')
  })

  it('refuses a lone folder property in the main picker without offering Connect, and blocks onboarding', async () => {
    reads.properties.value = { connected: true, properties: [{ siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' }] }
    const onBlocked = vi.fn()
    const host = mount(onBlocked)
    await flush()

    expect(host.querySelector('[data-testid="gsc-single-property"]')).toBeNull()
    const row = host.querySelector('[data-testid="gsc-property"]')!
    expect(row.querySelector('[data-testid="gsc-path-scoped-note"]')?.textContent?.trim()).toBe(
      'The Search Console property for studio-example.de covers one folder, and Request Indexing syncs whole hosts only. Add and verify a Domain property or a root URL-prefix property, then try again.',
    )
    expect([...row.querySelectorAll('button')].some(button => button.textContent === 'Connect')).toBe(false)
    expect(row.querySelector('[data-add-verify]')?.getAttribute('data-add-verify')).toBe('studio-example.de')
    expect(onBlocked).toHaveBeenCalled()
  })

  it('leads with a lone whole-host property and refuses a folder property beside it without Connect', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:agency-example.com', permissionLevel: 'siteOwner' },
      ],
    }
    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="gsc-single-property"]')?.textContent).toContain('Connect agency-example.com')
    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.querySelector('[data-testid="gsc-path-scoped-note"]')?.textContent?.trim()).toBe(
      'The Search Console property for studio-example.de covers one folder, and Request Indexing syncs whole hosts only. Add and verify a Domain property or a root URL-prefix property, then try again.',
    )
    expect([...rows[0]!.querySelectorAll('button')].some(button => button.textContent === 'Connect')).toBe(false)
    expect(rows[0]!.querySelector('[data-add-verify]')?.getAttribute('data-add-verify')).toBe('studio-example.de')
  })

  it('offers Connect on whole-host rows and refuses a folder row beside them', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'https://studio-example.de/blog/', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:agency-example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'sc-domain:brand-example.com', permissionLevel: 'siteOwner' },
      ],
    }
    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="gsc-single-property"]')).toBeNull()
    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    expect(rows).toHaveLength(3)
    expect(rows.slice(0, 2).every(row => [...row.querySelectorAll('button')].some(button => button.textContent === 'Connect'))).toBe(true)
    const folderRow = rows[2]!
    expect(folderRow.querySelector('[data-testid="gsc-path-scoped-note"]')?.textContent?.trim()).toBe(
      'The Search Console property for studio-example.de covers one folder, and Request Indexing syncs whole hosts only. Add and verify a Domain property or a root URL-prefix property, then try again.',
    )
    expect([...folderRow.querySelectorAll('button')].some(button => button.textContent === 'Connect')).toBe(false)
    expect(folderRow.querySelector('[data-add-verify]')?.getAttribute('data-add-verify')).toBe('studio-example.de')
  })

  it('offers Connect on a subdomain folder row when a verified Domain property covers its host', async () => {
    reads.properties.value = {
      connected: true,
      properties: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://blog.example.com/docs/', permissionLevel: 'siteOwner' },
      ],
    }
    post.mockImplementation(async (url: string) => url === '/api/pro/gsc-host-check'
      ? { redirect: null }
      : { site: { id: 's_blog', domain: 'blog.example.com' } })
    const host = mount()
    await flush()

    const rows = [...host.querySelectorAll('[data-testid="gsc-property"]')]
    const blogRow = rows.find(row => row.textContent?.includes('blog.example.com'))!
    expect(blogRow.querySelector('[data-testid="gsc-path-scoped-note"]')).toBeNull()
    const connectButton = [...blogRow.querySelectorAll('button')].find(button => button.textContent === 'Connect')!
    expect(connectButton).toBeDefined()
    connectButton.click()
    await flush()

    expect(post).toHaveBeenCalledWith('/api/pro/sites', { method: 'POST', body: { url: 'https://blog.example.com' } })
  })
})
