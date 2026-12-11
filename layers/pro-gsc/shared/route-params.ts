/**
 * Read the page URL carried by a catch-all route. Vue Router already decodes
 * route parameters. A URL or absolute path may still have its own escapes,
 * which must survive an exact Google Search Console filter.
 *
 * A malformed percent sequence throws inside `decodeURIComponent`. Return the
 * raw value in that case: a link that cannot be decoded is still better read
 * as itself than as `null`.
 */
export function decodeRouteParam(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value.join('/') : value
  if (!raw)
    return null
  if (raw.startsWith('/') || /^https?:\/\//i.test(raw))
    return raw
  try {
    return decodeURIComponent(raw)
  }
  catch {
    return raw
  }
}
