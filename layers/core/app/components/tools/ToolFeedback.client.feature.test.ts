import type { ThumbsFeedbackResponse } from '@nuxtseo/design-system/shared/contracts/feedback'
import type { FreeToolId } from '#shared/tool-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, reactive, ref, useTemplateRef } from 'vue'
import ToolFeedback from './ToolFeedback.vue'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('~~/layers/core/app/utils/app-fetch', () => ({ getAppFetch: () => fetchMock }))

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
  app.component('UTextarea', defineComponent({
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup: (props, { attrs, emit }) => () => h('textarea', {
      ...attrs,
      value: props.modelValue,
      onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLTextAreaElement).value),
    }),
  }))
  app.mount(host)
  apps.push(app)
  return { host, toolId }
}

function findButtonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(el => el.textContent?.trim() === text)
  expect(button).toBeDefined()
  return button!
}

beforeEach(() => {
  sessionStorage.clear()
  fetchMock.mockReset()
  Object.assign(globalThis, {
    ref,
    reactive,
    computed,
    nextTick,
    useTemplateRef,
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

  it.each([
    [1, 'Thanks for the feedback'],
    [2, 'Thanks! 1 other agrees'],
    [5, 'Thanks! 4 others agree'],
  ])('shows the right thumbs-up confirmation when stats.up is %i', async (up, expectedText) => {
    const response: ThumbsFeedbackResponse = { thumbs: 'up', stats: { up, down: 0 } }
    fetchMock.mockResolvedValueOnce(response)

    const { host } = mountToolFeedback('google-indexing-checker')
    await nextTick()
    expect(host.textContent).toContain('Your feedback helps us improve')

    findButtonByText(host, 'Useful').click()
    await vi.waitFor(() => {
      const status = host.querySelector('[role="status"][aria-live="polite"]')
      expect(status?.textContent?.replace(/\s+/g, ' ').trim()).toBe(expectedText)
    })
  })

  it('reveals and auto-focuses the comment textarea after clicking Needs work', async () => {
    const response: ThumbsFeedbackResponse = { thumbs: 'down', stats: { up: 0, down: 1 } }
    fetchMock.mockResolvedValueOnce(response)

    const { host } = mountToolFeedback('google-indexing-checker')
    await nextTick()

    findButtonByText(host, 'Needs work').click()
    await vi.waitFor(() => {
      const textarea = host.querySelector<HTMLTextAreaElement>('textarea')
      expect(textarea).not.toBeNull()
      expect(document.activeElement).toBe(textarea)
    })
  })
})
