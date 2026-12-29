import type { SiteHoldReason } from '@gscdump/contracts'
import type { MaybeRefOrGetter } from 'vue'
import { indexNowConnectionV1Schemas, indexNowKeyV1Schema } from '@gscdump/contracts/v1/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, createSSRApp, defineComponent, h, nextTick, ref, toValue } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { holdMessage } from '#layers/pro-gsc/shared/entitlement-copy'

const fixture = vi.hoisted(() => ({
  canWrite: true,
  configure: vi.fn(),
  verify: vi.fn(),
  switchHost: vi.fn(),
  submit: vi.fn(),
  update: vi.fn(),
  refresh: vi.fn(),
  refreshConnection: vi.fn(),
  hostHint: null as Record<string, unknown> | null,
  // A 7.15 host payload: no `automaticSending`. The SDK's client schema adds it.
  connected: { _tag: 'connected', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' },
}))
const connectionData = ref<Record<string, unknown>>(fixture.connected)
// The SDK parses every response with the contract's client schema before the
// page sees it. Reading the fixtures through the same parse keeps them honest.
const parsedConnection = computed({
  get: () => indexNowConnectionV1Schemas.client.parse(connectionData.value),
  set: (value: Record<string, unknown>) => { connectionData.value = value },
})
const engineSiteId = ref('s_engine')
const hold = ref<SiteHoldReason | null>(null)
const teamSiteUrls = ref<string[] | null>([])
const connectionError = ref<unknown>(null)
const receiptError = ref<unknown>(null)
const readStatus = ref('success')
const receiptData = ref({ submissionReceipts: [] as Record<string, unknown>[], pagination: { hasMore: false } })
const sitemapChangesData = ref<Record<string, unknown> | null>(null)
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/useProGscdump', () => ({
  useProGscdump: () => {
    // Each connection response passes the SDK's client parse, as in production.
    const parsed = (call: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => call(...args).then(data => indexNowConnectionV1Schemas.client.parse(data))
    return {
      configureSiteIndexNowConnection: parsed(fixture.configure),
      verifySiteIndexNowConnection: parsed(fixture.verify),
      switchSiteIndexNowHost: parsed(fixture.switchHost),
      submitSiteIndexNow: fixture.submit,
      updateSiteIndexNowAutomaticSending: parsed(fixture.update),
      getSiteSitemapChanges: vi.fn(),
    }
  },
}))
vi.mock('#layers/pro-gsc/app/composables/useProGscdump/_internal', () => ({
  useGscdumpQuery: (key: MaybeRefOrGetter<string>) => {
    const resolvedKey = toValue(key)
    if (resolvedKey.includes('sitemap-changes')) {
      return {
        data: sitemapChangesData,
        status: ref('success'),
        error: ref(null),
        refresh: vi.fn(),
      }
    }
    return {
      data: resolvedKey.includes('connection') ? parsedConnection : receiptData,
      status: readStatus,
      error: resolvedKey.includes('connection') ? connectionError : receiptError,
      refresh: resolvedKey.includes('connection') ? fixture.refreshConnection : fixture.refresh,
    }
  },
}))

Object.assign(globalThis, {
  definePageMeta: () => {},
  useSite: () => ({ siteId: ref('kv1109'), gscdumpSiteId: engineSiteId, site: ref({ teamId: 1 }), hold }),
  useTeamSiteUrls: () => teamSiteUrls,
  useTeamPolicy: () => ({ can: () => fixture.canWrite }),
  useCaller: () => ({ isAdmin: ref(false) }),
  $fetch: vi.fn(async (url: string) => {
    if (url.endsWith('/indexnow-host-hints'))
      return { hint: fixture.hostHint }
    return null
  }),
})
const { default: IndexNowPage } = await import('./indexnow.vue')
const apps: ReturnType<typeof createApp>[] = []
function configure(app: ReturnType<typeof createApp>) {
  for (const name of ['ProPageStates', 'ProPageZone', 'UBadge', 'UiSkeleton']) {
    app.component(name, defineComponent({
      props: ['title'],
      setup: (props, { slots }) => () => h('div', [props.title, slots.default?.()]),
    }))
  }
  app.component('UiCard', defineComponent({
    props: ['title'],
    setup: (props, { slots }) => () => h('div', [props.title, slots.header?.(), slots.default?.()]),
  }))
  app.component('UiPopover', defineComponent({
    setup: (_, { slots }) => () => h('div', [slots.default?.(), slots.panel?.()]),
  }))
  app.component('UButton', defineComponent({
    props: ['disabled', 'type', 'loading', 'to', 'label'],
    setup: (props, { slots, attrs }) => () => props.to
      ? h('a', { href: props.to, ...attrs }, slots.default?.() ?? props.label)
      : h('button', { type: props.type || 'button', disabled: props.disabled, ...attrs }, slots.default?.() ?? props.label),
  }))
  app.component('UiStatusBadge', defineComponent({
    props: ['label', 'status'],
    setup: props => () => h('span', props.label),
  }))
  app.component('UiIcon', defineComponent({
    props: ['name'],
    setup: () => () => h('span'),
  }))
  app.component('UiRelativeTime', defineComponent({
    props: ['date'],
    setup: props => () => h('time', String(props.date ?? '')),
  }))
  app.component('UiDisclosure', defineComponent({
    props: ['label', 'open'],
    emits: ['update:open'],
    setup: (props, { slots, emit }) => () => h('div', [
      h('button', { type: 'button', onClick: () => emit('update:open', !props.open) }, props.label),
      slots.default?.(),
    ]),
  }))
  app.component('UiAlert', defineComponent({
    props: ['title', 'description', 'status'],
    setup: (props, { slots }) => () => h('div', [props.title, props.description, slots.default?.(), slots.action?.()]),
  }))
  app.component('UCheckbox', defineComponent({
    props: ['modelValue', 'label', 'disabled'],
    emits: ['update:modelValue'],
    setup: (props, { emit }) => () => h('label', [
      h('input', {
        type: 'checkbox',
        checked: !!props.modelValue,
        disabled: props.disabled,
        onChange: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).checked),
      }),
      props.label,
    ]),
  }))
  app.component('UFormField', defineComponent({
    props: ['label', 'description'],
    setup: (props, { slots }) => () => h('label', [props.label, slots.default?.(), props.description]),
  }))
  for (const name of ['UiInput', 'UTextarea']) {
    app.component(name, defineComponent({
      inheritAttrs: false,
      props: ['modelValue'],
      emits: ['update:modelValue'],
      setup: (props, { attrs, emit }) => () => h(name === 'UiInput' ? 'input' : 'textarea', {
        ...attrs,
        value: props.modelValue,
        onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
      }),
    }))
  }
  // Nuxt UI's switch is a controlled button: it shows `modelValue`, never its own state.
  app.component('USwitch', defineComponent({
    props: ['modelValue', 'label', 'disabled'],
    emits: ['update:modelValue'],
    setup: (props, { emit }) => () => h('div', [
      h('button', { 'type': 'button', 'role': 'switch', 'aria-checked': String(!!props.modelValue), 'disabled': props.disabled, 'aria-label': props.label, 'onClick': () => emit('update:modelValue', !props.modelValue) }),
      props.label,
    ]),
  }))
  app.component('UiButton', defineComponent({
    props: ['disabled', 'type', 'loading', 'to', 'download'],
    setup: (props, { slots }) => () => props.to
      ? h('a', { href: props.to, download: props.download }, slots.default?.())
      : h('button', { type: props.type || 'button', disabled: props.disabled }, slots.default?.()),
  }))
  return app
}
function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = configure(createApp(IndexNowPage))
  app.mount(host)
  apps.push(app)
  return host
}
function button(host: HTMLElement, text: string) {
  return [...host.querySelectorAll('button')].find(button => button.textContent?.includes(text))!
}
async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}
beforeEach(() => {
  localStorage.clear()
  engineSiteId.value = 's_engine'
  hold.value = null
  teamSiteUrls.value = []
  vi.clearAllMocks()
  fixture.canWrite = true
  fixture.hostHint = null
  connectionError.value = null
  receiptError.value = null
  readStatus.value = 'success'
  connectionData.value = { ...fixture.connected }
  receiptData.value = { submissionReceipts: [], pagination: { hasMore: false } }
  sitemapChangesData.value = null
  fixture.refresh.mockResolvedValue(undefined)
  fixture.refreshConnection.mockResolvedValue(undefined)
  fixture.configure.mockResolvedValue({ _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/newkey12.txt', reason: null })
  fixture.verify.mockResolvedValue(fixture.connected)
  fixture.switchHost.mockResolvedValue(fixture.connected)
  fixture.submit.mockResolvedValue({ submissionReceipt: { _tag: 'queued' } })
  fixture.update.mockImplementation(async ({ body }: { body: { automaticSending: 'on' | 'off' } }) => ({
    ...fixture.connected,
    automaticSending: body.automaticSending === 'on' ? { _tag: 'on', since: '2026-11-18T12:00:00.000Z', lastCheck: null } : { _tag: 'off' },
  }))
})
function automaticSwitch(host: HTMLElement) {
  const control = host.querySelector<HTMLButtonElement>('[role="switch"]')!
  return {
    get checked() {
      return control.getAttribute('aria-checked') === 'true'
    },
    get disabled() {
      return control.disabled
    },
    click: () => control.click(),
  }
}
afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('indexNow page', () => {
  // A held Site has no registered host identity, so the IndexNow read fails
  // behind the scope check. The browser SDK cannot read the reason from that
  // failure; the lifecycle hold names it.
  it('shows the hold in place of the load failure when gscdump holds the Site', async () => {
    hold.value = 'size_limit'
    connectionError.value = new Error('partner.sites.indexing.indexnow.connection.get: response 409 did not match the v1 contract')
    receiptError.value = new Error('partner.sites.indexing.indexnow.submissions.list: response 409 did not match the v1 contract')
    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="site-hold-card"]')?.textContent).toContain(holdMessage('size_limit'))
    expect(host.textContent).not.toContain('IndexNow setup could not load')
    expect(host.textContent).not.toContain('Submission receipts could not load')
    expect(host.textContent).not.toContain('IndexNow still work')
    expect([...host.querySelectorAll('a')].map(link => link.getAttribute('href'))).not.toContain('/pro/dashboard/sites/kv1109/indexing/indexnow')
  })

  it('keeps the load failure for a Site gscdump does not hold', async () => {
    connectionError.value = new Error('service unavailable')
    const host = mount()
    await flush()

    expect(host.querySelector('[data-testid="site-hold-card"]')).toBeNull()
    expect(host.textContent).toContain('IndexNow setup could not load')
  })

  it('auto-generates a valid key on initial setup with manual mode first, coding agent prompt selectable, and How it works sample', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    sitemapChangesData.value = {
      added: [{ url: 'https://example.com/blog/new-post', firstSeenAt: 2000 }],
      removed: [{ url: 'https://example.com/old-page', removedAt: 1000 }],
      summary: { period: { days: 30, start: '2026-11-02', end: '2026-12-02' }, totalAdded: 5, totalRemoved: 2, totalUpdated: 0 },
    }
    const host = mount()
    await nextTick()
    const key = host.querySelector('input')!.value
    expect(indexNowKeyV1Schema.safeParse(key).success).toBe(true)
    expect(host.textContent).toContain(`public/${key}.txt`)
    expect(host.textContent).toContain(`curl -fsSL https://example.com/${key}.txt`)
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    expect(host.querySelector('[data-testid="indexnow-flow-preview"]')?.textContent).toContain('/blog/new-post')
    expect(host.querySelector('[data-testid="indexnow-flow-preview"]')?.textContent).toContain('Bing')

    button(host, 'Coding agent').click()
    await nextTick()
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')?.textContent).toContain(key)
  })

  it('decodes percent-encoded UTF-8 paths in the right-rail sitemap changes sample while keeping raw URL titles', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    sitemapChangesData.value = {
      added: [
        { url: 'https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95', firstSeenAt: 3000 },
        { url: 'https://example.com/%e1%80%80%e1%80%99%e1%80%ba%e1%80%b8', firstSeenAt: 2000 },
      ],
      removed: [{ url: 'https://example.com/raw/%ZZ', removedAt: 1000 }],
      summary: { period: { days: 30, start: '2026-11-02', end: '2026-12-02' }, totalAdded: 2, totalRemoved: 1, totalUpdated: 0 },
    }
    const host = mount()
    await nextTick()
    const rail = host.querySelector('[data-testid="indexnow-changed-urls-sample"]')
    expect(rail?.textContent).toContain('/애플/안녕')
    expect(rail?.textContent).toContain('/ကမ်း')
    expect(rail?.textContent).toContain('/raw/%ZZ')
    expect(rail?.querySelector('[title="https://example.com/%ec%95%a0%ed%94%8c/%ec%95%88%eb%85%95"]')).not.toBeNull()
  })

  it('persists the unsaved draft key across reloads until regenerated or saved', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    const first = mount()
    await nextTick()
    const initialKey = first.querySelector('input')!.value
    expect(indexNowKeyV1Schema.safeParse(initialKey).success).toBe(true)

    // Unmount and remount to simulate leaving the page and coming back before saving.
    apps.pop()!.unmount()
    document.body.innerHTML = ''
    const revisited = mount()
    await nextTick()
    expect(revisited.querySelector('input')!.value).toBe(initialKey)

    // Explicit Regenerate replaces and persists the new draft key.
    button(revisited, 'Regenerate').click()
    await nextTick()
    const regeneratedKey = revisited.querySelector('input')!.value
    expect(regeneratedKey).not.toBe(initialKey)

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    const afterRegenerate = mount()
    await nextTick()
    expect(afterRegenerate.querySelector('input')!.value).toBe(regeneratedKey)

    // Saving clears the stored draft so a later disconnect starts fresh.
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'example.com', keyLocation: `https://example.com/${regeneratedKey}.txt`, reason: null })
    button(afterRegenerate, 'Save key').click()
    await flush()

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    const afterDisconnect = mount()
    await nextTick()
    expect(afterDisconnect.querySelector('input')!.value).not.toBe(regeneratedKey)
  })

  it('generates a valid key and keeps its download after saving', async () => {
    const host = mount()
    button(host, 'Change key').click()
    // The editor waits for the platform check before it offers a key.
    await flush()
    button(host, 'Generate key').click()
    await nextTick()
    const key = host.querySelector('input')!.value
    expect(indexNowKeyV1Schema.safeParse(key).success).toBe(true)
    const download = [...host.querySelectorAll('a')].find(link => link.textContent?.includes('Download key file'))!
    expect(download.download).toBe(`${key}.txt`)
    expect(decodeURIComponent(download.getAttribute('href')!.split(',')[1]!)).toBe(key)
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'example.com', keyLocation: `https://example.com/${key}.txt`, reason: null })
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { key } }, true)
    expect([...host.querySelectorAll('a')].some(link => link.download === `${key}.txt`)).toBe(true)
    engineSiteId.value = 's_other'
    await nextTick()
    expect([...host.querySelectorAll('a')].some(link => link.download === `${key}.txt`)).toBe(false)
  })

  it('hydrates a client-only receipt read before rendering its empty result', async () => {
    receiptData.value = undefined as unknown as typeof receiptData.value
    readStatus.value = 'idle'
    const html = await renderToString(configure(createSSRApp(IndexNowPage)))
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.appendChild(host)
    readStatus.value = 'pending'
    const errors: unknown[] = []
    const app = configure(createSSRApp(IndexNowPage))
    app.config.warnHandler = message => errors.push(message)
    app.config.errorHandler = error => errors.push(error)
    app.mount(host)
    apps.push(app)
    await nextTick()
    receiptData.value = { submissionReceipts: [], pagination: { hasMore: false } }
    readStatus.value = 'success'
    await nextTick()
    expect(errors).toEqual([])
    expect(host.textContent).toContain('No submission receipts yet')
    expect([...host.querySelectorAll('a')].find(link => link.textContent?.includes('All Submissions'))?.getAttribute('href')).toBe('/pro/dashboard/sites/kv1109/indexing/submissions')
  })

  it('requires verification before submission', async () => {
    connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: null }
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://example.com/new')
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    button(host, 'Verify key').click()
    await flush()
    expect(fixture.verify).toHaveBeenCalledWith({ params: { siteId: 's_engine' } }, true)
    expect(button(host, 'Submit URLs').disabled).toBe(false)
  })

  it('saves the supplied key and requires verification of the replacement', async () => {
    const host = mount()
    button(host, 'Change key').click()
    await nextTick()
    await fill(host.querySelector('input')!, 'newkey12')
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { key: 'newkey12' } }, true)
    expect(host.textContent).toContain('https://example.com/newkey12.txt')
    expect(button(host, 'Submit URLs').disabled).toBe(true)
  })

  it.each(['success', 'rejected'])('keeps newer key and location drafts after a pending save is %s', async (outcome) => {
    const pending = Promise.withResolvers<unknown>()
    fixture.configure.mockReturnValueOnce(pending.promise)
    const host = mount()
    button(host, 'Change key').click()
    await nextTick()
    const [key, location] = [...host.querySelectorAll('input')]
    await fill(key!, 'firstkey12')
    await fill(location!, 'https://example.com/firstkey12.txt')
    button(host, 'Save key').click()
    await flush()
    await fill(key!, 'newerdraft12')
    await fill(location!, 'https://example.com/newerdraft12.txt')
    if (outcome === 'success')
      pending.resolve({ _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/firstkey12.txt', reason: null })
    else
      pending.reject(new Error('save unavailable'))
    await flush()
    expect(key!.value).toBe('newerdraft12')
    expect(location!.value).toBe('https://example.com/newerdraft12.txt')
    expect(button(host, 'Save key').disabled).toBe(false)
  })

  it.each(['success', 'rejected'])('keeps a newer URL draft after a pending submission is %s', async (outcome) => {
    const pending = Promise.withResolvers<unknown>()
    fixture.submit.mockReturnValueOnce(pending.promise)
    const host = mount()
    const input = host.querySelector('textarea')!
    await fill(input, 'https://example.com/first')
    button(host, 'Submit URLs').click()
    await flush()
    await fill(input, 'https://example.com/newer')
    if (outcome === 'success')
      pending.resolve({ submissionReceipt: { _tag: 'queued' } })
    else
      pending.reject(new Error('submit unavailable'))
    await flush()
    expect(input.value).toBe('https://example.com/newer')
    expect(fixture.submit.mock.calls[0]![0].body.urls).toEqual(['https://example.com/first'])
    expect(button(host, 'Submit URLs').disabled).toBe(false)
  })

  it('deduplicates URL lines and retains a batch key after a network failure', async () => {
    fixture.submit.mockRejectedValueOnce(new Error('network unavailable'))
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://example.com/new\nhttps://example.com/new\nhttps://example.com/changed')
    button(host, 'Submit URLs').click()
    await flush()
    expect(host.textContent).toContain('IndexNow could not respond. Retry the action.')
    button(host, 'Submit URLs').click()
    await flush()
    const first = fixture.submit.mock.calls[0]![0]
    const second = fixture.submit.mock.calls[1]![0]
    expect(first.params).toEqual({ siteId: 's_engine' })
    expect(first.body.urls).toEqual(['https://example.com/new', 'https://example.com/changed'])
    expect(second.body.idempotencyKey).toBe(first.body.idempotencyKey)
    expect(fixture.refresh).toHaveBeenCalledOnce()
    await fill(host.querySelector('textarea')!, 'https://example.com/other')
    button(host, 'Submit URLs').click()
    await flush()
    expect(fixture.submit.mock.calls[2]![0].body.idempotencyKey).not.toBe(first.body.idempotencyKey)
  })

  it('blocks submission while setup edits differ from the verified key', async () => {
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://example.com/new')
    expect(button(host, 'Submit URLs').disabled).toBe(false)
    button(host, 'Change key').click()
    await nextTick()
    await fill(host.querySelector('input')!, 'newkey12')
    expect(button(host, 'Submit URLs').disabled).toBe(true)
  })

  it('requires explicit confirmation before submitting URLs on a staging host', async () => {
    connectionData.value = { _tag: 'connected', host: 'staging.example.com', keyLocation: 'https://staging.example.com/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' }
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://staging.example.com/new')
    expect(host.textContent).toContain('This looks like a staging or preview URL')
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    expect(automaticSwitch(host).disabled).toBe(true)
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    expect(button(host, 'Submit URLs').disabled).toBe(false)
    expect(automaticSwitch(host).disabled).toBe(false)
  })

  it('submits from a lone free-host Site without a preview confirmation', async () => {
    connectionData.value = { _tag: 'connected', host: 'demo-app.github.io', keyLocation: 'https://demo-app.github.io/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' }
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://demo-app.github.io/new')
    expect(host.querySelector('[data-testid="indexnow-preview-risk"]')).toBeNull()
    expect(button(host, 'Submit URLs').disabled).toBe(false)
  })

  it('asks for confirmation on a free-host mirror of a custom domain in the Team', async () => {
    teamSiteUrls.value = ['sc-domain:demo-app.com', 'https://demo-app.github.io/']
    connectionData.value = { _tag: 'connected', host: 'demo-app.github.io', keyLocation: 'https://demo-app.github.io/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' }
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://demo-app.github.io/new')
    expect(host.querySelector('[data-testid="indexnow-preview-risk"]')).not.toBeNull()
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    expect(automaticSwitch(host).disabled).toBe(true)
  })

  it('asks for confirmation on a free host while the owning Team roster is unknown', async () => {
    teamSiteUrls.value = null
    connectionData.value = { _tag: 'connected', host: 'demo-app.github.io', keyLocation: 'https://demo-app.github.io/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' }
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://demo-app.github.io/new')
    expect(host.querySelector('[data-testid="indexnow-preview-risk"]')).not.toBeNull()
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    expect(automaticSwitch(host).disabled).toBe(true)
  })

  it('keeps automatic sending off on key verify for a staging host, while still allowing turning it off when already on', async () => {
    connectionData.value = { _tag: 'verification-required', host: 'staging.example.com', keyLocation: 'https://staging.example.com/abc12345.txt', reason: null }
    fixture.verify.mockResolvedValueOnce({ _tag: 'connected', host: 'staging.example.com', keyLocation: 'https://staging.example.com/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z' })
    const host = mount()
    button(host, 'Verify key').click()
    await flush()
    expect(fixture.update).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Key verified. Automatic sending stayed off because this looks like a staging or preview URL.')
    expect(automaticSwitch(host).checked).toBe(false)
    expect(automaticSwitch(host).disabled).toBe(true)

    connectionData.value = { _tag: 'connected', host: 'staging.example.com', keyLocation: 'https://staging.example.com/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z', automaticSending: { _tag: 'on', since: '2026-11-17T12:00:00.000Z', lastCheck: null } }
    await nextTick()
    expect(automaticSwitch(host).checked).toBe(true)
    expect(automaticSwitch(host).disabled).toBe(false)
    automaticSwitch(host).click()
    await flush()
    expect(fixture.update).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { automaticSending: 'off' } }, true)
  })

  it('rejects malformed keys and URLs before contacting the engine', async () => {
    const host = mount()
    button(host, 'Change key').click()
    await nextTick()
    await fill(host.querySelector('input')!, 'bad')
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Use 8 to 128 letters, numbers, or hyphens for the key.')
    button(host, 'Cancel').click()
    await nextTick()
    await fill(host.querySelector('textarea')!, '/relative-path')
    button(host, 'Submit URLs').click()
    await flush()
    expect(fixture.submit).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Each URL must include its full address. Check the URLs before submitting.')
  })

  // A Site has two ids. The engine id addresses gscdump; only the app id builds a route.
  it('links back to Submissions by the app Site id', () => {
    const host = mount()
    const links = [...host.querySelectorAll('a')]
      .filter(link => link.getAttribute('href')?.startsWith('/pro/'))
      .map(link => [link.textContent?.trim(), link.getAttribute('href')])
    expect(links).toEqual([
      ['All Submissions', '/pro/dashboard/sites/kv1109/indexing/submissions'],
    ])
  })

  it('shows a failed setup read and lets the reader retry it', () => {
    connectionError.value = new Error('engine unavailable')
    const host = mount()
    expect(host.textContent).toContain('IndexNow setup could not load.')
    button(host, 'Retry loading').click()
    expect(fixture.refreshConnection).toHaveBeenCalledOnce()
  })

  it('shows empty receipt guidance and allows receipt refresh', () => {
    const host = mount()
    expect(host.textContent).toContain('No submission receipts yet')
    button(host, 'Refresh receipts').click()
    expect(fixture.refresh).toHaveBeenCalledOnce()
  })

  it('asks for key verification when no receipt exists and the key is not verified', () => {
    connectionData.value = { _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/abc12345.txt', reason: null }
    const host = mount()
    expect(host.textContent).toContain('Verify your key, then submit your new or changed URLs.')
  })

  it('offers automatic sending or manual submission when the key is verified and automatic sending is off', () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z', automaticSending: { _tag: 'off' } }
    const host = mount()
    expect(host.textContent).toContain('No submission receipts yet')
    expect(host.textContent).toContain('Turn on automatic sending, or submit URLs above.')
    expect(host.textContent).not.toContain('Verify your key, then submit')
  })

  it('says when receipts appear when the key is verified and automatic sending is on', () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/abc12345.txt', verifiedAt: '2026-09-30T12:00:00.000Z', automaticSending: { _tag: 'on', since: '2026-11-17T12:00:00.000Z', lastCheck: null } }
    const host = mount()
    expect(host.textContent).toContain('Receipts appear after a sitemap update finds changed URLs, or after you submit URLs above.')
    expect(host.textContent).not.toContain('Verify your key, then submit')
  })

  it('refreshes verification after a delivery rejects the key', async () => {
    fixture.refreshConnection.mockImplementation(async () => {
      connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: 'invalid-key' }
    })
    const host = mount()
    await fill(host.querySelector('textarea')!, 'https://example.com/new')
    expect(button(host, 'Submit URLs').disabled).toBe(false)
    button(host, 'Refresh receipts').click()
    await flush()
    expect(fixture.refresh).toHaveBeenCalledOnce()
    expect(fixture.refreshConnection).toHaveBeenCalledOnce()
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    expect(host.textContent).toContain('IndexNow rejected the key.')
  })

  it('keeps setup and submission disabled for a read-only Team role', async () => {
    fixture.canWrite = false
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    const host = mount()
    await fill(host.querySelector('input')!, 'newkey12')
    await fill(host.querySelector('textarea')!, 'https://example.com/new')
    expect(button(host, 'Save key').disabled).toBe(true)
    expect(button(host, 'Submit URLs').disabled).toBe(true)
    expect(host.textContent).toContain('Your Team role allows viewing only.')

    connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: null }
    await nextTick()
    expect(button(host, 'Verify key').disabled).toBe(true)
  })

  it('explains verification failure codes with a corrective action', () => {
    connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: 'key-file-mismatch' }
    const host = mount()
    expect(host.textContent).toContain('The key file does not match your saved key')
    expect(host.textContent).toContain('Replace its contents, then verify again.')
    expect(host.textContent).not.toContain('key-file-mismatch')
  })

  it('warns upfront and hides impossible key-file setup when the host is on Blogger blogspot.com', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'demo.blogspot.com' }
    const host = mount()
    await nextTick()
    expect(host.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Blogger')
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    expect(host.textContent).not.toContain('Download key file')
    expect(host.textContent).not.toContain('Coding agent')
    expect(host.textContent).not.toContain('Save key')
    expect(host.textContent).not.toContain('Submit URLs')
    expect(host.textContent).toContain('Bing Webmaster Tools')
    expect([...host.querySelectorAll('a')].some(link => link.getAttribute('href') === '/pro/dashboard/sites/kv1109/indexing/sitemaps')).toBe(true)
  })

  it('warns upfront and hides impossible key-file setup when the host is on hosted WordPress.com', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'demo.wordpress.com' }
    const host = mount()
    await nextTick()
    expect(host.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('WordPress.com')
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    expect(host.textContent).not.toContain('Download key file')
    expect(host.textContent).not.toContain('Save key')
    expect(host.textContent).toContain('Bing Webmaster Tools')
    expect([...host.querySelectorAll('a')].some(link => link.getAttribute('href') === '/pro/dashboard/sites/kv1109/indexing/sitemaps')).toBe(true)
  })

  it('warns upfront for Canva Websites and Wix hosts with platform-specific alternatives', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'demo.my.canva.site' }
    const canvaHost = mount()
    await nextTick()
    expect(canvaHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Canva')
    expect(canvaHost.textContent).toContain('Bing Webmaster Tools')
    expect(canvaHost.textContent).not.toContain('Save key')

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'demo.wixsite.com' }
    const wixSubdomainHost = mount()
    await nextTick()
    expect(wixSubdomainHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Wix')
    expect(wixSubdomainHost.textContent).toContain('built-in IndexNow')
    expect(wixSubdomainHost.textContent).not.toContain('Save key')

    // Advisory HTTP probe warnings on custom domains keep the setup form accessible in case root redirects elsewhere.
    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'custom-wix.example' }
    fixture.hostHint = { _tag: 'unsupported', platform: 'wix' }
    const wixCustomHost = mount()
    await flush()
    expect(wixCustomHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Wix')
    expect(wixCustomHost.textContent).toContain('built-in IndexNow')
    expect(wixCustomHost.textContent).toContain('Save key')
  })

  it('warns upfront and hides key generation for Squarespace and Shopify subdomains', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'site-example.squarespace.com' }
    const squarespaceHost = mount()
    await nextTick()
    expect(squarespaceHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Squarespace')
    expect(squarespaceHost.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    expect(squarespaceHost.textContent).not.toContain('Download key file')
    expect(squarespaceHost.textContent).not.toContain('Save key')
    expect(squarespaceHost.textContent).not.toContain('Submit URLs')
    expect(squarespaceHost.textContent).toContain('Bing Webmaster Tools')

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'shop-example.myshopify.com' }
    const shopifyHost = mount()
    await nextTick()
    expect(shopifyHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Shopify')
    expect(shopifyHost.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    expect(shopifyHost.textContent).not.toContain('Download key file')
    expect(shopifyHost.textContent).not.toContain('Save key')
    expect(shopifyHost.textContent).not.toContain('Submit URLs')
    expect(shopifyHost.textContent).toContain('Bing Webmaster Tools')
  })

  it('shows advisory custom-domain notices for Shopify and Squarespace while keeping setup accessible', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.com' }
    fixture.hostHint = { _tag: 'unsupported', platform: 'shopify' }
    const shopifyCustomHost = mount()
    await flush()
    expect(shopifyCustomHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Shopify')
    expect(shopifyCustomHost.textContent).toContain('Save key')

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.com' }
    fixture.hostHint = { _tag: 'unsupported', platform: 'squarespace' }
    const squarespaceCustomHost = mount()
    await flush()
    expect(squarespaceCustomHost.querySelector('[data-testid="indexnow-unsupported-host"]')?.textContent).toContain('Squarespace')
    expect(squarespaceCustomHost.textContent).toContain('Save key')
  })

  it('defaults Lovable hosts to a one-paste chat-builder prompt without curl and offers it for any site', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'demo-app.lovable.app' }
    const lovableHost = mount()
    await nextTick()
    // A Lovable draft is a preview host, so the confirmation checkbox comes first.
    expect(lovableHost.querySelector('[data-testid="indexnow-preview-risk"]')).not.toBeNull()
    const key = lovableHost.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!.value
    const chatPrompt = lovableHost.querySelector('[data-testid="indexnow-chat-builder-prompt"]')?.textContent ?? ''
    expect(chatPrompt).toContain(`public/${key}.txt`)
    expect(chatPrompt.toLowerCase()).not.toContain('curl')

    apps.pop()!.unmount()
    document.body.innerHTML = ''
    connectionData.value = { _tag: 'disconnected', host: 'example.com' }
    const customHost = mount()
    await nextTick()
    button(customHost, 'Lovable / Bolt / v0').click()
    await nextTick()
    const customPrompt = customHost.querySelector('[data-testid="indexnow-chat-builder-prompt"]')?.textContent ?? ''
    expect(customPrompt).toContain('public/')
    expect(customPrompt.toLowerCase()).not.toContain('curl')
  })

  it('shows a concise WordPress plugin note when AIOSEO, Rank Math, or Yoast is detected', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'wp-demo.example' }
    fixture.hostHint = { _tag: 'wordpress', plugin: 'rank-math', existingKeyLocation: null }
    const host = mount()
    await flush()
    const notice = host.querySelector('[data-testid="indexnow-wordpress-notice"]')
    expect(notice?.textContent).toContain('Rank Math')
    expect(notice?.textContent).toContain('existing')
  })

  it('preselects the WordPress platform from the host probe, with plugin steps and a paste action', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: 'rank-math', existingKeyLocation: null }
    const host = mount()
    await flush()
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('WordPress')
    const recipe = host.querySelector('[data-testid="indexnow-wordpress-recipe"]')
    expect(recipe?.textContent).toContain('official IndexNow plugin')
    expect(recipe?.textContent).toContain('Rank Math')
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    // The Rank Math note from the host probe stays above the platforms.
    expect(host.querySelector('[data-testid="indexnow-wordpress-notice"]')?.textContent).toContain('Rank Math')
    expect(button(host, 'Paste plugin key')).toBeDefined()
  })

  it('names the saved key location in How it works, and the key placeholder before a key is saved', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const before = mount()
    await flush()
    expect(before.querySelector('[data-testid="indexnow-rail-key-location"]')?.textContent?.trim()).toBe('studio-example.de/<key>.txt')

    connectionData.value = { _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/keys/a1b2c3d4e5f6.txt', reason: null }
    const after = mount()
    await flush()
    const rail = after.querySelector('[data-testid="indexnow-rail-key-location"]')
    expect(rail?.textContent?.trim()).toBe('studio-example.de/keys/a1b2c3d4e5f6.txt')
    expect(rail?.getAttribute('title')).toBe('https://studio-example.de/keys/a1b2c3d4e5f6.txt')
  })

  it('preselects WordPress for a WordPress Site with no SEO plugin', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('WordPress')
    expect(host.querySelector('[data-testid="indexnow-wordpress-recipe"]')?.textContent).toContain('official IndexNow plugin')
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
    // No plugin was found, so no plugin note: the steps already say what to install.
    expect(host.querySelector('[data-testid="indexnow-wordpress-notice"]')).toBeNull()
    expect(host.textContent).not.toContain('undefined')
    expect(button(host, 'Paste plugin key')).toBeDefined()
  })

  it('drops the key file steps on the WordPress platform, because the plugin publishes the key file', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    expect(host.textContent).toContain('Your WordPress plugin publishes the key file. Paste the plugin key below, then save and verify it.')
    expect(host.textContent).not.toContain('Host a one-line text file')
    expect(host.textContent).not.toContain('Your generated key file')
    expect(host.textContent).not.toContain('Download key file')
    expect(host.textContent).not.toContain('Regenerate')
    expect(host.textContent).not.toContain('Once deployed')
    const rail = host.querySelector('[data-testid="indexnow-flow-preview"]')
    expect(rail?.textContent).toContain('Once your plugin key verifies, Request Indexing turns on automatic sending for sitemap updates.')
    expect(rail?.textContent).not.toContain('key file verifies')

    // The generated key never reached the plugin, so Save waits for the
    // plugin's key.
    expect(button(host, 'Save key').disabled).toBe(true)
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).not.toHaveBeenCalled()

    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey12')
    expect(button(host, 'Save key').disabled).toBe(false)
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { key: 'pluginkey12' } }, true)
    expect(host.textContent).toContain('Key saved. Your plugin publishes the key file, so verify it now.')
    expect(host.textContent).toContain('Your plugin publishes the key file at this URL. Verify it here.')
    expect(host.textContent).not.toContain('Publish the key file')
    expect(host.textContent).not.toContain('Publish a UTF-8 text file')
    // The plugin serves the file, so no download, deploy prompt, or prompt preview.
    expect(host.textContent).not.toContain('Download key file')
    expect(host.textContent).not.toContain('Copy agent prompt')
    expect(host.textContent).not.toContain('Preview agent prompt')
    expect(button(host, 'Verify key')).toBeDefined()
  })

  it('asks for the plugin key on WordPress, with no key to generate and a reason Save waits', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    expect(button(host, 'Generate key')).toBeUndefined()
    expect(button(host, 'Regenerate')).toBeUndefined()
    expect(button(host, 'Plugin key')).toBeDefined()
    expect(host.textContent).not.toContain('Already have a key or custom file URL?')
    expect(host.textContent).not.toContain('Generate a key if you do not have one.')
    expect(button(host, 'Save key').disabled).toBe(true)
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')

    await fill(host.querySelector('input')!, 'pluginkey12')
    expect(button(host, 'Save key').disabled).toBe(false)
    expect(host.textContent).not.toContain('Paste the key from your IndexNow plugin to save it.')

    // Another platform brings the generated key back.
    button(host, 'Add file yourself').click()
    await nextTick()
    expect(button(host, 'Generate key')).toBeDefined()
    expect(host.textContent).toContain('Already have a key or custom file URL?')
  })

  it('holds Generate key and Save in the verified key editor until the platform check answers WordPress', async () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    const hint = Promise.withResolvers<{ hint: Record<string, unknown> }>()
    vi.mocked(globalThis.$fetch).mockImplementationOnce((() => hint.promise) as never)
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(host.textContent).toContain('Checking which platform builds this Site…')
    expect(button(host, 'Generate key').disabled).toBe(true)
    await fill(host.querySelector('input')!, 'generated12')
    expect(button(host, 'Save key').disabled).toBe(true)

    hint.resolve({ hint: { _tag: 'wordpress', plugin: null, existingKeyLocation: null } })
    await flush()
    expect(host.textContent).not.toContain('Checking which platform builds this Site…')
    expect(button(host, 'Generate key')).toBeUndefined()
    // The reader typed that key, so it counts as the plugin key.
    expect(button(host, 'Save key').disabled).toBe(false)
  })

  it('asks for the plugin key once the platform check answers WordPress in the verified key editor', async () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    const hint = Promise.withResolvers<{ hint: Record<string, unknown> }>()
    vi.mocked(globalThis.$fetch).mockImplementationOnce((() => hint.promise) as never)
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    const opened = host.querySelector('input')!.value
    button(host, 'Generate key').click()
    await nextTick()
    expect(host.querySelector('input')!.value).toBe(opened)
    hint.resolve({ hint: { _tag: 'wordpress', plugin: null, existingKeyLocation: null } })
    await flush()
    expect(button(host, 'Save key').disabled).toBe(true)
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')
  })

  it('offers no key file or Regenerate in the verified key editor while the platform check runs', async () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    vi.mocked(globalThis.$fetch).mockImplementationOnce((() => new Promise(() => {})) as never)
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    await fill(host.querySelector('input')!, 'typedkey12')
    expect(host.textContent).toContain('Checking which platform builds this Site…')
    expect(button(host, 'Regenerate')).toBeUndefined()
    expect(host.textContent).not.toContain('Download key file')
  })

  it('lets the platform check decide in the verified key editor, over a platform chosen during setup', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    button(host, 'Coding agent').click()
    await nextTick()

    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(button(host, 'Generate key')).toBeUndefined()
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')
  })

  it('keeps a WordPress choice from setup in the verified key editor when the platform check finds nothing', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    button(host, 'WordPress').click()
    await nextTick()
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(button(host, 'Generate key')).toBeUndefined()
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')
  })

  it('carries the WordPress platform from the verified key editor through the save', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    button(host, 'Coding agent').click()
    await nextTick()
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    await flush()
    button(host, 'Change key').click()
    await flush()
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey34.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey34')
    button(host, 'Save key').click()
    await flush()
    expect(host.textContent).toContain('Your plugin publishes the key file at this URL. Verify it here.')
    expect(host.textContent).not.toContain('Publish a UTF-8 text file')
  })

  it('applies a WordPress hint read before verification in the verified key editor', async () => {
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    // A platform chosen during setup, then the key verifies with the hint already read.
    button(host, 'Coding agent').click()
    await nextTick()
    connectionData.value = { _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', reason: null }
    await flush()
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(button(host, 'Generate key')).toBeUndefined()
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')
  })

  // Nuxt page transitions need a page with one root element.
  it('renders one root element', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    mount()
    await flush()
    // A fragment root starts with an empty text anchor, never an element.
    const root = apps.at(-1)!._instance!.subTree
    expect(root.el?.nodeType).toBe(Node.ELEMENT_NODE)
  })

  it('holds the platform choice while a key saves', async () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    const save = Promise.withResolvers<unknown>()
    fixture.configure.mockReturnValueOnce(save.promise)
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    button(host, 'Save key').click()
    await nextTick()
    expect([...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].every(radio => radio.disabled)).toBe(true)
    save.resolve({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/newkey1234.txt', reason: null })
    await flush()
  })

  describe('key file steps for the key location', () => {
    const verified = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    async function openEditor(where: 'setup' | 'Change key') {
      connectionData.value = where === 'setup' ? { _tag: 'disconnected', host: 'studio-example.de' } : { ...verified }
      const host = mount()
      await flush()
      if (where === 'Change key') {
        button(host, 'Change key').click()
        await flush()
      }
      const [keyInput, locationInput] = [...host.querySelectorAll('input')]
      return { host, key: keyInput!.value, locationInput: locationInput! }
    }
    const manualChoice = (host: HTMLElement) => [...host.querySelectorAll('[role="radio"]')].find(radio => radio.textContent?.includes('Add file yourself'))!.textContent!.replace(/\s+/g, ' ')

    it.each(['setup', 'Change key'] as const)('names a root key file in the public folder in %s', async (where) => {
      const { host, key } = await openEditor(where)
      button(host, 'Add file yourself').click()
      await nextTick()
      expect(manualChoice(host)).toContain(`Drop public/${key.slice(0, 8)}….txt in your repo and deploy.`)
      expect(host.textContent).toContain(`public/${key}.txt`)
      expect(host.textContent).toContain('Publish the file at your site root so HTTPS returns only the key.')
    })

    it.each(['setup', 'Change key'] as const)('keeps the folders of a key location in a subdirectory in %s', async (where) => {
      const { host, key, locationInput } = await openEditor(where)
      await fill(locationInput, `https://studio-example.de/keys/${key}.txt`)
      button(host, 'Add file yourself').click()
      await nextTick()
      expect(manualChoice(host)).toContain(`Drop public/keys/${key.slice(0, 8)}….txt in your repo and deploy.`)
      expect(host.textContent).toContain(`public/keys/${key}.txt`)
      expect(host.textContent).toContain('Publish the file in that folder so HTTPS returns only the key.')
      expect(host.textContent).not.toContain('at your site root')
      if (where === 'setup')
        expect(host.textContent).toContain(`Host a one-line text file at https://studio-example.de/keys/${key}.txt, then save and verify it here.`)
    })

    // The key location accepts no query string, so a folder name no static
    // file can carry (here `ke?ys`) is the route case on the page.
    it.each(['setup', 'Change key'] as const)('asks for a route when no static file can serve the key location in %s', async (where) => {
      const { host, key, locationInput } = await openEditor(where)
      await fill(locationInput, `https://studio-example.de/ke%3Fys/${key}.txt`)
      button(host, 'Add file yourself').click()
      await nextTick()
      expect(manualChoice(host)).toContain(`Add a route that serves the key as plain text at /ke%3Fys/${key}.txt.`)
      expect(manualChoice(host)).not.toContain('public/')
      expect(host.textContent).toContain('Serve this exact key as UTF-8 plain text at that URL.')

      button(host, 'Coding agent').click()
      await nextTick()
      expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')?.textContent).toContain(`Add a route that serves this key as UTF-8 plain text (Content-Type: text/plain; charset=utf-8) at /ke%3Fys/${key}.txt.`)
    })

    it('drops the hosting lead once the key is saved, so it never names another location', async () => {
      connectionData.value = { _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/keys/abc12345.txt', reason: null }
      const host = mount()
      await flush()
      expect(host.textContent).not.toContain('Host a one-line text file')
      expect(host.textContent).toContain('https://studio-example.de/keys/abc12345.txt')
    })

    it('gives the coding agent the subdirectory path in Change key', async () => {
      const { host, key, locationInput } = await openEditor('Change key')
      await fill(locationInput, `https://studio-example.de/keys/${key}.txt`)
      button(host, 'Coding agent').click()
      await nextTick()
      expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')?.textContent).toContain(`save it at public/keys/${key}.txt`)
    })
  })

  describe('platform choice in the verified key editor', () => {
    const verified = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    const checked = (host: HTMLElement) => host.querySelector('[role="radio"][aria-checked="true"]')?.querySelector('.text-sm')?.textContent?.trim()

    it('preselects WordPress for a WordPress Site, and switches to a self-hosted key file and back', async () => {
      fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
      connectionData.value = { ...verified }
      const host = mount()
      await flush()
      button(host, 'Change key').click()
      await flush()
      expect(host.textContent).toContain('Where do you build this Site?')
      expect(checked(host)).toBe('WordPress')
      expect(host.querySelector('[data-testid="indexnow-wordpress-recipe"]')).not.toBeNull()
      expect(button(host, 'Generate key')).toBeUndefined()

      button(host, 'Add file yourself').click()
      await nextTick()
      expect(checked(host)).toBe('Add file yourself')
      expect(button(host, 'Generate key')).toBeDefined()
      expect(host.textContent).toContain('Your generated key file')
      expect(host.textContent).toContain('Download key file')
      expect(host.textContent).toContain('Once deployed, save the key to verify it is live.')
      expect(button(host, 'Save key').disabled).toBe(false)

      button(host, 'WordPress').click()
      await nextTick()
      expect(button(host, 'Generate key')).toBeUndefined()
      expect(host.textContent).not.toContain('Your generated key file')
      expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')
      expect(button(host, 'Save key').disabled).toBe(true)
    })

    it('preselects Add file yourself for a Site that is not on WordPress, with Coding agent selectable', async () => {
      connectionData.value = { ...verified }
      const host = mount()
      await flush()
      button(host, 'Change key').click()
      await flush()
      expect(checked(host)).toBe('Add file yourself')
      const key = host.querySelector('input')!.value
      expect(indexNowKeyV1Schema.safeParse(key).success).toBe(true)
      expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).toBeNull()
      expect(host.textContent).toContain(`public/${key}.txt`)

      button(host, 'Coding agent').click()
      await nextTick()
      expect(checked(host)).toBe('Coding agent')
      expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')?.textContent).toContain(key)
    })

    it('keeps the reader\'s platform when the platform check answers late, and through the save', async () => {
      connectionData.value = { ...verified }
      const hint = Promise.withResolvers<{ hint: Record<string, unknown> }>()
      vi.mocked(globalThis.$fetch).mockImplementationOnce((() => hint.promise) as never)
      const host = mount()
      await flush()
      button(host, 'Change key').click()
      await flush()
      expect(host.textContent).toContain('Checking which platform builds this Site…')
      button(host, 'Add file yourself').click()
      await nextTick()
      // The reader decided, so the editor no longer waits for the check.
      expect(host.textContent).not.toContain('Checking which platform builds this Site…')
      expect(button(host, 'Generate key').disabled).toBe(false)

      hint.resolve({ hint: { _tag: 'wordpress', plugin: null, existingKeyLocation: null } })
      await flush()
      expect(checked(host)).toBe('Add file yourself')
      expect(button(host, 'Generate key')).toBeDefined()

      const key = host.querySelector('input')!.value
      fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: `https://studio-example.de/${key}.txt`, reason: null })
      button(host, 'Save key').click()
      await flush()
      expect(host.textContent).toContain('Key saved. Publish the key file, then verify it.')
      expect(host.textContent).toContain('Publish a UTF-8 text file containing only your key at this URL, then verify it.')
    })

    it('moves through the platforms with the arrow keys in the verified key editor', async () => {
      connectionData.value = { ...verified }
      const host = mount()
      await flush()
      button(host, 'Change key').click()
      await flush()
      const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      expect(radios().map(radio => radio.tabIndex)).toEqual([-1, -1, -1, 0])
      radios()[3]!.focus()
      radios()[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await nextTick()
      expect(checked(host)).toBe('Coding agent')
      expect(document.activeElement).toBe(radios()[0])
      expect(radios().map(radio => radio.tabIndex)).toEqual([0, -1, -1, -1])
    })
  })

  it('releases the verified key editor when the platform check fails', async () => {
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    vi.mocked(globalThis.$fetch).mockImplementationOnce((() => Promise.reject(new Error('probe failed'))) as never)
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(host.textContent).not.toContain('Checking which platform builds this Site…')
    expect(button(host, 'Generate key').disabled).toBe(false)
    await fill(host.querySelector('input')!, 'newkey1234')
    expect(button(host, 'Save key').disabled).toBe(false)
  })

  it('asks for the plugin key when a verified WordPress Site changes its key', async () => {
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    connectionData.value = { _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' }
    const host = mount()
    await flush()
    button(host, 'Change key').click()
    await flush()
    expect(globalThis.$fetch).toHaveBeenCalledWith('/api/pro/sites/kv1109/indexnow-host-hints', expect.anything())
    expect(button(host, 'Generate key')).toBeUndefined()
    expect(host.textContent).not.toContain('Download key file')
    expect(host.textContent).not.toContain('Once deployed')
    expect(button(host, 'Save key').disabled).toBe(true)
    expect(host.textContent).toContain('Paste the key from your IndexNow plugin to save it.')

    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey34.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey34')
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).toHaveBeenLastCalledWith({ params: { siteId: 's_engine' }, body: { key: 'pluginkey34' } }, true)
    expect(host.textContent).toContain('Key saved. Your plugin publishes the key file, so verify it now.')
  })

  it('keeps the WordPress lines while the platform probe answers again after a save', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    // The second probe never answers, so only the first one's hint can hold.
    vi.mocked(globalThis.$fetch).mockImplementationOnce((() => new Promise(() => {})) as never)
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey12')
    button(host, 'Save key').click()
    await flush()
    expect(host.textContent).toContain('Your plugin publishes the key file at this URL. Verify it here.')
    expect(host.textContent).not.toContain('Publish a UTF-8 text file')
    expect(host.textContent).not.toContain('Download key file')
  })

  it('saves a new plugin key from the verified key editor on WordPress', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    button(host, 'WordPress').click()
    await nextTick()
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey12')
    button(host, 'Save key').click()
    await flush()
    fixture.verify.mockResolvedValueOnce({ _tag: 'connected', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey12.txt', verifiedAt: '2026-12-10T12:00:00.000Z' })
    button(host, 'Verify key').click()
    await flush()

    button(host, 'Change key').click()
    await nextTick()
    fixture.configure.mockResolvedValueOnce({ _tag: 'verification-required', host: 'studio-example.de', keyLocation: 'https://studio-example.de/pluginkey34.txt', reason: null })
    await fill(host.querySelector('input')!, 'pluginkey34')
    expect(button(host, 'Save key').disabled).toBe(false)
    button(host, 'Save key').click()
    await flush()
    expect(fixture.configure).toHaveBeenLastCalledWith({ params: { siteId: 's_engine' }, body: { key: 'pluginkey34' } }, true)
  })

  it('keeps the key file steps on every other platform', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    button(host, 'Add file yourself').click()
    await nextTick()
    expect(host.textContent).toContain('Host a one-line text file')
    expect(host.textContent).toContain('Download key file')
    expect(host.textContent).toContain('Once deployed, save the key to verify it is live.')
    expect(host.querySelector('[data-testid="indexnow-flow-preview"]')?.textContent).toContain('Once your key file verifies')
  })

  it('focuses and selects the key field when Paste plugin key opens it', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    fixture.hostHint = { _tag: 'wordpress', plugin: null, existingKeyLocation: null }
    const host = mount()
    await flush()
    const keyInput = host.querySelector('input')!
    // Chromium keeps a just-opened <details> body out of focus for a frame or
    // two, while its content-visibility transition starts. Model that delay.
    let opened = false
    keyInput.checkVisibility = () => opened
    const focus = keyInput.focus.bind(keyInput)
    keyInput.focus = (options?: FocusOptions) => opened ? focus(options) : undefined
    button(host, 'Paste plugin key').click()
    await nextTick()
    await nextTick()
    opened = true
    for (let frame = 0; frame < 3; frame++)
      await new Promise(resolve => requestAnimationFrame(resolve))
    expect(document.activeElement).toBe(keyInput)
    expect(keyInput.value).not.toBe('')
    expect([keyInput.selectionStart, keyInput.selectionEnd]).toEqual([0, keyInput.value.length])
  })

  it('moves through the platforms with the arrow keys, Home, and End, with one tab stop', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    const checked = () => radios().find(radio => radio.getAttribute('aria-checked') === 'true')!
    async function press(key: string) {
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await nextTick()
    }
    expect(radios().map(radio => radio.tabIndex)).toEqual([-1, -1, -1, 0])
    radios()[3]!.focus()

    const visited: string[] = []
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowRight', 'End', 'Home']) {
      await press(key)
      expect(document.activeElement).toBe(checked())
      visited.push(checked().querySelector('.text-sm')!.textContent!.trim())
    }
    expect(visited).toEqual(['Coding agent', 'Lovable / Bolt / v0', 'Coding agent', 'Add file yourself', 'WordPress', 'Add file yourself', 'Add file yourself', 'Coding agent'])
    expect(radios().map(radio => radio.tabIndex)).toEqual([0, -1, -1, -1])
    await press('ArrowRight')
    expect(radios().map(radio => radio.tabIndex)).toEqual([-1, 0, -1, -1])
  })

  it('shows the platform logos on every IndexNow setup choice, hidden from screen readers', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    const marks = (label: string) => {
      const radio = [...host.querySelectorAll('[role="radio"]')].find(el => el.textContent?.includes(label))
      return [...(radio?.querySelectorAll('[data-testid="indexnow-method-mark"]') ?? [])]
    }
    expect(marks('Coding agent').map(el => el.getAttribute('data-mark'))).toEqual(['Claude Code', 'Codex', 'Cursor'])
    expect(marks('Lovable / Bolt / v0').map(el => el.getAttribute('data-mark'))).toEqual(['Lovable', 'Bolt', 'v0'])
    expect(marks('WordPress').map(el => el.getAttribute('data-mark'))).toEqual(['WordPress'])
    expect(marks('Add file yourself').map(el => el.getAttribute('data-mark'))).toEqual(['Key file'])
    for (const mark of host.querySelectorAll('[data-testid="indexnow-method-mark"]'))
      expect(mark.getAttribute('aria-hidden')).toBe('true')
  })

  it('offers WordPress and Coding agent for any host and keeps Add file yourself as the default', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    const host = mount()
    await flush()
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Add file yourself')
    button(host, 'WordPress').click()
    await nextTick()
    expect(host.querySelector('[data-testid="indexnow-wordpress-recipe"]')?.textContent).toContain('official IndexNow plugin')
    button(host, 'Coding agent').click()
    await nextTick()
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')).not.toBeNull()
  })

  it('keeps the platform the reader chose when the host probe answers later', async () => {
    connectionData.value = { _tag: 'disconnected', host: 'studio-example.de' }
    // The host probe answers only after the reader chose a platform.
    let answerProbe!: (value: { hint: Record<string, unknown> }) => void
    vi.mocked(globalThis.$fetch).mockImplementationOnce(() => new Promise((resolve) => {
      answerProbe = resolve
    }) as never)
    const host = mount()
    await nextTick()
    button(host, 'Add file yourself').click()
    answerProbe({ hint: { _tag: 'wordpress', plugin: 'indexnow', existingKeyLocation: null } })
    await flush()
    expect(host.querySelector('[data-testid="indexnow-wordpress-notice"]')).not.toBeNull()
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Add file yourself')
    expect(host.querySelector('[data-testid="indexnow-wordpress-recipe"]')).toBeNull()
  })

  it('surfaces apex-to-www redirects with a one-click switch CTA and failure-aware prompt', async () => {
    connectionData.value = {
      _tag: 'verification-required',
      host: 'freebench.org',
      keyLocation: 'https://freebench.org/abc12345.txt',
      reason: 'key-file-redirected-www',
      diagnostic: { httpStatus: 308, redirectTo: 'https://www.freebench.org/abc12345.txt', contentType: 'text/plain' },
    }
    fixture.switchHost.mockResolvedValueOnce({
      _tag: 'connected',
      host: 'www.freebench.org',
      keyLocation: 'https://www.freebench.org/abc12345.txt',
      verifiedAt: '2026-09-30T12:00:00.000Z',
    })
    const host = mount()
    expect(host.textContent).toContain('This URL redirects to www.freebench.org')
    expect(host.textContent).toContain('HTTP 308 -> https://www.freebench.org/abc12345.txt')
    expect(host.querySelector('[data-testid="indexnow-agent-prompt"]')?.textContent).toContain('This URL redirects to www.freebench.org')

    button(host, 'Switch to www.freebench.org').click()
    await flush()
    expect(fixture.switchHost).toHaveBeenCalledWith(
      { params: { siteId: 's_engine' }, body: { host: 'www.freebench.org' } },
      true,
    )
    expect(fixture.configure).not.toHaveBeenCalled()
    expect(fixture.update).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { automaticSending: 'on' } }, true)
  })

  it('shows accepted receipts as notifications with their URL list', () => {
    receiptData.value.submissionReceipts = [{ id: 'in_1', _tag: 'accepted', urls: ['https://example.com/new'], createdAt: '2026-09-30T12:00:00.000Z', reason: null, retryAt: null }]
    const host = mount()
    expect(host.textContent).toContain('Notification accepted')
    expect(host.textContent).toContain('Search engines decide whether to index each URL.')
    expect(host.querySelector('details')?.textContent).toContain('https://example.com/new')
    expect(host.querySelector('li')?.textContent).not.toContain('Automatic')
  })

  it('marks a receipt that automatic sending created', () => {
    receiptData.value.submissionReceipts = [{ id: 'in_2', _tag: 'accepted', trigger: 'automatic', urls: ['https://example.com/changed'], createdAt: '2026-11-18T12:00:00.000Z', reason: null, retryAt: null }]
    const host = mount()
    const badges = [...host.querySelectorAll('li div')].map(node => node.textContent?.trim())
    expect(badges).toContain('Notification acceptedAutomatic')
  })

  describe('automatic sending', () => {
    it('reads a host without automatic sending as off', () => {
      const host = mount()
      expect(automaticSwitch(host).checked).toBe(false)
      expect(host.textContent).toContain('Automatic sending is off.')
    })

    it('turns on when a key becomes verified', async () => {
      connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: null }
      const host = mount()
      button(host, 'Verify key').click()
      await flush()
      expect(fixture.update).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { automaticSending: 'on' } }, true)
      expect(host.textContent).toContain('Key verified. Automatic sending is on.')
      expect(automaticSwitch(host).checked).toBe(true)
      expect(host.textContent).toContain('Automatic sending is on. No sitemap update has been checked yet.')
    })

    it('leaves the switch alone when it is already on', async () => {
      connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: null, automaticSending: { _tag: 'on', since: '2026-11-17T12:00:00.000Z', lastCheck: null } }
      fixture.verify.mockResolvedValueOnce({ ...fixture.connected, automaticSending: { _tag: 'on', since: '2026-11-17T12:00:00.000Z', lastCheck: null } })
      const host = mount()
      button(host, 'Verify key').click()
      await flush()
      expect(fixture.update).not.toHaveBeenCalled()
      expect(host.textContent).toContain('Key verified. You can submit URLs.')
    })

    it('keeps a reader\'s off switch when they verify a verified key again', async () => {
      const host = mount()
      button(host, 'Verify key').click()
      await flush()
      expect(fixture.update).not.toHaveBeenCalled()
      expect(automaticSwitch(host).checked).toBe(false)
    })

    it('keeps the verification when the switch could not turn on', async () => {
      connectionData.value = { _tag: 'verification-required', host: 'example.com', keyLocation: 'https://example.com/abc12345.txt', reason: null }
      fixture.update.mockRejectedValueOnce(new Error('not deployed'))
      const host = mount()
      await fill(host.querySelector('textarea')!, 'https://example.com/new')
      button(host, 'Verify key').click()
      await flush()
      expect(host.textContent).toContain('Key verified. Automatic sending did not turn on. Turn it on below.')
      expect(automaticSwitch(host).checked).toBe(false)
      expect(button(host, 'Submit URLs').disabled).toBe(false)
    })

    it('turns off from the switch and says so when the change fails', async () => {
      connectionData.value = { ...fixture.connected, automaticSending: { _tag: 'on', since: '2026-11-17T12:00:00.000Z', lastCheck: { checkedAt: '2026-11-18T12:00:00.000Z', changedUrls: 12, sentUrls: 12, completeness: { _tag: 'complete' } } } }
      const host = mount()
      expect(host.textContent).toContain('Last check Nov 18, 2026: 12 changed URLs found, 12 sent.')
      fixture.update.mockRejectedValueOnce(new Error('unavailable'))
      automaticSwitch(host).click()
      await flush()
      expect(host.textContent).toContain('Automatic sending did not change. Try the switch again.')
      expect(automaticSwitch(host).checked).toBe(true)
      automaticSwitch(host).click()
      await flush()
      expect(fixture.update).toHaveBeenLastCalledWith({ params: { siteId: 's_engine' }, body: { automaticSending: 'off' } }, true)
      expect(automaticSwitch(host).checked).toBe(false)
      expect(host.textContent).toContain('Automatic sending is off.')
    })

    it('keeps the switch disabled for a read-only Team role', () => {
      fixture.canWrite = false
      const host = mount()
      expect(automaticSwitch(host).disabled).toBe(true)
      expect(host.querySelector('[data-testid="indexnow-turn-on-automatic-sending"]')).toBeNull()
    })

    it('offers a one-click primary action to turn on automatic sending when verified and off', async () => {
      const host = mount()
      const cta = host.querySelector<HTMLButtonElement>('[data-testid="indexnow-turn-on-automatic-sending"]')!
      expect(cta).not.toBeNull()
      expect(cta.textContent?.trim()).toBe('Turn on automatic sending')
      cta.click()
      await flush()
      expect(fixture.update).toHaveBeenCalledWith({ params: { siteId: 's_engine' }, body: { automaticSending: 'on' } }, true)
      expect(automaticSwitch(host).checked).toBe(true)
      expect(host.querySelector('[data-testid="indexnow-turn-on-automatic-sending"]')).toBeNull()
    })

    it('warns that automatic sending is paused when key-file-blocked leaves automatic sending on', () => {
      connectionData.value = {
        _tag: 'verification-required',
        host: 'studio-example.com',
        keyLocation: 'https://studio-example.com/abc12345.txt',
        reason: 'key-file-blocked',
        diagnostic: { httpStatus: 403, redirectTo: null, contentType: 'text/html' },
        automaticSending: { _tag: 'on', since: '2026-12-01T12:00:00.000Z', lastCheck: null },
      }
      const host = mount()
      const pausedAlert = host.querySelector('[data-testid="indexnow-automatic-sending-paused"]')
      expect(pausedAlert).not.toBeNull()
      expect(pausedAlert?.textContent).toContain('Automatic sending is paused')
      expect(pausedAlert?.textContent).toContain('passes verification again')
      expect(pausedAlert?.textContent).toMatch(/firewall|WAF/i)
      expect(host.textContent).not.toContain('Automatic sending is on.')
      expect(host.querySelector('[data-testid="indexnow-flow-preview"]')?.textContent).toContain('Automatic sending is paused')
    })
  })
})
