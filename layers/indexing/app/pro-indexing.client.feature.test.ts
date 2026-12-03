import type { IndexCohortsResponse } from '@gscdump/sdk/indexing'
import type { IndexingSite, IndexingSource } from '@nuxtseo/pro-indexing/shared/source'
import { provideIndexingSource } from '@nuxtseo/pro-indexing/app/composables/useIndexingSource'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, ref } from 'vue'
import { PRO_INDEXING_COPY_OVERRIDES, PRO_INDEXING_ROUTES } from './pro-indexing'

vi.mock('nuxt/app', () => ({
  tryUseNuxtApp: () => ({}),
  useAppConfig: () => ({ proIndexing: { copy: PRO_INDEXING_COPY_OVERRIDES, routes: PRO_INDEXING_ROUTES } }),
}))

vi.mock('#components', () => ({
  NuxtLink: defineComponent({
    props: ['to'],
    setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()),
  }),
  UiIcon: defineComponent({ render: () => null }),
}))

const { default: IndexingCohortList } = await import('@nuxtseo/pro-indexing/app/components/IndexingCohortList.vue')

const apps: ReturnType<typeof createApp>[] = []
afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
})

describe('indexingCohortList copy overrides', () => {
  it('labels cohort counts as inspected URLs and clarifies that the cohort rate is not-indexed share', () => {
    const cohorts: IndexCohortsResponse = {
      _tag: 'outliers',
      crawlSettingsId: null,
      asOf: '2026-12-03T00:00:00Z',
      z: 2.58,
      baseline: { total: 252, notIndexed: 175, rate: 175 / 252 },
      coverage: { analysed: 252, notCrawled: 0, excludedFragments: 0 },
      tested: 5,
      cells: [{
        dimension: 'section',
        key: '/blog',
        label: '/blog',
        pathPrefix: '/blog',
        total: 70,
        notIndexed: 70,
        rate: 1,
        complementTotal: 182,
        complementRate: 105 / 182,
        ciLower: 0.95,
        ciUpper: 1,
        overlapNotIndexed: 0,
      }],
    }
    const site: IndexingSite = { id: 's_app', ref: 's_app', label: 'paragraph2.info', url: 'https://paragraph2.info/', dataId: 's_engine' }
    const source: IndexingSource = {
      diagnostics: () => ({ data: ref(null), status: ref('idle'), error: ref(null), refresh: async () => {} }),
      urls: () => ({ data: ref(null), status: ref('idle'), error: ref(null), refresh: async () => {} }),
      cohorts: () => ({ data: ref(cohorts), status: ref('success'), error: ref(null), refresh: async () => {} }),
      cohortFilter: true,
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(defineComponent({
      setup() {
        provideIndexingSource(source)
        return () => h(IndexingCohortList, { site })
      },
    }))
    app.mount(host)
    apps.push(app)

    expect(host.textContent).toContain('252 inspected URLs compared across 5 groups')
    expect(host.textContent).not.toContain('crawled pages')
    expect(host.textContent).toContain('70 of 70 URLs not indexed · 58% across the rest')
  })
})
