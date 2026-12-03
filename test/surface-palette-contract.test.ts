import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkSurfaceTokens, scanVueSource } from '../scripts/check-surface-tokens.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const BRAND_CSS = fs.readFileSync(path.join(ROOT, 'layers/core/app/assets/css/brand.css'), 'utf8')

function oklchToLinearRgb(L: number, C: number, h: number): [number, number, number] {
  const rad = (h * Math.PI) / 180
  const a = C * Math.cos(rad)
  const b = C * Math.sin(rad)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b
  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3
  return [
    Math.max(0, Math.min(1, +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    Math.max(0, Math.min(1, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    Math.max(0, Math.min(1, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)),
  ]
}

function luminance(rgb: [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function extractBlockVars(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'g')
  const vars: Record<string, string> = {}
  for (const m of css.matchAll(re)) {
    for (const line of m[1]!.split('\n')) {
      const vm = line.match(/^\s*(--[\w-]+)\s*:\s*([^\s;][^;]*);/)
      if (vm)
        vars[vm[1]!] = vm[2]!.trim()
    }
  }
  return vars
}

function resolveColor(value: string | undefined, vars: Record<string, string>): { L: number, C: number, h: number, rgb: [number, number, number] } {
  if (!value)
    throw new Error('Missing color token value')
  const trimmed = value.trim()
  if (trimmed === '#fff' || trimmed === '#ffffff')
    return { L: 1, C: 0, h: 0, rgb: [1, 1, 1] }
  const varMatch = trimmed.match(/^var\((--[\w-]+)\)$/)
  if (varMatch)
    return resolveColor(vars[varMatch[1]!], vars)
  const oklchMatch = trimmed.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/)
  if (!oklchMatch)
    throw new Error(`Unsupported color token value: ${trimmed}`)
  const L = oklchMatch[2] === '%' ? Number(oklchMatch[1]) / 100 : Number(oklchMatch[1])
  const C = Number(oklchMatch[3])
  const h = Number(oklchMatch[4])
  return { L, C, h, rgb: oklchToLinearRgb(L, C, h) }
}

describe('surface palette & card bleed contract', () => {
  const lightVars = extractBlockVars(BRAND_CSS, ':root')
  const darkVars = { ...lightVars, ...extractBlockVars(BRAND_CSS, '.dark') }

  it('splits warm olive canvas from white cards in light mode', () => {
    const canvas = resolveColor(lightVars['--ui-bg-canvas'], lightVars)
    const bg = resolveColor(lightVars['--ui-bg'], lightVars)
    const elevated = resolveColor(lightVars['--ui-bg-elevated'], lightVars)

    expect(bg.L).toBeGreaterThan(canvas.L)
    expect(elevated.L).toBeGreaterThan(canvas.L)
    expect(elevated.L).toBe(1)
    expect(lightVars['--ui-card-bg']).toBe('var(--ui-bg-elevated)')
  })

  it('lifts dark cards above the deep olive canvas without muddy olive-800', () => {
    const canvas = resolveColor(darkVars['--ui-bg-canvas'], darkVars)
    const bg = resolveColor(darkVars['--ui-bg'], darkVars)
    const elevated = resolveColor(darkVars['--ui-bg-elevated'], darkVars)

    expect(bg.L).toBeGreaterThan(canvas.L)
    expect(elevated.L).toBeGreaterThan(bg.L)
    expect(elevated.L).toBeLessThanOrEqual(0.24)
  })

  it('clears WCAG AA text contrast across all light and dark surfaces', () => {
    const lightSurfaces = ['--ui-bg-canvas', '--ui-bg', '--ui-bg-sunken', '--ui-bg-elevated']
    const lightDimmed = resolveColor(lightVars['--ui-light-text-dimmed'], lightVars)
    const lightText = resolveColor(lightVars['--ui-light-text'], lightVars)
    for (const token of lightSurfaces) {
      const surface = resolveColor(lightVars[token], lightVars)
      expect(contrastRatio(lightDimmed.rgb, surface.rgb), `light dimmed on ${token}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(lightText.rgb, surface.rgb), `light text on ${token}`).toBeGreaterThanOrEqual(7)
    }

    const darkSurfaces = ['--ui-bg-canvas', '--ui-bg', '--ui-bg-sunken', '--ui-bg-elevated', '--ui-bg-accented']
    const darkDimmed = resolveColor(darkVars['--ui-dashboard-dark-text-dimmed'], darkVars)
    const darkText = resolveColor(darkVars['--color-olive-300'], darkVars)
    for (const token of darkSurfaces) {
      const surface = resolveColor(darkVars[token], darkVars)
      expect(contrastRatio(darkDimmed.rgb, surface.rgb), `dark dimmed on ${token}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(darkText.rgb, surface.rgb), `dark text on ${token}`).toBeGreaterThanOrEqual(7)
    }
  })

  it('clears WCAG 1.4.11 non-text control border contrast (>= 3:1) in both modes', () => {
    const lightBorder = resolveColor(lightVars['--ui-border-control'], lightVars)
    const lightCard = resolveColor(lightVars['--ui-bg-elevated'], lightVars)
    expect(contrastRatio(lightBorder.rgb, lightCard.rgb)).toBeGreaterThanOrEqual(3)

    const darkBorder = resolveColor(darkVars['--ui-border-control'], darkVars)
    const darkCard = resolveColor(darkVars['--ui-bg-elevated'], darkVars)
    expect(contrastRatio(darkBorder.rgb, darkCard.rgb)).toBeGreaterThanOrEqual(3)
  })

  it('blocks translucent card washes, untagged muted cards, and transparent bordered cards', () => {
    expect(scanVueSource('<template><div class="rounded-xl border border-default bg-elevated/40 p-4" /></template>', 'a.vue'))
      .toHaveLength(1)
    expect(scanVueSource('<template><div class="rounded-xl border border-default bg-muted p-4" /></template>', 'b.vue'))
      .toHaveLength(1)
    expect(scanVueSource('<template><div data-surface="well" class="rounded-xl border border-default bg-muted p-4" /></template>', 'c.vue'))
      .toHaveLength(0)
    expect(scanVueSource('<template><div class="rounded-xl border border-default p-4" /></template>', 'd.vue'))
      .toHaveLength(1)
    expect(scanVueSource('<template><div class="rounded-xl border border-default bg-elevated p-4" /></template>', 'e.vue'))
      .toHaveLength(0)
  })

  it('has zero surface bleed violations across requestindexing.com Vue components', () => {
    const { findings } = checkSurfaceTokens(ROOT)
    expect(findings).toEqual([])
  })
})
