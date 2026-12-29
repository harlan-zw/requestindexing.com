import type { GscdumpSitemapChangesResponse } from '@gscdump/contracts'
import type { IndexNowVerificationDiagnosticV1 } from '@gscdump/contracts/v1'
import { decodeDisplayPath } from './url-display'

export type IndexNowVerificationDiagnostic = IndexNowVerificationDiagnosticV1

export type IndexNowUnsupportedPlatform = 'blogger' | 'canva' | 'shopify' | 'squarespace' | 'wix' | 'wordpress-com'

export interface IndexNowUnsupportedHostNotice {
  readonly platform: IndexNowUnsupportedPlatform
  readonly title: string
  readonly detail: string
  readonly guidance: string
}

export type IndexNowWordPressPlugin = 'aioseo' | 'rank-math' | 'yoast' | 'indexnow'

export type IndexNowHostHint
  = | { readonly _tag: 'unsupported', readonly platform: 'wix' | 'canva' | 'blogger' | 'shopify' | 'squarespace' }
    | { readonly _tag: 'wordpress', readonly plugin: IndexNowWordPressPlugin, readonly existingKeyLocation: string | null }
    /** WordPress core with no known SEO plugin, so no existing key either. */
    | { readonly _tag: 'wordpress', readonly plugin: null, readonly existingKeyLocation: null }

export interface IndexNowWordPressNotice {
  readonly title: string
  readonly detail: string
  readonly existingKeyLocation: string | null
}

export interface IndexNowVerificationFailure {
  readonly title: string
  readonly detail: string
  readonly observed: string | null
  readonly suggestedHost: string | null
}

const BLOGGER_HOST_RE = /\.blogspot\.[a-z.]{2,}$/i
const CANVA_HOST_RE = /\.canva\.site$/i
const SHOPIFY_HOST_RE = /\.myshopify\.com$/i
const SQUARESPACE_HOST_RE = /\.squarespace\.com$/i
const WIX_HOST_RE = /\.(?:wixsite\.com|wixstudio\.(?:com|io))$/i
const WORDPRESS_COM_HOST_RE = /\.wordpress\.com$/i
const CHAT_BUILDER_HOST_RE = /\.(?:lovable\.app|bolt\.host|v0\.dev)$/i

export function unsupportedHostNoticeForPlatform(platform: IndexNowUnsupportedPlatform): IndexNowUnsupportedHostNotice {
  switch (platform) {
    case 'blogger':
      return {
        platform: 'blogger',
        title: 'Blogger hosts cannot serve root key files',
        detail: 'Blogger (blogspot.com) does not allow hosting a plain-text file at the site root, so IndexNow verification cannot pass on this host.',
        guidance: 'Import your site into Bing Webmaster Tools from Search Console to notify Bing, or move to a custom domain that serves root static files.',
      }
    case 'canva':
      return {
        platform: 'canva',
        title: 'Canva Websites cannot serve root key files',
        detail: 'Canva Websites (canva.site) block plain-text files at the site root, so IndexNow verification cannot pass on this host.',
        guidance: 'Import your site into Bing Webmaster Tools from Search Console to notify Bing, or move to a custom host that serves root static files.',
      }
    case 'shopify':
      return {
        platform: 'shopify',
        title: 'Shopify hosts cannot serve root key files',
        detail: 'Shopify does not allow hosting arbitrary plain-text files at the site root, so IndexNow verification cannot pass on this host.',
        guidance: 'Import your site into Bing Webmaster Tools from Search Console to notify Bing, or serve the root key file through a custom proxy.',
      }
    case 'squarespace':
      return {
        platform: 'squarespace',
        title: 'Squarespace hosts cannot serve root key files',
        detail: 'Squarespace does not allow hosting arbitrary plain-text files at the site root, so IndexNow verification cannot pass on this host.',
        guidance: 'Import your site into Bing Webmaster Tools from Search Console to notify Bing, or move to a custom host that serves root static files.',
      }
    case 'wix':
      return {
        platform: 'wix',
        title: 'Wix hosts cannot serve custom root key files',
        detail: 'Wix and Wix Studio block uploading plain-text files at the site root, so external IndexNow keys cannot verify on this host.',
        guidance: 'Turn on Wix\'s built-in IndexNow integration in Wix SEO settings, or import your site into Bing Webmaster Tools from Search Console.',
      }
    case 'wordpress-com':
      return {
        platform: 'wordpress-com',
        title: 'WordPress.com hosts cannot serve root key files',
        detail: 'Hosted WordPress.com subdomains (wordpress.com) do not allow serving a plain-text file at the site root, so IndexNow verification cannot pass on this host.',
        guidance: 'Import your site into Bing Webmaster Tools from Search Console to notify Bing, or move to a custom host that serves root static files.',
      }
  }
}

/** Detect hosted platforms that cannot serve root static `.txt` key files. */
export function detectUnsupportedIndexNowHost(host: string): IndexNowUnsupportedHostNotice | null {
  const normalized = host.trim().replace(/\.+$/, '')
  if (BLOGGER_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('blogger')
  if (CANVA_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('canva')
  if (SHOPIFY_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('shopify')
  if (SQUARESPACE_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('squarespace')
  if (WIX_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('wix')
  if (WORDPRESS_COM_HOST_RE.test(normalized))
    return unsupportedHostNoticeForPlatform('wordpress-com')
  return null
}

/** True when a host runs on an AI chat builder (Lovable, Bolt, v0). */
export function isChatBuilderHost(host: string): boolean {
  const normalized = host.trim().replace(/\.+$/, '')
  return CHAT_BUILDER_HOST_RE.test(normalized)
}

/**
 * Where the reader builds the Site, and so how they publish the key file.
 * gscdump.com asks for the platform first (harlan-zw/gscdump.com#1763). Hosts
 * that cannot serve a root key file (Blogger, Canva, Shopify, Squarespace, Wix, WordPress.com) get
 * their own notice instead of a platform, because no platform choice helps them.
 */
const WORDPRESS_CORE_SITEMAP_RE = /^wp-sitemap(?:-[\w-]+)?\.xml$/i

function sitemapFileName(path: string): string {
  const pathname = URL.parse(path)?.pathname ?? path
  return (pathname.split('/').filter(Boolean).at(-1) ?? '').toLowerCase()
}

/**
 * True when a Site's sitemap URLs show WordPress: core `wp-sitemap*.xml`, a
 * sitemap under `/wp-content/`, or the `post-sitemap.xml` and
 * `page-sitemap.xml` pair that WordPress SEO plugins write. Used when the
 * homepage refuses the host probe.
 */
export function detectWordPressSitemaps(paths: readonly string[]): boolean {
  const names = new Set(paths.map(sitemapFileName))
  if ([...names].some(name => WORDPRESS_CORE_SITEMAP_RE.test(name)))
    return true
  if (paths.some(path => (URL.parse(path)?.pathname ?? path).toLowerCase().startsWith('/wp-content/')))
    return true
  return names.has('post-sitemap.xml') && names.has('page-sitemap.xml')
}

export type IndexNowSetupMethod = 'agent' | 'chat-builder' | 'wordpress' | 'manual'

export interface IndexNowSetupMethodOption {
  readonly id: IndexNowSetupMethod
  readonly label: string
  /** The line under the label. Null for the manual choice, which names the file path itself. */
  readonly detail: string | null
}

/** COPY.md, IndexNow dashboard assets. In the order the page shows them. */
export const INDEXNOW_SETUP_METHODS: readonly IndexNowSetupMethodOption[] = [
  { id: 'agent', label: 'Coding agent', detail: 'Paste one prompt to create, deploy, and check the file.' },
  { id: 'chat-builder', label: 'Lovable / Bolt / v0', detail: 'Paste one prompt into your AI builder. No terminal needed.' },
  { id: 'wordpress', label: 'WordPress', detail: 'A plugin publishes the key file. No file upload needed.' },
  { id: 'manual', label: 'Add file yourself', detail: null },
]

/** COPY.md, IndexNow dashboard assets: the question above the platforms. */
export const INDEXNOW_SETUP_METHOD_QUESTION = 'Where do you build this Site?'

/**
 * The WordPress steps. Each plugin publishes its own key file at the site
 * root, so the reader only copies the plugin's key into Request Indexing.
 * COPY.md, IndexNow dashboard assets.
 */
export const INDEXNOW_WORDPRESS_STEPS: readonly string[] = [
  'In WordPress, install the official IndexNow plugin. If you use Rank Math, turn on its Instant Indexing module instead.',
  'Copy the IndexNow API key from the plugin settings. The plugin publishes the key file for you.',
  'Paste that key here, select Save key, then select Verify key.',
]

/**
 * COPY.md, IndexNow dashboard assets: beside Save key in a verified Site's key
 * editor, while the platform check runs.
 */
export const INDEXNOW_PLATFORM_CHECK_PENDING = 'Checking which platform builds this Site…'

/** COPY.md, IndexNow dashboard assets: opens the key field for the plugin key. */
export const INDEXNOW_WORDPRESS_PASTE_ACTION = 'Paste plugin key'

/**
 * COPY.md, IndexNow dashboard assets: the WordPress lines. The plugin
 * publishes the key file, so they never ask the reader to host or deploy one.
 */
export const INDEXNOW_WORDPRESS_COPY = {
  lead: 'Your WordPress plugin publishes the key file. Paste the plugin key below, then save and verify it.',
  saved: 'Key saved. Your plugin publishes the key file, so verify it now.',
  verify: 'Your plugin publishes the key file at this URL. Verify it here.',
  rail: 'Once your plugin key verifies, Request Indexing turns on automatic sending for sitemap updates.',
  /** The disclosure that holds the key field, where the plugin key goes. */
  keyDisclosure: 'Plugin key',
  keyField: 'Use the key from your IndexNow plugin settings.',
  /** Beside Save key while it waits for the plugin key. */
  saveHint: 'Paste the key from your IndexNow plugin to save it.',
} as const

/**
 * The platform the page opens on, from what the host tells us: WordPress the
 * host probe found (with or without an SEO plugin), or a chat builder hostname.
 * Anything else opens on manual file setup (`Add file yourself`). The reader's
 * own choice always wins over this.
 */
export function resolveIndexNowSetupMethod(input: { host: string | null | undefined, hint: IndexNowHostHint | null }): IndexNowSetupMethod {
  if (input.hint?._tag === 'wordpress')
    return 'wordpress'
  if (input.host && isChatBuilderHost(input.host))
    return 'chat-builder'
  return 'manual'
}

const WORDPRESS_PLUGIN_NAMES: Record<IndexNowWordPressPlugin, string> = {
  'aioseo': 'All in One SEO (AIOSEO)',
  'rank-math': 'Rank Math',
  'yoast': 'Yoast SEO',
  'indexnow': 'WordPress IndexNow',
}

/**
 * Concise guidance when a WordPress SEO or IndexNow plugin is detected. WordPress
 * with no plugin gets no note: the WordPress steps already say what to install.
 */
export function describeWordPressIndexNowNotice(
  hint: Extract<IndexNowHostHint, { _tag: 'wordpress' }>,
): IndexNowWordPressNotice | null {
  if (hint.plugin === null)
    return null
  const name = WORDPRESS_PLUGIN_NAMES[hint.plugin]
  if (hint.existingKeyLocation) {
    return {
      title: `${name} detected on this WordPress Site`,
      detail: `An existing IndexNow key file was found at ${hint.existingKeyLocation}. Paste that existing key below instead of creating a second one.`,
      existingKeyLocation: hint.existingKeyLocation,
    }
  }
  return {
    title: `${name} detected on this WordPress Site`,
    detail: `If ${name} already manages an IndexNow key in WordPress, paste that existing key below instead of creating a second one.`,
    existingKeyLocation: null,
  }
}

export function formatIndexNowDiagnostic(diagnostic: IndexNowVerificationDiagnostic | null | undefined): string | null {
  if (!diagnostic)
    return null
  const parts: string[] = []
  if (diagnostic.httpStatus != null)
    parts.push(`HTTP ${diagnostic.httpStatus}`)
  if (diagnostic.redirectTo)
    parts.push(`-> ${diagnostic.redirectTo}`)
  else if (diagnostic.contentType)
    parts.push(`(${diagnostic.contentType})`)
  return parts.length ? parts.join(' ') : null
}

export function describeIndexNowVerificationFailure(
  reason: string | null | undefined,
  host: string,
  diagnostic?: IndexNowVerificationDiagnostic | null,
): IndexNowVerificationFailure | null {
  if (!reason)
    return null
  const observed = formatIndexNowDiagnostic(diagnostic)
  const lowerHost = host.toLowerCase()
  switch (reason) {
    case 'key-file-redirected-www': {
      const target = lowerHost.startsWith('www.') ? null : `www.${lowerHost}`
      return {
        title: target ? `This URL redirects to ${target}` : 'Key file URL redirected to www',
        detail: target
          ? `IndexNow checks the exact host without following redirects. Switch IndexNow to ${target}, or serve the key file on ${host} directly.`
          : 'IndexNow checks the exact host without following redirects. Serve the key file without redirecting.',
        observed,
        suggestedHost: target,
      }
    }
    case 'key-file-redirected-apex': {
      const target = lowerHost.startsWith('www.') ? lowerHost.slice(4) : null
      return {
        title: target ? `This URL redirects to ${target}` : 'Key file URL redirected to apex',
        detail: target
          ? `IndexNow checks the exact host without following redirects. Switch IndexNow to ${target}, or serve the key file on ${host} directly.`
          : 'IndexNow checks the exact host without following redirects. Serve the key file without redirecting.',
        observed,
        suggestedHost: target,
      }
    }
    case 'key-file-redirected':
      return {
        title: 'Key file URL redirected',
        detail: 'IndexNow requires HTTP 200 on the exact host with no redirect. Serve the file directly without redirecting.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-not-found':
      return {
        title: 'Key file not found (HTTP 404)',
        detail: 'Confirm the file is deployed to your site root (such as public/<key>.txt) and opens directly in a browser, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-blocked':
      return {
        title: 'Verification request blocked',
        detail: 'Your firewall or host (such as Cloudflare WAF) blocked verification. Allow public GET requests to this key file URL, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-html':
      return {
        title: 'URL returned HTML instead of plain text',
        detail: 'Your site returned an HTML page (usually a 404 or SPA fallback). Serve only the raw key with Content-Type: text/plain.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-server-error':
      return {
        title: 'Site returned a server error',
        detail: 'Your host answered with a 5xx error while checking the key file. Retry once the site responds normally.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-unavailable':
      return {
        title: 'Key file is unavailable',
        detail: 'Publish it at the key location without redirects, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-empty':
      return {
        title: 'Key file is empty',
        detail: 'Add your key to the file, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-too-large':
      return {
        title: 'Key file contains too much data',
        detail: 'Keep only your key, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-mismatch':
      return {
        title: 'The key file does not match your saved key',
        detail: 'Replace its contents, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-file-unreachable':
      return {
        title: 'Key file could not be reached',
        detail: 'Check its public access, then verify again.',
        observed,
        suggestedHost: null,
      }
    case 'key-unavailable':
      return {
        title: 'Saved key could not be read',
        detail: 'Save your key again, then verify it.',
        observed,
        suggestedHost: null,
      }
    case 'invalid-key':
      return {
        title: 'IndexNow rejected the key',
        detail: 'Check the key file, then verify it again.',
        observed,
        suggestedHost: null,
      }
    case 'invalid-key-location':
      return {
        title: 'Invalid key location',
        detail: 'The key location must use HTTPS on this host. Check its address, then save the key.',
        observed,
        suggestedHost: null,
      }
    default:
      return {
        title: 'Key file verification failed',
        detail: 'Check the published key file, then verify again.',
        observed,
        suggestedHost: null,
      }
  }
}

export function decodeIndexNowKeyFilename(location: URL): string | null {
  const segment = location.pathname.split('/').at(-1)
  if (!segment)
    return null
  try {
    const name = decodeURIComponent(segment)
    // Encoded path separators and unsafe local names can still be served by a URL route.
    const safe = name.trim() === name && !name.endsWith('.') && !/[<>:"/\\|?*]/.test(name)
      && !Array.from(name).some(character => character.charCodeAt(0) < 32)
    return safe ? name : null
  }
  catch {
    // The URL parser accepts percent escapes that cannot be decoded as UTF-8.
    return null
  }
}

export interface IndexNowAgentPromptInput {
  readonly host: string
  readonly address: string
  readonly filename?: string | null
  readonly key?: string | null
  readonly requiresRouteHelp?: boolean
  readonly failureReason?: string | null
  readonly diagnostic?: IndexNowVerificationDiagnostic | null
}

function isSafePathSegment(segment: string): boolean {
  return Boolean(segment)
    && segment !== '.'
    && segment !== '..'
    && segment.trim() === segment
    && !segment.endsWith('.')
    && !/[<>:"/\\|?*]/.test(segment)
    && !Array.from(segment).some(character => character.charCodeAt(0) < 32)
}

function resolvePublicKeyFilePath(address: string, filename: string | null | undefined, requiresRouteHelp?: boolean): string | null {
  if (requiresRouteHelp)
    return null
  const parsed = URL.parse(address)
  if (!parsed)
    return filename && isSafePathSegment(filename) ? `public/${filename}` : null
  if (parsed.search || parsed.hash)
    return null
  // A trailing slash or an empty folder name has no static file to match.
  const rawSegments = parsed.pathname.split('/').slice(1)
  if (!rawSegments.length || rawSegments.some(segment => !segment))
    return null
  const decoded: string[] = []
  for (const raw of rawSegments) {
    try {
      const segment = decodeURIComponent(raw)
      if (!isSafePathSegment(segment))
        return null
      decoded.push(segment)
    }
    catch {
      return null
    }
  }
  return `public/${decoded.join('/')}`
}

/**
 * The file in a static site's `public` folder that serves the key location,
 * folders kept. Null when no static file can serve it, such as a location
 * with a query string, so the page and the prompts ask for a route instead.
 */
export function indexNowPublicKeyFilePath(address: string): string | null {
  return resolvePublicKeyFilePath(address, null)
}

/** How the reader places the key file. COPY.md, IndexNow dashboard assets. */
export type IndexNowKeyFilePlacement
  = | { readonly _tag: 'File', readonly shortPath: string, readonly publish: string }
    | { readonly _tag: 'Route', readonly detail: string, readonly publish: string }

const SHORT_KEY_FILE_NAME = 16

/** The placement lines for the Add file yourself choice and its steps. */
export function describeIndexNowKeyFilePlacement(file: { readonly address: string, readonly publicPath: string | null }): IndexNowKeyFilePlacement {
  if (!file.publicPath) {
    return {
      _tag: 'Route',
      detail: `Add a route that serves the key as plain text at ${promptPathWithQuery(file.address, null)}.`,
      publish: 'Serve this exact key as UTF-8 plain text at that URL.',
    }
  }
  const slash = file.publicPath.lastIndexOf('/')
  const folder = file.publicPath.slice(0, slash + 1)
  const name = file.publicPath.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const short = name.length > SHORT_KEY_FILE_NAME ? `${name.slice(0, 8)}…${dot > 0 ? name.slice(dot) : ''}` : name
  return {
    _tag: 'File',
    shortPath: `${folder}${short}`,
    publish: folder === 'public/'
      ? 'Publish the file at your site root so HTTPS returns only the key.'
      : 'Publish the file in that folder so HTTPS returns only the key.',
  }
}

function promptPathWithQuery(address: string, filename: string | null | undefined): string {
  const parsed = URL.parse(address)
  if (!parsed)
    return `/${filename ?? 'indexnow-key.txt'}`
  return `${parsed.pathname}${parsed.search}`
}

/**
 * Builds a copy-ready setup prompt for a coding agent (Claude Code, Cursor,
 * Codex, etc.) so the user can delegate IndexNow key-file setup in one paste.
 */
export function buildIndexNowAgentPrompt(input: IndexNowAgentPromptInput): string {
  const pathname = promptPathWithQuery(input.address, input.filename)
  const publicPath = resolvePublicKeyFilePath(input.address, input.filename, input.requiresRouteHelp)
  const failure = describeIndexNowVerificationFailure(input.failureReason, input.host, input.diagnostic)
  const failureLine = failure
    ? `Last verification check failed: ${failure.title}${failure.observed ? ` (${failure.observed})` : ''}. ${failure.detail}`
    : null

  if (input.key) {
    const placement = !publicPath
      ? `Add a route that serves this key as UTF-8 plain text (Content-Type: text/plain; charset=utf-8) at ${pathname}.`
      : `In Nuxt, Vite, Next.js, or Astro, save it at ${publicPath} so it is served at ${pathname}.`
    return [
      `Set up IndexNow key verification for ${input.host}.`,
      ...(failureLine ? ['', failureLine] : []),
      '',
      `1. Serve a UTF-8 plain-text file at ${input.address} (HTTP 200, no redirect) containing only this key (no HTML, quotes, or extra lines):`,
      input.key,
      `2. ${placement}`,
      '3. Deploy the change and verify the live response without following redirects:',
      `curl -i -sS '${input.address.replaceAll('\'', '\'\\\'\'')}'`,
      '4. Confirm HTTP 200 and that the body matches the key exactly, then return to Request Indexing to verify the key file.',
    ].join('\n')
  }

  return [
    `Fix IndexNow key verification for ${input.host}.`,
    ...(failureLine ? ['', failureLine] : []),
    '',
    `1. Serve a UTF-8 plain-text file (HTTP 200, no redirect, Content-Type: text/plain; charset=utf-8) at ${input.address}.`,
    '2. The file must contain only the exact IndexNow key saved for this Site (no HTML, quotes, or extra lines).',
    '3. Deploy the change and verify the live response without following redirects:',
    `curl -i -sS ${input.address}`,
    '4. Return to Request Indexing and click "Verify key".',
  ].join('\n')
}

/**
 * Builds a one-paste setup prompt for AI chat builders (Lovable, Bolt, v0)
 * that requires no shell or `curl` commands.
 */
export function buildIndexNowChatBuilderPrompt(input: IndexNowAgentPromptInput): string {
  const pathname = promptPathWithQuery(input.address, input.filename)
  const publicPath = resolvePublicKeyFilePath(input.address, input.filename, input.requiresRouteHelp)
  const failure = describeIndexNowVerificationFailure(input.failureReason, input.host, input.diagnostic)
  const failureLine = failure
    ? `Last verification check failed: ${failure.title}${failure.observed ? ` (${failure.observed})` : ''}. ${failure.detail}`
    : null

  if (input.key) {
    const fileInstruction = !publicPath
      ? `Serve a plain-text response (Content-Type: text/plain) at ${pathname} on ${input.host}.`
      : `Create a plain-text file at ${publicPath} so it is served at ${input.address}.`
    return [
      fileInstruction,
      ...(failureLine ? ['', failureLine] : []),
      '',
      'Put only this exact IndexNow key in the file, with no HTML, quotes, or extra lines:',
      input.key,
      '',
      `Publish the site, then open ${input.address} in a browser to confirm it shows only that key.`,
    ].join('\n')
  }

  const updateInstruction = publicPath
    ? `Place the file at ${publicPath} so ${pathname} returns only the saved IndexNow key, then publish the site and verify it in Request Indexing.`
    : `Serve ${pathname} as UTF-8 plain text returning only the saved IndexNow key, then publish the site and verify it in Request Indexing.`

  return [
    `Update the IndexNow key file at ${input.address} so it serves UTF-8 plain text (no HTML or redirect).`,
    ...(failureLine ? ['', failureLine] : []),
    '',
    updateInstruction,
  ].join('\n')
}

export interface IndexNowChangedUrlSampleItem {
  readonly url: string
  readonly path: string
  readonly kind: 'added' | 'removed'
  readonly timestamp: number
}

function formatSamplePath(url: string): string {
  const parsed = URL.parse(url)
  if (!parsed)
    return decodeDisplayPath(url)
  const pathname = decodeDisplayPath(parsed.pathname || '/')
  const search = parsed.search ? decodeDisplayPath(parsed.search) : ''
  return `${pathname}${search}`
}

export interface IndexNowChangedUrlSample {
  readonly items: readonly IndexNowChangedUrlSampleItem[]
  readonly totalChanged: number
  readonly days: number
  readonly hasMore: boolean
}

/**
 * Selects a newest-first sample of recently changed sitemap URLs to illustrate
 * what IndexNow Automatic sending would notify search engines about.
 */
export function indexNowChangedUrlSample(
  changes: GscdumpSitemapChangesResponse | null | undefined,
  options: { readonly limit?: number, readonly days?: number } = {},
): IndexNowChangedUrlSample | null {
  if (!changes)
    return null
  const limit = Math.max(1, options.limit ?? 3)
  const combined: IndexNowChangedUrlSampleItem[] = [
    ...changes.added.map(item => ({ url: item.url, path: formatSamplePath(item.url), kind: 'added' as const, timestamp: item.firstSeenAt })),
    ...changes.removed.map(item => ({ url: item.url, path: formatSamplePath(item.url), kind: 'removed' as const, timestamp: item.removedAt })),
  ].sort((left, right) => right.timestamp - left.timestamp)

  const seen = new Set<string>()
  const deduped: IndexNowChangedUrlSampleItem[] = []
  for (const item of combined) {
    if (seen.has(item.url))
      continue
    seen.add(item.url)
    deduped.push(item)
  }

  if (!deduped.length)
    return null

  const items = deduped.slice(0, limit)
  const summary = changes.summary
  const summaryTotal = summary ? summary.totalAdded + summary.totalRemoved + summary.totalUpdated : deduped.length
  const totalChanged = Math.max(deduped.length, summaryTotal)

  return {
    items,
    totalChanged,
    days: summary?.period.days ?? options.days ?? 30,
    hasMore: totalChanged > items.length,
  }
}
