import type { FreeToolId } from '#shared/tool-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import ToolFeedback from './ToolFeedback.vue'

vi.mock('~~/layers/core/app/utils/app-fetch', () => ({ getAppFetch: () => vi.fn() }))

const apps: ReturnType<typeof createApp>[] = []

function mountToolFeedback(initialToolId: FreeToolId) {
  const toolId = ref<FreeToolId>(initialToolId)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(defineComponent({
    setup: () => () => h(ToolFeedback, { toolId: toolId.value }),
  }))
  app.component('UiCard', defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) }))
  app.component('UiIcon', defineComponent({ render: () => null }))
  const button = defineComponent({
    props: ['ariaLabel'],
    setup: (props, { attrs, slots }) => () => h('button', { ...attrs, 'aria-label': props.ariaLabel ?? attrs['aria-label'] }, slots.default?.()),
  })
  app.component('UButton', button)
  app.component('UiButton', button)
  app.component('UForm', defineComponent({ setup: (_, { slots }) => () => h('form', slots.default?.()) }))
  app.component('UFormField', defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }))
  app.component('UTextarea', defineComponent({ render: () => h('textarea') }))
  app.mount(host)
  apps.push(app)
  return { host, toolId }
}

beforeEach(() => {
  sessionStorage.clear()
  Object.assign(globalThis, {
    ref,
    reactive,
    useToast: () => ({ add: vi.fn() }),
    trackToolFathomEvent: vi.fn(),
  })
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
  sessionStorage.clear()
})

describe('tool feedback', () => {
  it('scopes dismissal in sessionStorage per toolId', async () => {
    const first = mountToolFeedback('google-indexing-checker')
    await nextTick()

    const dismissButton = first.host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss feedback"]')
    expect(dismissButton).not.toBeNull()
    dismissButton!.click()
    await nextTick()

    expect(first.host.querySelector('section')).toBeNull()
    expect(sessionStorage.getItem('ri-tool-feedback-hidden:google-indexing-checker')).toBe('true')
    expect(sessionStorage.getItem('ri-tool-feedback-hidden:bulk-indexing-checker')).toBeNull()

    // Another tool still renders its feedback card.
    const second = mountToolFeedback('bulk-indexing-checker')
    await nextTick()
    expect(second.host.querySelector('section')).not.toBeNull()
  })
})
