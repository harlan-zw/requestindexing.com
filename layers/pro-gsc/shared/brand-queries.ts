// Brand-term matching for Search Console queries. Pure functions, no Vue, no
// server imports: the control bar's Brand facet, the query label's brand badge
// and any future server-side classifier all read one definition of "branded".
//
// Ported from nuxtseo.com `layers/pro-search/shared/brand-queries.ts`. Keep the
// matcher in step with it, so a branded count agrees across both dashboards.

export const MAX_BRAND_KEYWORDS = 3
export const MAX_BRAND_KEYWORD_LENGTH = 80

/** Lowercase, trim and collapse whitespace for a user or profile brand term. */
export function normalizeBrandKeyword(term: string): string {
  return term.toLowerCase().trim().replace(/\s+/g, ' ')
}

/** Fold to alphanumerics only: "Nuxt SEO", "nuxt-seo" and "nuxtseo" all align. */
export function foldBrandQuery(term: string): string {
  return normalizeBrandKeyword(term).replace(/[^a-z0-9]+/g, '')
}

/** Hostname-ish brand term with scheme and path stripped, dots preserved. */
function cleanHostLikeTerm(term: string): string {
  return normalizeBrandKeyword(term)
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0] ?? ''
}

/**
 * Variants used for broad brand reporting filters. Keeps the human spelling and
 * the folded spelling, plus the domain host and root-label forms.
 */
export function brandQueryVariants(term: string): string[] {
  const clean = cleanHostLikeTerm(term)
  if (!clean)
    return []

  const variants = new Set<string>([clean])
  const folded = foldBrandQuery(clean)
  if (folded)
    variants.add(folded)

  if (clean.includes('.')) {
    const firstLabel = clean.split('.')[0]
    if (firstLabel) {
      variants.add(firstLabel)
      const foldedFirstLabel = foldBrandQuery(firstLabel)
      if (foldedFirstLabel)
        variants.add(foldedFirstLabel)
    }
  }

  return [...variants]
}

interface NormalizeBrandKeywordsOptions {
  siteUrl?: string | null
  max?: number
}

function hostFromUrlLike(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed)
    return null
  try {
    return new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname.replace(/^www\./, '').toLowerCase()
  }
  catch {
    // Not a URL. The cleaned host-like form is still the best available answer,
    // so fall back to it rather than dropping the term.
    return cleanHostLikeTerm(trimmed).replace(/^www\./, '') || null
  }
}

/** Deduped lowercased brand terms, safe to persist or pass to a matcher. */
export function normalizeBrandKeywords(terms: readonly string[] | null | undefined, opts: NormalizeBrandKeywordsOptions = {}): string[] {
  const max = Math.max(0, opts.max ?? MAX_BRAND_KEYWORDS)
  const siteHost = opts.siteUrl ? hostFromUrlLike(opts.siteUrl) : null
  const out: string[] = []
  const seen = new Set<string>()

  for (const term of terms ?? []) {
    const normalized = normalizeBrandKeyword(term)
    if (!normalized || seen.has(normalized))
      continue
    if (siteHost && hostFromUrlLike(normalized) === siteHost)
      continue

    seen.add(normalized)
    out.push(normalized)
    if (out.length >= max)
      break
  }

  return out
}

function tokenSequence(term: string): string {
  return normalizeBrandKeyword(term).replace(/[^a-z0-9]+/g, ' ').trim()
}

/**
 * Exact brand intent: true only when the whole query is the brand term after
 * folding. Does not match modifiers such as "nuxt seo pricing".
 */
export function isExactBrandQuery(query: string | null | undefined, brandTerms: readonly string[] | null | undefined): boolean {
  const foldedQueries = new Set(
    brandQueryVariants(query ?? '')
      .map(foldBrandQuery)
      .filter(Boolean),
  )
  if (!foldedQueries.size)
    return false

  const exact = new Set(
    normalizeBrandKeywords(brandTerms)
      .flatMap(brandQueryVariants)
      .map(foldBrandQuery)
      .filter(Boolean),
  )
  return [...foldedQueries].some(q => exact.has(q))
}

// Escape regex metacharacters so a brand term matches literally.
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// One brand term variant as regex alternatives, in the subset RE2 and JS
// share: no lookaround. A long variant matches anywhere with optional
// punctuation or spacing between its letters, so "nuxtseo" catches "nuxt seo".
// A short one matches as whole tokens with any separator, so "h&m" catches
// "h & m", or as the whole query in any spelling, so "hp" catches "h.p.".
function brandVariantAlternatives(variant: string): string[] {
  const clean = normalizeBrandKeyword(variant)
  const literal = `(^|[^a-z0-9])${escapeRegex(clean)}($|[^a-z0-9])`
  const folded = foldBrandQuery(clean)
  // A term in another script ("яндекс") has no ASCII fold. It matches as
  // written, bounded like a short term.
  const alts = [...clean].some(char => char.charCodeAt(0) > 127) ? [literal] : []
  if (!folded)
    return alts
  const gappy = folded.split('').map(escapeRegex).join('[^a-z0-9]*')
  if (folded.length >= 4)
    return [...alts, gappy]
  // The whole query is the term in any spelling: "hp" catches "h.p.".
  const whole = `^[^a-z0-9]*${gappy}[^a-z0-9]*$`
  const tokens = tokenSequence(clean).split(' ').filter(Boolean)
  // "h&m" catches "h & m". A one-token term with punctuation ("c++", ".net")
  // keeps its punctuation, so "c++" never matches a bare "c".
  const bounded = tokens.length > 1
    ? `(^|[^a-z0-9])${tokens.map(escapeRegex).join('[^a-z0-9]+')}($|[^a-z0-9])`
    : literal
  return [...alts, bounded, whole]
}

// A short term's folded spelling ("c" of "c++", "hm" of "h&m") would match far
// more than the term. The spelled variant already covers the whole-query fold.
function shortTermVariants(term: string): string[] {
  const variants = brandQueryVariants(term)
  return variants.filter((variant) => {
    const folded = foldBrandQuery(variant)
    return folded.length >= 4 || !variants.some(other => other !== variant && other.length > variant.length && foldBrandQuery(other) === folded)
  })
}

/**
 * The one definition of a branded Search Console query: a regex over the
 * lowercased query, or `null` with no terms. The row brand tag and the Brand
 * facet both derive from it, so a query is branded on every surface or on
 * none. Every term passed counts: the saved-term limit belongs to the writer.
 */
export function brandQueryPattern(brandTerms: readonly string[] | null | undefined): string | null {
  const terms = brandTerms ?? []
  const variants = [...new Set(normalizeBrandKeywords(terms, { max: terms.length }).flatMap(shortTermVariants))]
  const alts = [...new Set(variants.flatMap(brandVariantAlternatives))]
  return alts.length ? `(${alts.join('|')})` : null
}

const brandRegExpCache = new Map<string, RegExp | null>()

function brandQueryRegExp(brandTerms: readonly string[] | null | undefined): RegExp | null {
  const key = (brandTerms ?? []).join('\n')
  if (brandRegExpCache.has(key))
    return brandRegExpCache.get(key)!
  const pattern = brandQueryPattern(brandTerms)
  const regExp = pattern ? new RegExp(pattern) : null
  // Term sets change rarely. A small bound keeps a long session from growing it.
  if (brandRegExpCache.size >= 64)
    brandRegExpCache.clear()
  brandRegExpCache.set(key, regExp)
  return regExp
}

/**
 * Broad brand reporting match: true when the query contains a brand term or
 * one of its folded or domain variants. Modifiers are included on purpose.
 * Same pattern as the Brand facet.
 */
export function isBroadBrandQuery(query: string | null | undefined, brandTerms: readonly string[] | null | undefined): boolean {
  if (!query)
    return false
  return brandQueryRegExp(brandTerms)?.test(query.toLowerCase()) ?? false
}

/** A branded query with extra intent words, for example "nuxt seo pricing". */
export function isBrandModifiedQuery(query: string | null | undefined, brandTerms: readonly string[] | null | undefined): boolean {
  return isBroadBrandQuery(query, brandTerms) && !isExactBrandQuery(query, brandTerms)
}

/**
 * Deterministic fallback brand candidates from a site URL and optional display
 * name. Used before a site profile names its own brand terms.
 */
export function deriveUrlBrandKeywords(url: string | null | undefined, siteName?: string | null): string[] {
  const terms = new Set<string>()
  const hostname = url ? hostFromUrlLike(url) : null
  if (hostname) {
    const label = hostname.split('.')[0]
    if (label)
      terms.add(label)

    const split = label
      ?.replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[-_]/g, ' ')
      .toLowerCase()
    if (split && split !== label)
      terms.add(split)
  }

  if (siteName)
    terms.add(siteName)

  return normalizeBrandKeywords([...terms], { siteUrl: url })
}
