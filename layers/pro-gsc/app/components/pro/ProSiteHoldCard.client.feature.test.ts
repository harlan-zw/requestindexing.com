import type { SiteHoldReason } from '@gscdump/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import ProSiteHoldCard from './ProSiteHoldCard.vue'

let billingFlag = false

Object.assign(globalThis, {
  useRuntimeConfig: () => ({
    public: {
      features: { bing: true, billing: billingFlag },
    },
  }),
})

const apps: ReturnType<typeof createApp>[] = []

function mountCard(hold: SiteHoldReason) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({
    render: () => h(ProSiteHoldCard, { hold, siteId: 's_demo' }),
  })
  app.component('UIcon', defineComponent({ setup: () => () => h('span') }))
  app.component('UBadge', defineComponent({ props: ['label'], setup: props => () => h('span', props.label) }))
  app.component('UButton', defineComponent({
    props: ['label', 'to'],
    setup: (props, { attrs }) => () => props.to
      ? h('a', { ...attrs, href: props.to }, props.label)
      : h('button', { ...attrs, type: 'button' }, props.label),
  }))
  app.mount(host)
  apps.push(app)
  return host
}

beforeEach(() => {
  billingFlag = false
})

afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('site hold card billing upgrade path', () => {
  it.each(['size_limit', 'sitemap_limit'] as const)('hides the billing CTA for %s when billing is disabled', (hold) => {
    const host = mountCard(hold)
    expect(host.querySelector('[data-testid="site-hold-upgrade-btn"]')).toBeNull()
  })

  it.each(['size_limit', 'sitemap_limit'] as const)('links to Billing for %s when billing is enabled', (hold) => {
    billingFlag = true
    const host = mountCard(hold)
    const link = host.querySelector('[data-testid="site-hold-upgrade-btn"]') as HTMLAnchorElement | null
    expect(link?.getAttribute('href')).toBe('/pro/dashboard/settings/billing?source=held-site')
  })

  it.each(['size_unknown', 'size_pending'] as const)('keeps measurement hold %s free of a billing CTA even when billing is enabled', (hold) => {
    billingFlag = true
    const host = mountCard(hold)
    expect(host.querySelector('[data-testid="site-hold-upgrade-btn"]')).toBeNull()
  })
})
