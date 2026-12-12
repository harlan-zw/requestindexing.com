import { afterEach, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import TableData from './TableData.vue'

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  history.replaceState(null, '', '/')
})

it('exposes status filters as buttons and lets the user clear a selected filter', async () => {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const rows = [{ status: 'queued' }, { status: 'failed' }]
  const app = createApp(TableData, {
    value: rows,
    columns: [{ key: 'status', label: 'Status' }],
    filters: [{ key: 'failed', label: 'Failed', filter: (all: typeof rows) => all.filter(row => row.status === 'failed') }],
    searchable: false,
  })
  app.component('UiButton', defineComponent({ setup: (_, { slots }) => () => h('button', slots.default?.()) }))
  app.component('UiTooltip', defineComponent({ setup: (_, { slots }) => () => slots.default?.() }))
  app.component('USeparator', defineComponent({ render: () => null }))
  app.component('UTable', defineComponent({
    props: ['data'],
    setup: props => () => h('table', h('tbody', props.data.map((row: { status: string }) => h('tr', h('td', row.status))))),
  }))
  app.mount(root)
  unmount = () => {
    app.unmount()
    root.remove()
  }

  const failed = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Failed')
  expect(failed?.getAttribute('aria-pressed')).toBe('false')

  failed?.focus()
  expect(document.activeElement).toBe(failed)
  failed?.click()
  await nextTick()
  expect(failed?.getAttribute('aria-pressed')).toBe('true')
  expect(root.querySelector('table')?.textContent).toBe('failed')
  expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('1 total')

  failed?.click()
  await nextTick()
  expect(root.querySelector('table')?.textContent).toBe('queuedfailed')
  expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('2 total')
})
