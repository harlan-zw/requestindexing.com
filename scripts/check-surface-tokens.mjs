#!/usr/bin/env node
/**
 * Surface token & card bleed invariant guard for requestindexing.com.
 *
 * Prevents regressions where warm olive canvas or gradients bleed into cards:
 * 1. `translucent-card-wash`: `bg-(elevated|default|muted)/<opacity>` on cards/surfaces
 *    (except hover/focus/active/backdrop-blur glass chrome).
 * 2. `muted-card-fill`: bordered rounded container using `bg-muted` without
 *    explicit `data-surface="well"` (recessed code/DNS/segmented boxes).
 * 3. `transparent-bordered-card`: bordered rounded container with no `bg-*` class
 *    in either static `class` or dynamic `:class`.
 * 4. `inline-surface-mix`: hand-rolled `bg-[color-mix(in_oklab,var(--ui-bg-elevated)...)]`
 *    or `bg-[var(--ui-bg-elevated)]/<opacity>` workarounds.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ROOTS = ['apps', 'layers']
const IGNORE_SEGMENTS = ['/node_modules/', '/.nuxt/', '/.output/', '/dist/', '/apps/brand-kit/']

const CARD_TAGS = new Set([
  'div',
  'section',
  'article',
  'aside',
  'form',
  'details',
  'dl',
  'figure',
  'ul',
  'li',
  'p',
])

const ROUNDED_CARD_RE = /\brounded-(?:lg|xl|2xl|\[10px\]|\[12px\]|\(--ui-radius\))\b/
const SOLID_BORDER_RE = /(?:^|\s)border(?:-(?:default|muted|accented|error|warning|info|success|primary|neutral|olive|emerald|amber|red|blue|white|black)(?:\/\d+)?)?(?=\s|$)/
const BG_ANY_RE = /(?:^|\s)!?bg-[^\s"']+/
const BG_MUTED_RE = /(?:^|\s)bg-muted(?:\/\d+)?(?=\s|$)/
const TRANSLUCENT_SURFACE_RE = /(?:^|\s)bg-(?:elevated|default|muted)\/[1-9]\d?(?=\s|$)/
const INLINE_MIX_RE = /bg-\[(?:color-mix\([^)]*--ui-bg|var\(--ui-bg-(?:elevated|default|muted)\)\/\d+)\]/

function walkVueFiles(dir, out = []) {
  if (!fs.existsSync(dir))
    return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const normalized = full.replace(/\\/g, '/')
    if (IGNORE_SEGMENTS.some(seg => normalized.includes(seg)))
      continue
    if (entry.isDirectory())
      walkVueFiles(full, out)
    else if (entry.isFile() && entry.name.endsWith('.vue'))
      out.push(full)
  }
  return out
}

function isIconBox(cls) {
  return /\b(?:w-\d+|size-\d+|h-(?:[1-9]|1[0-4]))\b/.test(cls)
    && /\b(?:flex|inline-flex|grid)\b/.test(cls)
    && /\bitems-center\b/.test(cls)
    && /\bjustify-center\b/.test(cls)
}

export function scanVueSource(source, relPath) {
  const findings = []
  const templateMatch = source.match(/<template\b[^>]*>([\s\S]*)<\/template>/)
  if (!templateMatch)
    return findings

  const template = templateMatch[1]
  const templateOffset = source.indexOf(template)
  const tagRe = /<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi
  for (const match of template.matchAll(tagRe)) {
    const tag = match[1].toLowerCase()
    const attrs = match[2]
    const line = source.slice(0, templateOffset + match.index).split('\n').length

    if (INLINE_MIX_RE.test(attrs)) {
      findings.push({
        rule: 'inline-surface-mix',
        file: relPath,
        line,
        detail: `<${tag}> uses hand-rolled translucent surface mix instead of bg-elevated / bg-muted`,
      })
      continue
    }

    if (!CARD_TAGS.has(tag))
      continue

    const staticClassMatch = attrs.match(/(?:^|\s)class="([^"]*)"/)
    if (!staticClassMatch)
      continue

    const cls = staticClassMatch[1].replace(/\s+/g, ' ').trim()
    const hasBackdropBlur = /\bbackdrop-blur\b/.test(cls)

    if (TRANSLUCENT_SURFACE_RE.test(cls) && !hasBackdropBlur) {
      findings.push({
        rule: 'translucent-card-wash',
        file: relPath,
        line,
        detail: `<${tag} class="${cls.slice(0, 100)}">`,
      })
      continue
    }

    const hasRounded = ROUNDED_CARD_RE.test(cls)
    const hasBorder = SOLID_BORDER_RE.test(cls) && !/\bborder-dashed\b/.test(cls)
    if (!hasRounded || !hasBorder)
      continue
    if (isIconBox(cls))
      continue
    if (/\bdata-surface=["']well["']/.test(attrs))
      continue

    const dynamicClassMatch = attrs.match(/:class="([^"]*)"/)
    const dynamicBg = dynamicClassMatch ? /\bbg-|\.bg\b/.test(dynamicClassMatch[1]) : false

    if (BG_MUTED_RE.test(cls)) {
      findings.push({
        rule: 'muted-card-fill',
        file: relPath,
        line,
        detail: `<${tag} class="${cls.slice(0, 100)}"> (use bg-elevated or add data-surface="well")`,
      })
    }
    else if (!BG_ANY_RE.test(cls) && !dynamicBg) {
      findings.push({
        rule: 'transparent-bordered-card',
        file: relPath,
        line,
        detail: `<${tag} class="${cls.slice(0, 100)}"> (add bg-elevated so canvas cannot bleed in)`,
      })
    }
  }

  return findings
}

export function checkSurfaceTokens(rootDir = process.cwd()) {
  const files = ROOTS.flatMap(r => walkVueFiles(path.join(rootDir, r)))
  const findings = []
  for (const full of files) {
    const rel = path.relative(rootDir, full).replace(/\\/g, '/')
    findings.push(...scanVueSource(fs.readFileSync(full, 'utf8'), rel))
  }
  return { filesScanned: files.length, findings }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { filesScanned, findings } = checkSurfaceTokens(process.cwd())
  if (findings.length > 0) {
    console.error(`Surface token guard failed (${findings.length} violations across ${filesScanned} files):`)
    for (const f of findings)
      console.error(`  [${f.rule}] ${f.file}:${f.line} — ${f.detail}`)
    process.exit(1)
  }
  console.log(`Surface token guard passed (${filesScanned} Vue files clean).`)
}
