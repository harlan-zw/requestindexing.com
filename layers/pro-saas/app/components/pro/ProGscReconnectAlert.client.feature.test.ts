import { afterEach, describe, expect, it } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import ProGscReconnectAlert from './ProGscReconnectAlert.vue'

const apps: ReturnType<typeof createApp>[] = []

function mountAlert(props: { reason: 'reauth_required' | 'refresh_missing', retryTo?: string }) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp({ render: () => h(ProGscReconnectAlert, props) })
  app.component('ProAlert', defineComponent({
    props: ['color', 'icon', 'title', 'description'],
    setup: (alertProps, { slots, attrs }) => () => h('div', { ...attrs, 'data-color': alertProps.color }, [
      h('p', alertProps.title),
      h('p', alertProps.description),
      slots.action?.(),
    ]),
  }))
  app.component('UiButton', defineComponent({
    props: ['to', 'label', 'external'],
    setup: btnProps => () => h('a', { href: btnProps.to }, btnProps.label),
  }))
  app.mount(host)
  apps.push(app)
  return host
}

afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('reconnect alert banner', () => {
  it('renders a warning banner with a 1-click Reconnect CTA returning to the current page', () => {
    const host = mountAlert({
      reason: 'reauth_required',
      retryTo: '/pro/dashboard/sites/s_alpha/indexing',
    })

    expect(host.querySelector('[data-testid="gsc-reconnect-required"]')).not.toBeNull()
    expect(host.textContent).toContain('Search Console needs reconnecting')
    expect(host.textContent).toContain('Google stopped accepting this connection.')
    const cta = host.querySelector('a')
    expect(cta?.textContent).toBe('Reconnect')
    expect(cta?.getAttribute('href')).toBe('/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fsites%2Fs_alpha%2Findexing')
  })

  it('explains the missing refresh token and defaults the return target to Integrations', () => {
    const host = mountAlert({ reason: 'refresh_missing' })

    expect(host.textContent).toContain('refresh token')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/auth/integrations/gsc/connect?returnTo=%2Fpro%2Fdashboard%2Fintegrations')
  })
})
