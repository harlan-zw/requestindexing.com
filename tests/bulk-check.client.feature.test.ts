import { expect, it, vi } from 'vitest'
import { computed, createApp, h, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import BulkChecker from '../apps/marketing/app/pages/tools/bulk-indexing-checker.vue'
import ToolStatusBadge from '../layers/core/app/components/tools/ToolStatusBadge.vue'

it('reports search matches, misses and unavailable searches separately on the page and in CSV', async ({ onTestFinished }) => {
  const results = [
    { _tag: 'Checked', url: 'https://example.com/a', indexed: true, matchedUrl: 'https://example.com/a' },
    { _tag: 'Checked', url: 'https://example.com/b', indexed: false },
    { _tag: 'NotChecked', url: 'https://example.com/c' },
  ]
  vi.stubGlobal('$fetch', async () => ({
    summary: { total: 3, indexed: 1, notIndexed: 1, notChecked: 1, indexRate: 50 },
    results,
  }))
  vi.stubGlobal('useRoute', () => ({ query: { sitemap: 'https://example.com/sitemap.xml' } }))
  for (const [name, value] of Object.entries({ ref, computed, onBeforeUnmount, onMounted }))
    vi.stubGlobal(name, value)
  for (const name of ['useSeoMeta', 'defineOgImage', 'defineWebPage', 'defineBreadcrumb', 'useSchemaOrg'])
    vi.stubGlobal(name, vi.fn())
  vi.stubGlobal('useRequestURL', () => new URL('https://example.org/'))
  const download = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const app = createApp(BulkChecker)
  onTestFinished(() => {
    app.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  app.component('ToolsToolStatusBadge', ToolStatusBadge)
  app.component('UiButton', (_, { slots }) => h('button', slots.default?.()))
  for (const name of ['ToolsToolPageLayout', 'ToolsToolInputGlow', 'UBadge', 'NuxtLink'])
    app.component(name, (_, { slots }) => h('span', slots.default?.()))
  for (const name of ['ToolsToolHero', 'UiTabs', 'UiInput', 'UTextarea', 'UIcon', 'ToolsToolError', 'ToolsToolLoadingMessage', 'ToolsToolInspectionCta', 'ToolsToolFeedback', 'ToolsToolFaq', 'ToolsToolRelatedLinks'])
    app.component(name, () => null)
  const host = document.createElement('div')
  app.mount(host)
  await nextTick()
  await nextTick()

  expect(host.textContent).toContain('50%')
  expect(host.textContent).not.toMatch(/not indexed|index rate|% indexed/i)
  const exportButton = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('Export CSV'))
  exportButton!.click()
  const csv = await (download.mock.calls[0]![0] as Blob).text()
  for (const [index, label] of ['Found in search', 'Not found in search', 'Not checked'].entries()) {
    expect(host.textContent).toContain(label)
    expect(csv).toContain(`"${results[index]!.url}","${label}"`)
  }
  expect(csv).not.toMatch(/indexed/i)
})
