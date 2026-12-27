import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'

const { comparisonMode } = vi.hoisted(() => ({ comparisonMode: { value: 'previous' } }))
const googleSlice = ref<Record<string, unknown> | null>(null)

// The shell's "No comparison" notice speaks about a previous period. A table
// with no comparison at all must not show it.

function passthrough(name: string) {
  return defineComponent({ name, setup: (_props, { slots }) => () => h('div', slots.default?.()) })
}

vi.mock('#components', () => ({
  UiAlert: passthrough('UiAlert'),
  UiButton: defineComponent({
    name: 'UiButton',
    setup: (_props, { attrs, slots }) => () => h('button', attrs, slots.default?.()),
  }),
  UiFilterMenu: defineComponent({ props: ['presetFilters'], setup: props => () => h('div', { 'data-presets': JSON.stringify(props.presetFilters) }) }),
  UiIcon: passthrough('UiIcon'),
  UiInput: defineComponent({
    name: 'UiInput',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => h('div', [
        h('input', {
          'data-testid': 'search-input',
          'value': props.modelValue,
          'onInput': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
        slots.trailing?.(),
      ])
    },
  }),
  UiSkeleton: passthrough('UiSkeleton'),
  UiTable: passthrough('UiTable'),
  UPagination: passthrough('UPagination'),
}))
vi.mock('#imports', () => ({ useProHumanFriendlyNumber: (n: number) => String(n) }))
vi.mock('../../composables/useProGscFilters', () => ({ useProGscFilters: () => ({ googleSlice, country: ref(''), device: ref(''), compareMode: ref(comparisonMode.value) }) }))
vi.mock('../../composables/useGscSavedFilters', () => ({ useGscSavedFilters: () => ({ saved: ref([]), add: vi.fn(), remove: vi.fn() }) }))
vi.mock('./GscFilterBar.vue', () => ({ default: passthrough('GscFilterBar') }))
vi.mock('./ProGscdumpError.vue', () => ({ default: passthrough('ProGscdumpError') }))

const { default: ProGscTableShell } = await import('./ProGscTableShell.vue')

const apps: ReturnType<typeof createApp>[] = []

function mount(props: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(ProGscTableShell as Parameters<typeof createApp>[0], {
    q: '',
    filter: undefined,
    isLoading: false,
    error: null,
    rows: [{ url: 'https://example.com/a' }],
    tableData: [{ url: 'https://example.com/a' }],
    total: 1,
    page: 1,
    columns: [],
    ...props,
  })
  app.mount(host)
  apps.push(app)
  return host
}

afterEach(() => {
  for (const app of apps.splice(0))
    app.unmount()
  document.body.innerHTML = ''
  comparisonMode.value = 'previous'
  googleSlice.value = null
})

it('says nothing about a previous period when the table has no comparison', () => {
  const host = mount({})
  expect(host.textContent).not.toContain('Comparison unavailable.')
})

it('describes a returned empty period without promising future data', () => {
  const host = mount({ rows: [], tableData: [], total: 0 })
  expect(host.textContent).toContain('No data was returned for this period. Try a wider date range.')
})

it('requires recorded coverage when the table cannot compare', () => {
  const host = mount({ hasPrevData: false, comparisonRefused: true })
  expect(host.textContent).toContain('Comparison unavailable.')
})

it('shows no missing-coverage claim while the check is pending or failed', () => {
  const host = mount({ hasPrevData: false, comparisonRefused: false })
  expect(host.textContent).not.toContain('Comparison unavailable.')
})

it('hides the coverage notice when the selected comparison is off', () => {
  comparisonMode.value = 'none'
  const host = mount({ hasPrevData: false })
  expect(host.textContent).not.toContain('Comparison unavailable.')
})

it('explains unavailable live table comparisons and removes mover actions', () => {
  googleSlice.value = { countries: ['usa'] }
  const host = mount({
    hasPrevData: false,
    comparisonRefused: true,
    filter: 'improving',
    filters: [{ key: 'improving', label: 'Improving', icon: 'up', tooltip: 'Gained clicks' }],
  })
  expect(host.textContent).toContain('Clear Google filters to compare table rows.')
  expect(host.querySelector('[data-presets]')?.getAttribute('data-presets')).toBe('[]')
})

it('debounces typing by 300ms, resets immediately on clear, and re-emits when re-typing the same query', async () => {
  vi.useFakeTimers()
  try {
    const q = ref('')
    const emitted: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(defineComponent({
      setup: () => () => h(ProGscTableShell as any, {
        'q': q.value,
        'filter': undefined,
        'isLoading': false,
        'error': null,
        'rows': [{ url: 'https://clinic-example.org/a' }],
        'tableData': [{ url: 'https://clinic-example.org/a' }],
        'total': 1,
        'page': 1,
        'columns': [],
        'onUpdate:q': (value: string) => {
          emitted.push(value)
          q.value = value
        },
      }),
    }))
    app.mount(host)
    apps.push(app)

    const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
    const type = async (value: string) => {
      input.value = value
      input.dispatchEvent(new Event('input'))
      await nextTick()
    }

    await type('d')
    await vi.advanceTimersByTimeAsync(100)
    await type('di')
    await vi.advanceTimersByTimeAsync(100)
    await type('disc')
    expect(emitted).toEqual([])

    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual(['disc'])

    // Clearing the input resets immediately without waiting for the debounce window.
    await type('')
    expect(emitted).toEqual(['disc', ''])

    // Re-typing the same query right after clear still emits after 300ms.
    await type('disc')
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual(['disc', '', 'disc'])
  }
  finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('clears a whitespace-only parent query via both input clear and clear button', async () => {
  for (const mode of ['input', 'button'] as const) {
    const q = ref('   ')
    const emitted: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(defineComponent({
      setup: () => () => h(ProGscTableShell as any, {
        'q': q.value,
        'filter': undefined,
        'isLoading': false,
        'error': null,
        'rows': [],
        'tableData': [],
        'total': 0,
        'page': 1,
        'columns': [],
        'onUpdate:q': (value: string) => {
          emitted.push(value)
          q.value = value
        },
      }),
    }))
    app.mount(host)
    apps.push(app)

    if (mode === 'input') {
      const input = host.querySelector('[data-testid="search-input"]') as HTMLInputElement
      input.value = ''
      input.dispatchEvent(new Event('input'))
    }
    else {
      const clearButton = host.querySelector('button[aria-label="Clear search"]') as HTMLButtonElement
      expect(clearButton).not.toBeNull()
      clearButton.click()
    }
    await nextTick()

    expect(emitted).toEqual([''])
    expect(q.value).toBe('')
  }
})
