import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'

vi.mock('#components', () => ({
  NuxtLink: defineComponent({
    props: ['to'],
    setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()),
  }),
  UiButton: defineComponent({
    setup: (_, { slots }) => () => h('button', slots.default?.()),
  }),
  UiChartSkeleton: defineComponent({ render: () => h('div', 'loading') }),
  UiHelpLabel: defineComponent({
    props: ['text', 'tooltip'],
    setup: props => () => h('span', props.text),
  }),
}))

const { default: IndexingRejectionClusters } = await import('./IndexingRejectionClusters.vue')

const apps: ReturnType<typeof createApp>[] = []
afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('indexingRejectionClusters', () => {
  it('shows and links the refused URL when only one URL is refused on a route', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(defineComponent({
      setup: () => () => h(IndexingRejectionClusters, {
        rows: [{ url: 'https://paragraph2.info/ccw/orange-16-hour', issueType: 'crawled_not_indexed' }],
        urlsRoute: '/pro/dashboard/sites/s_app/indexing/urls',
        refusedTotal: 1,
      }),
    }))
    app.mount(host)
    apps.push(app)

    expect(host.textContent).toContain('/ccw/orange-16-hour')
    expect(host.textContent).not.toContain('No route carries more than one refused URL in this sample.')
    const link = [...host.querySelectorAll('a')].find(anchor => anchor.textContent?.includes('/ccw/orange-16-hour'))
    expect(link).toBeDefined()
    const target = new URL(link!.getAttribute('href')!, 'https://requestindexing.com')
    expect(target.pathname).toBe('/pro/dashboard/sites/s_app/indexing/urls')
    expect(target.searchParams.get('search')).toBe('https://paragraph2.info/ccw/orange-16-hour')
    expect(target.searchParams.get('status')).toBe('not_indexed')
  })
})
