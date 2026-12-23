import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { useOpeningProvider } from './useOpeningProvider'

let app: ReturnType<typeof createApp>
let api: ReturnType<typeof useOpeningProvider>

function pageshow(persisted: boolean) {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
}

beforeEach(() => {
  vi.useFakeTimers()
  app = createApp(defineComponent({
    setup() {
      api = useOpeningProvider()
      return () => h('div')
    },
  }))
  app.mount(document.createElement('div'))
})

afterEach(() => {
  app.unmount()
  vi.useRealTimers()
})

describe('useOpeningProvider', () => {
  it('names the provider after a plain click', () => {
    const click = new MouseEvent('click', { cancelable: true })
    api.markOpening(click, 'google')
    expect(api.openingProvider.value).toBe('google')
    expect(click.defaultPrevented).toBe(false)
  })

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])('ignores a click with %s', (modifier) => {
    api.markOpening(new MouseEvent('click', { [modifier]: true }), 'google')
    expect(api.openingProvider.value).toBeNull()
  })

  it('clears when Back restores the page from the bfcache', () => {
    api.markOpening(new MouseEvent('click'), 'google')
    pageshow(false)
    expect(api.openingProvider.value).toBe('google')
    pageshow(true)
    expect(api.openingProvider.value).toBeNull()
  })

  it('clears when the provider page never opens', () => {
    api.markOpening(new MouseEvent('click'), 'github')
    vi.advanceTimersByTime(10_000)
    expect(api.openingProvider.value).toBeNull()
  })
})
