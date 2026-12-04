import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, onBeforeUnmount, ref } from 'vue'
import Answers from './ProOnboardingAnswers.vue'

// The card draws its controls through `UiOnboardingAnswers` slots, so the real
// layer component renders here. Only the leaf UI primitives are stubs.
const io = vi.hoisted(() => ({ fetch: vi.fn(), status: 'success', layer: { current: null as unknown } }))
vi.mock('~~/layers/core/app/utils/app-fetch', () => ({ getAppFetch: () => io.fetch }))
vi.mock('#components', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    UiIcon: defineComponent({ render: () => null }),
    UTextarea: defineComponent({
      props: ['modelValue', 'placeholder'],
      emits: ['update:modelValue'],
      setup: (props, { emit, attrs }) => () => h('textarea', { ...attrs, placeholder: props.placeholder, value: props.modelValue, onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLTextAreaElement).value) }),
    }),
    get UiOnboardingAnswers() {
      return io.layer.current
    },
  }
})

const apps: ReturnType<typeof createApp>[] = []
async function flush() {
  for (let i = 0; i < 8; i++)
    await Promise.resolve()
  await nextTick()
}

function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const advance = vi.fn()
  const back = vi.fn()
  const app = createApp(defineComponent({ setup: () => () => h(Answers, { onContinue: advance, onBack: back }) }))
  app.component('UiAuthHeading', defineComponent({ props: ['title'], setup: props => () => h('h1', props.title) }))
  app.component('UiWizardNav', defineComponent({
    props: { canBack: Boolean, busy: Boolean, nextDisabled: Boolean, nextLoading: Boolean },
    emits: ['back', 'next'],
    setup: (props, { emit }) => () => [
      props.canBack ? h('button', { disabled: props.busy, onClick: () => emit('back') }, 'Back') : null,
      h('button', { 'disabled': props.nextDisabled || props.busy, 'aria-busy': props.nextLoading, 'onClick': () => emit('next') }, 'Continue'),
    ],
  }))
  app.component('UiButton', defineComponent({ props: ['label'], setup: (props, { attrs }) => () => h('button', attrs, props.label) }))
  app.component('UButton', defineComponent({ props: ['label'], setup: (props, { attrs }) => () => h('button', attrs, props.label) }))
  app.mount(host)
  apps.push(app)
  const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.trim() === label)!
  return { host, button, advance, back, bodies: () => io.fetch.mock.calls.map(([, options]) => options.body) }
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  io.status = 'success'
  io.layer.current = (await import('@nuxtseo/design-system/app/components/element/UiOnboardingAnswers.vue')).default
  Object.assign(globalThis, {
    onBeforeUnmount,
    useFetch: () => ({ data: ref(io.status === 'pending' ? undefined : { _tag: 'Open', answers: { intents: [] } }), status: ref(io.status) }),
  })
  io.fetch.mockResolvedValue({ _tag: 'Saved' })
})
afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
})

it('saves a tapped option at once and clears it on a second tap', async () => {
  const card = mount()
  await flush()
  card.button('Site or business owner').click()
  await flush()
  expect(card.button('Site or business owner').getAttribute('aria-pressed')).toBe('true')
  card.button('Site or business owner').click()
  await flush()
  expect(card.button('Site or business owner').getAttribute('aria-pressed')).toBe('false')
  expect(card.bodies()).toEqual([
    { answers: { intents: [], role: 'business-owner', siteCount: undefined, seoExperience: undefined, other: undefined }, close: false },
    { answers: { intents: [], role: undefined, siteCount: undefined, seoExperience: undefined, other: undefined }, close: false },
  ])
})

it('saves a goal at once and the free text after a pause', async () => {
  const card = mount()
  await flush()
  expect(card.host.textContent).toContain('What do you want to do with Request Indexing?')
  expect(card.host.textContent).not.toContain('Pick any that fit.')
  card.button('Find why pages are not indexed').click()
  await flush()
  const text = card.host.querySelector('textarea')!
  text.value = '  my docs  '
  text.dispatchEvent(new Event('input'))
  await flush()
  expect(card.bodies()).toHaveLength(1)
  vi.advanceTimersByTime(800)
  await flush()
  expect(card.bodies().map(body => body.answers)).toEqual([
    { intents: ['why-not'], role: undefined, siteCount: undefined, seoExperience: undefined, other: undefined },
    { intents: ['why-not'], role: undefined, siteCount: undefined, seoExperience: undefined, other: 'my docs' },
  ])
})

it('continues without answers on Skip for now', async () => {
  const card = mount()
  await flush()
  card.button('Skip for now').click()
  await flush()
  expect(card.bodies()).toEqual([{ answers: { intents: [], other: undefined }, close: true }])
  expect(card.advance).toHaveBeenCalledOnce()
  expect(card.host.querySelector('textarea')).not.toBeNull()
})

it('saves pending text before going back without closing the answers', async () => {
  const card = mount()
  await flush()
  const text = card.host.querySelector('textarea')!
  text.value = 'my docs'
  text.dispatchEvent(new Event('input'))
  await flush()
  card.button('Back').click()
  await flush()
  expect(card.bodies()).toEqual([{ answers: { intents: [], other: 'my docs' }, close: false }])
  expect(card.back).toHaveBeenCalledOnce()
  expect(card.advance).not.toHaveBeenCalled()
  expect(card.button('Back').disabled).toBe(true)
  expect(card.button('Continue').disabled).toBe(true)
})

it('disables Continue while answers load and still permits Skip for now', async () => {
  io.status = 'pending'
  const card = mount()
  await flush()
  expect(card.button('Continue').disabled).toBe(true)
  card.button('Continue').click()
  await flush()
  expect(card.advance).not.toHaveBeenCalled()
  card.button('Skip for now').click()
  await flush()
  expect(card.advance).toHaveBeenCalledOnce()
  expect(card.bodies()).toEqual([])
})
