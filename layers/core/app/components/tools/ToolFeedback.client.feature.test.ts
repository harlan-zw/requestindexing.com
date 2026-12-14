import type { PublicThumbsFeedbackResponse } from '#shared/public-feedback'
import type { FreeToolId } from '#shared/tool-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, reactive, ref, useTemplateRef } from 'vue'
import ToolFeedback from './ToolFeedback.vue'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('~~/layers/core/app/utils/app-fetch', () => ({ getAppFetch: () => fetchMock }))

const apps: ReturnType<typeof createApp>[] = []

function mountToolFeedback(initialToolId: FreeToolId, context?: Record<string, unknown>) {
  const toolId = ref<FreeToolId>(initialToolId)
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(defineComponent({
    setup: () => () => h(ToolFeedback, { toolId: toolId.value, context }),
  }))
  app.component('UiCard', defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) }))
  app.component('UiIcon', defineComponent({ render: () => null }))
  const button = defineComponent({
    props: ['ariaLabel', 'ariaPressed', 'disabled', 'type'],
    setup: (props, { attrs, slots }) => () => h('button', {
      ...attrs,
      'type': props.type ?? attrs.type ?? 'button',
      'disabled': props.disabled ?? attrs.disabled,
      'aria-label': props.ariaLabel ?? attrs['aria-label'],
      'aria-pressed': props.ariaPressed !== undefined ? String(props.ariaPressed) : attrs['aria-pressed'],
    }, slots.default?.()),
  })
  app.component('UButton', button)
  app.component('UiButton', button)
  app.component('UForm', defineComponent({
    props: ['state'],
    emits: ['submit'],
    setup: (props, { slots, emit }) => () => h('form', {
      onSubmit: (e: Event) => {
        e.preventDefault()
        emit('submit', { data: { ...(props.state as Record<string, unknown>) } })
      },
    }, slots.default?.()),
  }))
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
    const response: PublicThumbsFeedbackResponse = { feedbackId: 10, thumbs: 'up', stats: { up, down: 0 } }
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

  it('reveals 1-click reason chips and auto-focuses the comment textarea after clicking Needs work', async () => {
    const downResponse: PublicThumbsFeedbackResponse = { feedbackId: 42, thumbs: 'down', stats: { up: 0, down: 1 } }
    const reasonResponse: PublicThumbsFeedbackResponse = { feedbackId: 42, thumbs: 'down', stats: { up: 0, down: 1 } }
    fetchMock
      .mockResolvedValueOnce(downResponse)
      .mockResolvedValueOnce(reasonResponse)
      .mockResolvedValueOnce({ ok: true })

    const context = { hasError: false, durationMs: 320, urlCount: 1 }
    const { host } = mountToolFeedback('google-indexing-checker', context)
    await nextTick()

    findButtonByText(host, 'Needs work').click()
    await vi.waitFor(() => {
      const textarea = host.querySelector<HTMLTextAreaElement>('textarea')
      expect(textarea).not.toBeNull()
      expect(document.activeElement).toBe(textarea)
    })

    for (const label of ['Wrong result', 'Too slow', 'Failed to load', 'Missing feature']) {
      const chip = findButtonByText(host, label)
      expect(chip.getAttribute('aria-pressed')).toBe('false')
    }

    // Clicking a reason chip immediately persists it on the thumbs-down row.
    findButtonByText(host, 'Wrong result').click()
    await vi.waitFor(() => {
      expect(findButtonByText(host, 'Wrong result').getAttribute('aria-pressed')).toBe('true')
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/feedback-thumbs', {
      method: 'POST',
      body: {
        thumbs: 'down',
        toolId: 'google-indexing-checker',
        feedbackId: 42,
        reason: 'wrong-result',
        context,
      },
    })

    // Submitting a comment forwards the selected reason alongside the comment.
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    textarea.value = 'This page is indexed in Search Console.'
    textarea.dispatchEvent(new Event('input'))
    await nextTick()
    host.querySelector('form')!.dispatchEvent(new Event('submit'))

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/feedback', {
        method: 'POST',
        body: {
          comment: 'This page is indexed in Search Console.',
          toolId: 'google-indexing-checker',
          reason: 'wrong-result',
          context,
        },
      })
    })
  })
})
