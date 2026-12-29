<script setup lang="ts">
import type { IndexNowConnectionV1, IndexNowSubmissionReceiptV1 } from '@gscdump/contracts/v1/http'
import type { GscdumpV1OperationResponse } from '@gscdump/sdk/v1'
import type { IndexNowHostHint, IndexNowSetupMethod } from '#layers/indexing/shared/indexnow-onboarding'
import { indexNowConfigureV1Schema, indexNowKeyV1Schema, indexNowSubmitV1Schema } from '@gscdump/contracts/v1/http'
import { isGscdumpV1Error } from '@gscdump/sdk/v1'
import { formatGroupedNumber } from '@nuxtseo/design-system/app/composables/formatting'
import { createReusableTemplate, useClipboard, useEventListener, useMounted } from '@vueuse/core'
import { customAlphabet, nanoid } from 'nanoid'
import { computed, nextTick, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { useIndexNowConnection } from '#layers/indexing/app/composables/useSiteSubmissions'
import IndexNowAutomaticSending from '#layers/indexing/app/internal/components/indexing/IndexNowAutomaticSending.vue'
import {
  clearIndexNowDraftKey,
  resolveBrowserDraftKeyStorage,
  resolveIndexNowDraftKey,
  writeIndexNowDraftKey,
} from '#layers/indexing/app/utils/indexnow-draft-key'
import {
  buildIndexNowAgentPrompt,
  buildIndexNowChatBuilderPrompt,
  decodeIndexNowKeyFilename,
  describeIndexNowKeyFilePlacement,
  describeIndexNowVerificationFailure,
  describeWordPressIndexNowNotice,
  detectUnsupportedIndexNowHost,
  INDEXNOW_PLATFORM_CHECK_PENDING,
  INDEXNOW_SETUP_METHOD_QUESTION,
  INDEXNOW_SETUP_METHODS,
  INDEXNOW_WORDPRESS_COPY,
  INDEXNOW_WORDPRESS_PASTE_ACTION,
  INDEXNOW_WORDPRESS_STEPS,
  indexNowChangedUrlSample,
  indexNowPublicKeyFilePath,
  resolveIndexNowSetupMethod,
  unsupportedHostNoticeForPlatform,
} from '#layers/indexing/shared/indexnow-onboarding'
import { assessSubmissionPreviewRisk } from '#layers/indexing/shared/submission-preview-risk'
import { shouldTurnOnAutomaticSending } from '#layers/indexing/shared/submissions'
import { AUTOMATIC_SENDING_COPY, describeEmptyReceipts, EMPTY_RECEIPTS_COPY, INDEXNOW_RECEIPT_LABELS, SUBMISSIONS_COPY } from '#layers/indexing/shared/submissions-copy'
import { expandProSiteRoute, proSiteFeatureManifest } from '#layers/pro-features/shared/manifest'
import ProSiteHoldCard from '#layers/pro-gsc/app/components/pro/ProSiteHoldCard.vue'
import { useGscdumpQuery } from '#layers/pro-gsc/app/composables/useProGscdump/_internal'
import { useProGscdump } from '#layers/pro-gsc/app/composables/useProGscdump/useProGscdump'
import { useProGscdumpSitemapChanges } from '#layers/pro-gsc/app/composables/useProGscdump/useProGscdumpSitemaps'

definePageMeta({
  proTab: { feature: 'indexing', label: 'IndexNow', icon: 'i-ph-paper-plane-tilt-duotone', order: 45 },
  title: 'IndexNow',
})

interface KeyFile {
  readonly key: string
  readonly address: string
  readonly name: string
  /** The static file that serves the address, folders kept. Null when only a route can. */
  readonly publicPath: string | null
  readonly requiresRouteHelp: boolean
}

// One reading of a key location for the page and the prompts: a location in a
// folder keeps its folder, and one no static file can serve needs a route.
function keyFileFor(key: string, location: URL): KeyFile {
  const name = decodeIndexNowKeyFilename(location)
  const publicPath = indexNowPublicKeyFilePath(location.href)
  return {
    key,
    address: location.href,
    name: name ?? `${key}.txt`,
    publicPath,
    requiresRouteHelp: publicPath === null,
  }
}

interface SetupMethodMark {
  readonly label: string
  readonly icon: string
  /** Single-colour mark that follows the text colour. */
  readonly mono?: boolean
  /** Dark mark that needs inverting in dark mode. */
  readonly invertDark?: boolean
  /** A wide mark's box in place of the 16px square, so it stays legible. */
  readonly size?: string
}

/** Decorative platform logos beside each IndexNow setup choice; the label names the platform. */
const SETUP_METHOD_MARKS: Record<IndexNowSetupMethod, readonly SetupMethodMark[]> = {
  'agent': [
    { label: 'Claude Code', icon: 'i-logos-claude-icon' },
    { label: 'Codex', icon: 'i-logos-openai-icon', invertDark: true },
    { label: 'Cursor', icon: 'i-simple-icons-cursor', mono: true },
  ],
  'chat-builder': [
    { label: 'Lovable', icon: 'i-logos-lovable-icon' },
    { label: 'Bolt', icon: 'i-logos-bolt-icon', invertDark: true },
    { label: 'v0', icon: 'i-logos-v0', invertDark: true, size: 'h-3 w-[25px]' },
  ],
  'wordpress': [
    { label: 'WordPress', icon: 'i-logos-wordpress-icon', invertDark: true },
  ],
  'manual': [
    { label: 'Key file', icon: 'i-ph-file-text-duotone', mono: true },
  ],
}

const CODING_AGENT_MARKS = [
  { label: 'Claude Code', icon: 'i-logos-claude-icon' },
  { label: 'Codex', icon: 'i-logos-openai-icon', invertDark: true },
  { label: 'Cursor', icon: 'i-simple-icons-cursor', mono: true },
  { label: 'Copilot', icon: 'i-logos-github-copilot', invertDark: true },
  { label: 'OpenCode', icon: 'i-simple-icons-opencode', mono: true },
] as const

const INDEXNOW_ENGINES = [
  { name: 'Bing', icon: 'bing' },
  { name: 'Yandex', icon: 'i-logos-yandex-ru' },
  { name: 'Naver', icon: 'i-simple-icons-naver' },
] as const

const { siteId, gscdumpSiteId, site, hold } = useSite('IndexNow')
const teamSiteUrls = useTeamSiteUrls(() => site.value?.teamId)
const engineId = computed(() => gscdumpSiteId.value ?? undefined)
const gscdump = useProGscdump()
const { isAdmin } = useCaller()
const teamPolicy = useTeamPolicy(() => site.value?.teamId)
const canWrite = computed(() => isAdmin.value || teamPolicy.can('write-data'))
const { copy: copyPrompt, copied: promptCopied } = useClipboard({ copiedDuring: 2000 })

const editingKey = ref(false)
const key = ref('')
const keyLocation = ref('')
const customAddressOpen = ref(false)
const hostHint = shallowRef<IndexNowHostHint | null>(null)
const pickedMethod = ref<IndexNowSetupMethod | null>(null)
const methodQuestionId = useId()
const keyInputId = useId()
const savedFile = shallowRef<KeyFile | null>(null)
const createKey = customAlphabet('0123456789abcdef', 32)
const urlInput = ref('')
const urls = computed(() => [...new Set(urlInput.value.split(/\r?\n/).map(url => url.trim()).filter(Boolean))])
const receiptOffset = ref(0)
const mounted = useMounted()

const connection = useIndexNowConnection(engineId)
const receipts = useGscdumpQuery<GscdumpV1OperationResponse<'partner.sites.indexing.indexnow.submissions.list'>['data']>(
  () => `indexnow:receipts:${engineId.value ?? ''}:${receiptOffset.value}`,
  engineId,
  (siteId, client) => client.listSiteIndexNowSubmissionReceipts({ params: { siteId }, query: { limit: 20, offset: receiptOffset.value } }, true),
  [receiptOffset],
)
const setup = computed(() => connection.data.value)
// A held Site has no registered host identity, so its IndexNow reads fail
// behind the scope check. The lifecycle hold names the reason; the page shows
// it in place of the setup and the receipts.
const heldHold = computed(() => connection.error.value ? hold.value : null)
// The platform opens on what the host tells us (a WordPress plugin, a chat
// builder hostname). A choice the reader makes wins, even when the host
// probe answers after it. A verified Site's key editor offers no choice, so
// a hint it reads becomes the choice (see the hint watch below).
const setupMethod = computed(() => pickedMethod.value ?? resolveIndexNowSetupMethod({ host: setup.value?.host, hint: hostHint.value }))
// The WordPress plugin publishes the key file, so the page never asks the
// reader to host, download, or deploy one.
const pluginPublishesKey = computed(() => setupMethod.value === 'wordpress')
// The generated key never reaches the plugin, so on WordPress Save waits until
// the reader enters the plugin's key.
const keyEntered = ref(false)
const awaitingPluginKey = computed(() => pluginPublishesKey.value && !keyEntered.value)
// A verified Site reads its platform only when its key editor opens. Until
// that check settles, the editor cannot tell a WordPress Site, so it offers
// no generated key and saves nothing. A failed check settles to no hint.
const hintPending = ref(false)
// A platform the reader picks in the verified key editor wins over the check,
// even when the check answers later, as in setup.
const pickedInEditor = ref(false)
const keyEditorWaitsForHint = computed(() => setup.value?._tag === 'connected' && editingKey.value && hintPending.value && !pickedInEditor.value)
// The generated key file, the platform choice, and its steps: one block for
// setup and for a verified Site's key editor.
const [DefineKeySetup, ReuseKeySetup] = createReusableTemplate()
const emptyReceiptsDetail = computed(() => describeEmptyReceipts(setup.value))
const unconfiguredEngineId = computed(() =>
  engineId.value && setup.value && setup.value._tag !== 'connected' ? engineId.value : undefined,
)
const sitemapChanges = useProGscdumpSitemapChanges(unconfiguredEngineId, 30)
const changedUrlSample = computed(() => indexNowChangedUrlSample(sitemapChanges.data.value, { limit: 3 }))

const previewConfirmed = ref(false)
const previewRisk = computed(() => {
  const host = setup.value?.host || site.value?.url || ''
  return host ? assessSubmissionPreviewRisk(host, teamSiteUrls.value) : null
})

const showKeyForm = computed(() => Boolean(setup.value) && (setup.value?._tag === 'disconnected' || editingKey.value))
const trimmedKey = computed(() => key.value.trim())
const siteHost = computed(() => setup.value ? URL.parse(`https://${setup.value.host}/`)?.host ?? null : null)
const defaultKeyLocation = computed(() => siteHost.value && indexNowKeyV1Schema.safeParse(trimmedKey.value).success
  ? `https://${siteHost.value}/${trimmedKey.value}.txt`
  : '')

const draft = computed(() => {
  const customAddress = keyLocation.value.trim()
  const parsed = indexNowConfigureV1Schema.safeParse({
    key: trimmedKey.value,
    ...(customAddress ? { keyLocation: customAddress } : {}),
  })
  if (!parsed.success) {
    const field = parsed.error.issues.some(issue => issue.path[0] === 'key') ? 'key' : 'keyLocation'
    return { _tag: 'invalid', field } as const
  }
  const location = URL.parse(parsed.data.keyLocation ?? defaultKeyLocation.value)
  if (!location || location.host !== siteHost.value)
    return { _tag: 'invalid', field: 'keyLocation' } as const

  const file = keyFileFor(parsed.data.key, location)
  return { _tag: 'ready', file, placement: describeIndexNowKeyFilePlacement(file) } as const
})

const publishedKeyLocation = computed(() => setup.value && setup.value._tag !== 'disconnected' ? setup.value.keyLocation : null)
const storedAddress = computed(() => publishedKeyLocation.value ? URL.parse(publishedKeyLocation.value)?.href ?? publishedKeyLocation.value : null)
/** How it works names the saved key location once a key is saved, else the root placeholder. */
const railKeyLocation = computed(() => {
  const host = setup.value?.host ?? ''
  const address = storedAddress.value
  return address
    ? { title: address, label: address.replace(/^https?:\/\//i, '') }
    : { title: `https://${host}/<key>.txt`, label: `${host}/<key>.txt` }
})
const savedDownload = computed(() => {
  const file = savedFile.value
  return setup.value?._tag === 'verification-required' && file?.address === storedAddress.value ? file : null
})
const setupChanged = computed(() => Boolean(key.value.trim()) || (Boolean(keyLocation.value.trim()) && keyLocation.value.trim() !== publishedKeyLocation.value))
const canSubmit = computed(() => canWrite.value && setup.value?._tag === 'connected' && !connection.error.value && !setupChanged.value && urls.value.length > 0 && urls.value.length <= 1000 && (!previewRisk.value?.risky || previewConfirmed.value))

const draftAgentPrompt = computed(() => {
  if (!setup.value || draft.value._tag !== 'ready')
    return ''
  return buildIndexNowAgentPrompt({
    host: setup.value.host,
    address: draft.value.file.address,
    filename: draft.value.file.name,
    key: draft.value.file.key,
    requiresRouteHelp: draft.value.file.requiresRouteHelp,
  })
})

const draftChatBuilderPrompt = computed(() => {
  if (!setup.value || draft.value._tag !== 'ready')
    return ''
  return buildIndexNowChatBuilderPrompt({
    host: setup.value.host,
    address: draft.value.file.address,
    filename: draft.value.file.name,
    key: draft.value.file.key,
    requiresRouteHelp: draft.value.file.requiresRouteHelp,
  })
})

const deterministicUnsupportedHost = computed(() =>
  setup.value && setup.value._tag !== 'connected'
    ? detectUnsupportedIndexNowHost(setup.value.host)
    : null,
)

const advisoryUnsupportedHost = computed(() => {
  if (deterministicUnsupportedHost.value || !setup.value || setup.value._tag === 'connected')
    return null
  if (hostHint.value?._tag === 'unsupported')
    return unsupportedHostNoticeForPlatform(hostHint.value.platform)
  return null
})

const unsupportedHostNotice = computed(() => deterministicUnsupportedHost.value ?? advisoryUnsupportedHost.value)

const wordPressNotice = computed(() => {
  if (!setup.value || setup.value._tag === 'connected' || hostHint.value?._tag !== 'wordpress')
    return null
  return describeWordPressIndexNowNotice(hostHint.value)
})
const verificationFailure = computed(() => {
  if (setup.value?._tag !== 'verification-required')
    return null
  return describeIndexNowVerificationFailure(
    setup.value.reason,
    setup.value.host,
    setup.value.diagnostic ?? null,
  )
})
const automaticSendingPaused = computed(() =>
  setup.value?._tag === 'verification-required'
  && setup.value.automaticSending._tag === 'on'
  && Boolean(setup.value.reason),
)

const verificationAgentPrompt = computed(() => {
  if (!setup.value || !storedAddress.value)
    return ''
  const promptInput = {
    host: setup.value.host,
    address: storedAddress.value,
    filename: savedDownload.value?.name ?? null,
    key: savedDownload.value?.key ?? null,
    requiresRouteHelp: savedDownload.value?.requiresRouteHelp ?? false,
    failureReason: setup.value._tag === 'verification-required' ? setup.value.reason : null,
    diagnostic: setup.value._tag === 'verification-required' ? (setup.value.diagnostic ?? null) : null,
  }
  return setupMethod.value === 'chat-builder'
    ? buildIndexNowChatBuilderPrompt(promptInput)
    : buildIndexNowAgentPrompt(promptInput)
})

// A repeated attempt for the same batch keeps its key after a network failure.
// Editing the batch produces a fresh key, so the engine can deduplicate retries.
let batch: { fingerprint: string, idempotencyKey: string } | undefined
let lastAutoCheckAt = 0

type ActionState
  = | { _tag: 'idle' }
    | { _tag: 'busy', action: 'save' | 'verify' | 'submit' | 'switch-host' }
    | { _tag: 'error', message: string }
    | { _tag: 'message', message: string }
const action = ref<ActionState>({ _tag: 'idle' })
const busy = computed(() => action.value._tag === 'busy')

function downloadUrl(file: KeyFile) {
  return `data:text/plain;charset=utf-8,${encodeURIComponent(file.key)}`
}

function ensureInitialKey() {
  const siteId = engineId.value
  if (!siteId || !canWrite.value || busy.value || editingKey.value || setup.value?._tag !== 'disconnected' || deterministicUnsupportedHost.value || key.value.trim())
    return
  key.value = resolveIndexNowDraftKey(siteId, createKey, resolveBrowserDraftKeyStorage())
}

// The verified key editor offers no platform choice, so a hint, read now or
// before, wins over a choice from setup and holds through the save. With no
// hint, the earlier choice stands.
function applyKeyEditorHint(tag: string | undefined, editing: boolean, host: string) {
  if (tag === 'connected' && editing && hostHint.value && !pickedInEditor.value)
    pickedMethod.value = resolveIndexNowSetupMethod({ host, hint: hostHint.value })
}

onMounted(() => {
  const currentEngineId = engineId.value
  if (currentEngineId && setup.value && setup.value._tag !== 'disconnected')
    clearIndexNowDraftKey(currentEngineId, resolveBrowserDraftKeyStorage())
  ensureInitialKey()

  watch([() => siteId.value, () => setup.value?._tag, () => setup.value?.host, editingKey], async ([id, tag, host, editing], prev, onCleanup) => {
    // A save, a verification, or the key editor moves the setup state, not
    // the Site or host, so the hint stays.
    const sameTarget = prev?.[0] === id && prev?.[2] === host
    hintPending.value = false
    if (!sameTarget)
      hostHint.value = null
    // A verified Site needs the hint only in its key editor, so a WordPress
    // Site is asked for its plugin key there too.
    if (!id || (tag === 'connected' && !editing) || !host || detectUnsupportedIndexNowHost(host))
      return
    if (sameTarget && hostHint.value) {
      applyKeyEditorHint(tag, editing, host)
      return
    }
    if (typeof $fetch !== 'function')
      return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    hintPending.value = true
    const res = await $fetch<{ hint?: IndexNowHostHint | null }>(
      `/api/pro/sites/${encodeURIComponent(id)}/indexnow-host-hints`,
      { signal: controller.signal },
    ).catch(() => {
      // Advisory platform hint; IndexNow setup stays usable when the probe fails or aborts.
      return null
    })
    if (controller.signal.aborted || siteId.value !== id)
      return
    hostHint.value = res?.hint ?? null
    hintPending.value = false
    applyKeyEditorHint(tag, editing, host)
  }, { immediate: true })
})

watch(() => setup.value?._tag, (tag) => {
  const siteId = engineId.value
  if (tag === 'disconnected')
    ensureInitialKey()
  else if (tag && siteId)
    clearIndexNowDraftKey(siteId, resolveBrowserDraftKeyStorage())
  if (tag !== 'verification-required' || storedAddress.value !== savedFile.value?.address)
    savedFile.value = null
})

watch(key, (next) => {
  const siteId = engineId.value
  if (!siteId || editingKey.value || setup.value?._tag !== 'disconnected')
    return
  const trimmed = next.trim()
  if (trimmed)
    writeIndexNowDraftKey(siteId, trimmed, resolveBrowserDraftKeyStorage())
})

function generateKey() {
  if (!canWrite.value || busy.value)
    return
  const next = createKey()
  key.value = next
  keyEntered.value = false
  if (engineId.value && !editingKey.value && setup.value?._tag === 'disconnected')
    writeIndexNowDraftKey(engineId.value, next, resolveBrowserDraftKeyStorage())
  action.value = { _tag: 'idle' }
}

function generateAndCopyPrompt(mode: 'agent' | 'chat-builder' = 'agent') {
  if (!canWrite.value || busy.value)
    return
  if (draft.value._tag !== 'ready') {
    const next = createKey()
    key.value = next
    keyEntered.value = false
    if (engineId.value && !editingKey.value && setup.value?._tag === 'disconnected')
      writeIndexNowDraftKey(engineId.value, next, resolveBrowserDraftKeyStorage())
  }
  void nextTick(() => {
    const text = mode === 'chat-builder' ? draftChatBuilderPrompt.value : draftAgentPrompt.value
    if (text)
      void copyPrompt(text)
  })
}

function useExistingWordPressKey() {
  customAddressOpen.value = true
  if (wordPressNotice.value?.existingKeyLocation && !keyLocation.value.trim())
    keyLocation.value = wordPressNotice.value.existingKeyLocation
}

// Chromium keeps a just-opened <details> body out of focus for a frame or
// two, while the disclosure's content-visibility transition starts. A focus()
// in the same tick, after one frame, or on the `toggle` event does nothing.
const KEY_FIELD_FRAME_LIMIT = 10

function canFocus(input: HTMLInputElement) {
  return typeof input.checkVisibility !== 'function' || input.checkVisibility()
}

// The WordPress platform: open the key field and select the generated key, so
// the plugin's key replaces it on paste.
async function openPluginKeyField() {
  useExistingWordPressKey()
  await nextTick()
  const input = document.getElementById(keyInputId)
  if (!(input instanceof HTMLInputElement))
    return
  for (let frame = 0; frame < KEY_FIELD_FRAME_LIMIT && !canFocus(input); frame++)
    await new Promise(resolve => requestAnimationFrame(resolve))
  input.focus()
  input.select()
}

// The platforms are one radio group: one tab stop on the checked platform,
// and the arrow keys, Home, and End move the choice (WAI-ARIA radio group).
const SETUP_METHOD_KEY_STEPS: Record<string, (index: number, count: number) => number> = {
  ArrowRight: index => index + 1,
  ArrowDown: index => index + 1,
  ArrowLeft: index => index - 1,
  ArrowUp: index => index - 1,
  Home: () => 0,
  End: (_, count) => count - 1,
}

function moveSetupMethod(event: KeyboardEvent, current: IndexNowSetupMethod) {
  const step = SETUP_METHOD_KEY_STEPS[event.key]
  if (!step)
    return
  event.preventDefault()
  const ids = INDEXNOW_SETUP_METHODS.map(method => method.id)
  const next = ids[(step(ids.indexOf(current), ids.length) + ids.length) % ids.length]!
  choosePlatform(next)
  const group = (event.currentTarget as HTMLElement | null)?.closest('[role="radiogroup"]')
  group?.querySelector<HTMLElement>(`[data-method="${next}"]`)?.focus()
}

function choosePlatform(method: IndexNowSetupMethod) {
  pickedMethod.value = method
  if (setup.value?._tag === 'connected' && editingKey.value)
    pickedInEditor.value = true
}

function openKeyEditor() {
  if (!canWrite.value || busy.value)
    return
  pickedInEditor.value = false
  // A verified Site's editor starts from a generated key, as setup does, so
  // the platform choice and its steps show at once. On WordPress, Save still
  // waits for the plugin key.
  if (setup.value?._tag === 'connected' && !key.value.trim()) {
    key.value = createKey()
    keyEntered.value = false
  }
  editingKey.value = true
  customAddressOpen.value = true
  action.value = { _tag: 'idle' }
}

function closeKeyEditor() {
  if (busy.value)
    return
  editingKey.value = false
  key.value = ''
  keyEntered.value = false
  keyLocation.value = ''
  customAddressOpen.value = false
  action.value = { _tag: 'idle' }
}

const reasonMessages: Record<string, string> = {
  'invalid-key-location': 'The key location must use HTTPS on this host. Check its address, then save the key.',
  'key-file-redirected-www': 'The key file URL redirected to www. Switch IndexNow to the www host or serve the file without redirecting.',
  'key-file-redirected-apex': 'The key file URL redirected to the apex host. Switch IndexNow to the apex host or serve the file without redirecting.',
  'key-file-redirected': 'The key file URL redirected. Serve the file directly with HTTP 200 and no redirect, then verify again.',
  'key-file-not-found': 'The key file returned HTTP 404. Confirm it is deployed at the key location, then verify again.',
  'key-file-blocked': 'The key file request was blocked (HTTP 401 or 403). Allow public GET access to the key file, then verify again.',
  'key-file-html': 'The key file URL returned HTML instead of plain text. Serve only your key as text/plain, then verify again.',
  'key-file-server-error': 'Your site returned a 5xx server error while checking the key file. Retry once the site responds normally.',
  'key-file-unavailable': 'The key file is unavailable. Publish it at the key location, then verify again.',
  'key-file-empty': 'The key file is empty. Add your key to the file, then verify again.',
  'key-file-too-large': 'The key file contains too much data. Keep only your key, then verify again.',
  'key-file-mismatch': 'The key file does not match your saved key. Replace its contents, then verify again.',
  'key-file-unreachable': 'The key file could not be reached. Check its public access, then verify again.',
  'key-unavailable': 'The saved key could not be read. Save your key again, then verify it.',
  'connection-changed': 'The key changed after submission. Verify your current key before submitting again.',
  'retry-budget-exhausted': 'IndexNow could not accept the notification after several attempts. Automatic retries have ended. Try again later.',
  'invalid-key': 'IndexNow rejected the key. Check the key file, then verify it again.',
  'invalid-request': 'IndexNow rejected the notification. Check the submitted URLs and key location.',
  'rate-limited': 'IndexNow limited this submission. Check the receipt outcome before submitting again.',
  'service-unavailable': 'IndexNow is unavailable. Check the receipt outcome before submitting again.',
  'network-error': 'The engine could not reach IndexNow. Check the receipt outcome before submitting again.',
  'unexpected-response': 'IndexNow returned an unexpected response. Check the receipt outcome before submitting again.',
  'key-validation-pending': 'IndexNow is checking the key. Refresh receipts later.',
}

function reasonMessage(reason: string) {
  return reasonMessages[reason] ?? 'IndexNow could not finish this action. Check your setup, then retry.'
}

function errorMessage(error: unknown): string {
  return isGscdumpV1Error(error) ? (reasonMessages[error.message] ?? error.message) : 'IndexNow could not respond. Retry the action.'
}

const receiptLabels = INDEXNOW_RECEIPT_LABELS

function enterKey(value: string | undefined) {
  key.value = value ?? ''
  keyEntered.value = true
}

async function saveKey() {
  const siteId = engineId.value
  if (!siteId || !canWrite.value || busy.value || !key.value.trim() || awaitingPluginKey.value || keyEditorWaitsForHint.value)
    return
  const currentDraft = { key: key.value, keyLocation: keyLocation.value }
  const parsed = indexNowConfigureV1Schema.safeParse({ key: key.value.trim(), ...(keyLocation.value.trim() ? { keyLocation: keyLocation.value.trim() } : {}) })
  if (!parsed.success) {
    customAddressOpen.value = true
    action.value = { _tag: 'error', message: parsed.error.issues.some(issue => issue.path[0] === 'key')
      ? 'Use 8 to 128 letters, numbers, or hyphens for the key.'
      : 'The key location must use HTTPS. Check its address before saving.' }
    return
  }
  const locationUrl = URL.parse(parsed.data.keyLocation ?? (siteHost.value ? `https://${siteHost.value}/${parsed.data.key}.txt` : ''))
  const pendingFile: KeyFile | null = locationUrl ? keyFileFor(parsed.data.key, locationUrl) : null
  action.value = { _tag: 'busy', action: 'save' }
  const result = await gscdump.configureSiteIndexNowConnection({
    params: { siteId },
    body: parsed.data,
  }, true).then(data => ({ _tag: 'ok' as const, data })).catch((error: unknown) => ({ _tag: 'error' as const, error }))
  if (engineId.value !== siteId)
    return
  if (result._tag === 'error') {
    action.value = { _tag: 'error', message: errorMessage(result.error) }
    return
  }
  clearIndexNowDraftKey(siteId, resolveBrowserDraftKeyStorage())
  savedFile.value = pendingFile
  connection.data.value = result.data
  if (key.value === currentDraft.key && keyLocation.value === currentDraft.keyLocation) {
    key.value = ''
    keyLocation.value = ''
    keyEntered.value = false
    editingKey.value = false
    customAddressOpen.value = false
  }
  action.value = { _tag: 'message', message: pluginPublishesKey.value ? INDEXNOW_WORDPRESS_COPY.saved : 'Key saved. Publish the key file, then verify it.' }
}

async function completeVerification(
  siteId: string,
  before: IndexNowConnectionV1 | undefined,
  verified: Extract<IndexNowConnectionV1, { _tag: 'connected' }>,
) {
  if (previewRisk.value?.risky && !previewConfirmed.value) {
    action.value = { _tag: 'message', message: 'Key verified. Automatic sending stayed off because this looks like a staging or preview URL.' }
    return
  }
  if (!shouldTurnOnAutomaticSending(before, verified)) {
    action.value = { _tag: 'message', message: AUTOMATIC_SENDING_COPY.verified }
    return
  }
  // gscdump leaves automatic sending off; Request Indexing turns it on once a
  // key verifies (gscdump.com ADR-0031, section 2.3). A failure here never
  // undoes the verification: the switch below stays off and says so.
  const turnedOn = await gscdump.updateSiteIndexNowAutomaticSending({ params: { siteId }, body: { automaticSending: 'on' } }, true)
    .then(data => ({ _tag: 'ok' as const, data }))
    .catch((error: unknown) => ({ _tag: 'error' as const, error }))
  if (engineId.value !== siteId)
    return
  if (turnedOn._tag === 'error') {
    action.value = { _tag: 'message', message: AUTOMATIC_SENDING_COPY.verifiedTurnOnFailed }
    return
  }
  connection.data.value = turnedOn.data
  action.value = { _tag: 'message', message: turnedOn.data._tag !== 'disconnected' && turnedOn.data.automaticSending._tag === 'on' ? AUTOMATIC_SENDING_COPY.verifiedTurnedOn : AUTOMATIC_SENDING_COPY.verified }
}

async function verifyKey() {
  const siteId = engineId.value
  if (!siteId || !canWrite.value || busy.value || !publishedKeyLocation.value || setupChanged.value)
    return
  action.value = { _tag: 'busy', action: 'verify' }
  const before = connection.data.value
  const result = await gscdump.verifySiteIndexNowConnection({ params: { siteId } }, true)
    .then(data => ({ _tag: 'ok' as const, data }))
    .catch((error: unknown) => ({ _tag: 'error' as const, error }))
  if (engineId.value !== siteId)
    return
  if (result._tag === 'error') {
    action.value = { _tag: 'error', message: errorMessage(result.error) }
    return
  }
  connection.data.value = result.data
  if (result.data._tag !== 'connected') {
    action.value = { _tag: 'error', message: result.data._tag === 'verification-required' && result.data.reason ? reasonMessage(result.data.reason) : 'Key verification failed. Check the published file, then verify it again.' }
    return
  }
  await completeVerification(siteId, before, result.data)
}

async function switchToSuggestedHost(targetHost: string) {
  const siteId = engineId.value
  if (!siteId || !canWrite.value || busy.value)
    return
  const before = connection.data.value
  action.value = { _tag: 'busy', action: 'switch-host' }
  const result = await gscdump.switchSiteIndexNowHost({
    params: { siteId },
    body: { host: targetHost },
  }, true).then(data => ({ _tag: 'ok' as const, data })).catch((error: unknown) => ({ _tag: 'error' as const, error }))
  if (engineId.value !== siteId)
    return
  if (result._tag === 'error') {
    action.value = { _tag: 'error', message: errorMessage(result.error) }
    return
  }
  clearIndexNowDraftKey(siteId, resolveBrowserDraftKeyStorage())
  if (savedFile.value && result.data._tag !== 'disconnected') {
    savedFile.value = {
      ...savedFile.value,
      address: result.data.keyLocation,
    }
  }
  connection.data.value = result.data
  key.value = ''
  keyLocation.value = ''
  editingKey.value = false
  customAddressOpen.value = false
  if (result.data._tag === 'connected') {
    await completeVerification(siteId, before, result.data)
    return
  }
  if (result.data._tag === 'verification-required' && result.data.reason) {
    action.value = { _tag: 'error', message: reasonMessage(result.data.reason) }
    return
  }
  action.value = { _tag: 'message', message: `Switched IndexNow host to ${targetHost}. Publish the key file, then verify it.` }
}

if (typeof document !== 'undefined') {
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible')
      return
    if (!canWrite.value || busy.value || editingKey.value || setupChanged.value || setup.value?._tag !== 'verification-required')
      return
    const now = Date.now()
    if (now - lastAutoCheckAt < 30_000)
      return
    lastAutoCheckAt = now
    void verifyKey()
  })
}

const submissionsRoute = computed(() => expandProSiteRoute(proSiteFeatureManifest['indexing.submissions'].route, siteId.value))
const sitemapsRoute = computed(() => expandProSiteRoute(proSiteFeatureManifest['indexing.sitemaps'].route, siteId.value))

async function submitUrls() {
  const siteId = engineId.value
  if (!siteId || !canWrite.value || busy.value || !canSubmit.value)
    return
  const currentDraft = urlInput.value
  const fingerprint = JSON.stringify(urls.value)
  if (batch?.fingerprint !== fingerprint)
    batch = { fingerprint, idempotencyKey: nanoid() }
  const parsed = indexNowSubmitV1Schema.safeParse({ urls: urls.value, idempotencyKey: batch.idempotencyKey })
  if (!parsed.success) {
    action.value = { _tag: 'error', message: 'Each URL must include its full address. Check the URLs before submitting.' }
    return
  }
  action.value = { _tag: 'busy', action: 'submit' }
  const result = await gscdump.submitSiteIndexNow({ params: { siteId }, body: parsed.data }, true)
    .then(data => ({ _tag: 'ok' as const, data }))
    .catch((error: unknown) => ({ _tag: 'error' as const, error }))
  if (engineId.value !== siteId)
    return
  if (result._tag === 'error') {
    action.value = { _tag: 'error', message: errorMessage(result.error) }
    return
  }
  action.value = { _tag: 'message', message: `Submission recorded: ${receiptLabels[result.data.submissionReceipt._tag]}.` }
  if (urlInput.value === currentDraft)
    urlInput.value = ''
  batch = undefined
  lastAutoCheckAt = 0
  receiptOffset.value = 0
  await refreshIndexNow()
}

async function refreshIndexNow() {
  await Promise.all([connection.refresh(), receipts.refresh()])
}

watch(engineId, () => {
  editingKey.value = false
  key.value = ''
  keyLocation.value = ''
  keyEntered.value = false
  customAddressOpen.value = false
  pickedMethod.value = null
  hostHint.value = null
  savedFile.value = null
  urlInput.value = ''
  previewConfirmed.value = false
  batch = undefined
  lastAutoCheckAt = 0
  receiptOffset.value = 0
  action.value = { _tag: 'idle' }
  ensureInitialKey()
})

function receiptColor(receipt: IndexNowSubmissionReceiptV1) {
  if (receipt._tag === 'accepted')
    return 'success' as const
  if (receipt._tag === 'rejected' || receipt._tag === 'failed')
    return 'error' as const
  return 'neutral' as const
}
function formatDate(value: string) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
</script>

<template>
  <ProPageStates>
    <!-- Defined inside the root, so the page keeps one root element for its
         transition. -->
    <DefineKeySetup>
      <div v-if="draft._tag === 'ready' && !pluginPublishesKey && !keyEditorWaitsForHint" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-default bg-elevated px-3.5 py-2.5">
        <div class="min-w-0">
          <p class="text-xs font-medium text-muted">
            Your generated key file
          </p>
          <p class="truncate font-mono text-sm text-default">
            {{ draft.file.address }}
          </p>
        </div>
        <div class="flex items-center gap-1.5">
          <UiButton
            :to="downloadUrl(draft.file)"
            :download="draft.file.name"
            purpose="secondary"
            size="sm"
            icon="download"
            external
          >
            Download key file
          </UiButton>
          <UiButton type="button" purpose="quiet" size="sm" :disabled="!canWrite || busy" @click="generateKey">
            Regenerate
          </UiButton>
        </div>
      </div>

      <div v-if="draft._tag === 'ready'" class="space-y-2">
        <p :id="methodQuestionId" class="text-sm font-medium text-highlighted">
          {{ INDEXNOW_SETUP_METHOD_QUESTION }}
        </p>
        <div class="grid gap-2.5 sm:grid-cols-2" role="radiogroup" :aria-labelledby="methodQuestionId">
          <button
            v-for="method in INDEXNOW_SETUP_METHODS"
            :key="method.id"
            type="button"
            role="radio"
            :aria-checked="setupMethod === method.id"
            :tabindex="setupMethod === method.id ? 0 : -1"
            :data-method="method.id"
            class="flex min-h-11 cursor-pointer flex-col gap-1.5 rounded-lg border p-3.5 text-left transition-colors"
            :class="setupMethod === method.id ? 'border-primary bg-elevated' : 'border-default bg-default hover:border-accented'"
            :disabled="busy"
            @click="choosePlatform(method.id)"
            @keydown="moveSetupMethod($event, method.id)"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="flex min-w-0 items-center gap-2">
                <span class="flex shrink-0 items-center gap-1">
                  <UiIcon
                    v-for="mark in SETUP_METHOD_MARKS[method.id]"
                    :key="mark.label"
                    :name="mark.icon"
                    class="shrink-0"
                    :class="[mark.size ?? 'size-4', { 'text-highlighted': mark.mono, 'dark:invert': mark.invertDark }]"
                    :data-mark="mark.label"
                    data-testid="indexnow-method-mark"
                    aria-hidden="true"
                  />
                </span>
                <span class="text-sm font-medium text-highlighted">{{ method.label }}</span>
              </span>
              <span class="size-3.5 rounded-full border" :class="setupMethod === method.id ? 'border-[4px] border-primary' : 'border-accented'" />
            </div>
            <span v-if="method.detail" class="text-xs text-muted">{{ method.detail }}</span>
            <span v-else class="text-xs text-muted">
              <template v-if="draft.placement._tag === 'File'">
                Drop <span class="font-mono">{{ draft.placement.shortPath }}</span> in your repo and deploy.
              </template>
              <template v-else>
                {{ draft.placement.detail }}
              </template>
            </span>
          </button>
        </div>
      </div>

      <template v-if="!keyEditorWaitsForHint">
        <div v-if="draft._tag === 'ready' && setupMethod === 'agent'" class="space-y-3 rounded-lg border border-default bg-elevated p-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span v-for="mark in CODING_AGENT_MARKS" :key="mark.label" class="inline-flex items-center gap-1">
                <UiIcon :name="mark.icon" class="size-3.5 shrink-0" :class="{ 'text-highlighted': 'mono' in mark && mark.mono, 'dark:invert': 'invertDark' in mark && mark.invertDark }" aria-hidden="true" />
                {{ mark.label }}
              </span>
            </div>
            <UiButton
              type="button"
              purpose="secondary"
              size="sm"
              :icon="promptCopied ? 'check' : 'copy'"
              :disabled="!canWrite || busy"
              @click="generateAndCopyPrompt('agent')"
            >
              {{ promptCopied ? 'Copied prompt' : 'Copy agent prompt' }}
            </UiButton>
          </div>
          <pre class="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-default bg-muted/30 px-3.5 py-3 font-mono text-xs leading-relaxed text-default" data-testid="indexnow-agent-prompt">{{ draftAgentPrompt }}</pre>
          <p class="text-xs text-muted">
            {{ draft.placement.publish }}
          </p>
        </div>

        <div v-else-if="draft._tag === 'ready' && setupMethod === 'chat-builder'" class="space-y-3 rounded-lg border border-default bg-elevated p-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-xs text-muted">Lovable, Bolt, v0</span>
            <UiButton
              type="button"
              purpose="secondary"
              size="sm"
              :icon="promptCopied ? 'check' : 'copy'"
              :disabled="!canWrite || busy"
              @click="generateAndCopyPrompt('chat-builder')"
            >
              {{ promptCopied ? 'Copied prompt' : 'Copy setup prompt' }}
            </UiButton>
          </div>
          <pre class="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-default bg-muted/30 px-3.5 py-3 font-mono text-xs leading-relaxed text-default" data-testid="indexnow-chat-builder-prompt">{{ draftChatBuilderPrompt }}</pre>
          <p class="text-xs text-muted">
            Paste this prompt into your chat builder, publish the site, then save and verify below.
          </p>
        </div>

        <div v-else-if="draft._tag === 'ready' && setupMethod === 'wordpress'" class="space-y-3 rounded-lg border border-default bg-elevated p-4" data-testid="indexnow-wordpress-recipe">
          <ol class="list-decimal space-y-1.5 pl-5 text-sm text-default">
            <li v-for="step in INDEXNOW_WORDPRESS_STEPS" :key="step">
              {{ step }}
            </li>
          </ol>
          <UiButton type="button" purpose="secondary" size="sm" class="min-h-11" :disabled="!canWrite || busy" @click="openPluginKeyField">
            {{ INDEXNOW_WORDPRESS_PASTE_ACTION }}
          </UiButton>
        </div>

        <div v-else-if="draft._tag === 'ready'" class="space-y-3 rounded-lg border border-default bg-elevated p-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-mono text-xs text-muted">{{ draft.file.publicPath ?? draft.file.address }}</span>
            <span class="text-xs text-muted">{{ draft.placement.publish }}</span>
          </div>
          <pre class="overflow-x-auto rounded-md border border-default bg-muted/30 px-3.5 py-2.5 font-mono text-sm text-default">{{ draft.file.key }}</pre>
          <p class="text-xs text-muted">
            Verify after deploy: <code class="font-mono text-default">curl -fsSL {{ draft.file.address }}</code>
          </p>
        </div>
      </template>
    </DefineKeySetup>
    <ProPageZone tier="primary" first>
      <UiButton :to="submissionsRoute" purpose="link" icon="back" class="mb-3 min-h-11">
        {{ SUBMISSIONS_COPY.backLink }}
      </UiButton>
      <UiAlert
        v-if="previewRisk?.risky"
        status="warning"
        title="This looks like a staging or preview URL"
        :description="previewRisk.reason ?? undefined"
        data-testid="indexnow-preview-risk"
        class="mb-4"
      >
        <template #default>
          <UCheckbox
            :model-value="previewConfirmed"
            label="I confirm this is a live production Site I want search engines to index."
            class="mt-3"
            @update:model-value="previewConfirmed = $event === true"
          />
        </template>
      </UiAlert>
      <UiAlert
        v-if="action._tag === 'error'"
        status="error"
        :title="action.message"
        role="status"
        class="mb-4"
      />
      <UiAlert
        v-else-if="action._tag === 'message'"
        status="info"
        :title="action.message"
        role="status"
        class="mb-4"
      />
      <UiCard v-if="!engineId" size="sm">
        <p class="text-base text-muted">
          Connect this Site before setting up IndexNow.
        </p>
      </UiCard>
      <ProSiteHoldCard
        v-else-if="heldHold"
        :hold="heldHold"
        :site-id="siteId"
        :can-retry="false"
        :submit-links="false"
      />
      <UiCard v-else-if="connection.error.value" size="sm">
        <p class="text-base text-error">
          IndexNow setup could not load. Retry to read the engine state.
        </p>
        <UiButton purpose="secondary" class="mt-3 min-h-11" @click="connection.refresh()">
          Retry loading
        </UiButton>
      </UiCard>
      <UiSkeleton v-else-if="!setup" :lines="4" :base="240" :range="80" />

      <!-- Deterministically unsupported host (e.g. Blogger blogspot.com, Canva, Wix subdomains): cannot serve root key files -->
      <UiCard
        v-else-if="deterministicUnsupportedHost && setup._tag === 'disconnected'"
        title="Set up IndexNow"
        size="sm"
        class="min-w-0"
      >
        <UiAlert
          status="warning"
          icon="caution"
          :title="deterministicUnsupportedHost.title"
          :description="deterministicUnsupportedHost.detail"
          class="mb-4"
          data-testid="indexnow-unsupported-host"
        />
        <p class="text-sm text-muted">
          {{ deterministicUnsupportedHost.guidance }}
        </p>
        <div class="mt-4 flex flex-wrap items-center gap-2">
          <UiButton :to="sitemapsRoute" purpose="secondary" trailing-icon="next" class="min-h-11">
            Review sitemaps
          </UiButton>
          <UiButton
            to="https://www.bing.com/webmasters"
            external
            target="_blank"
            purpose="quiet"
            trailing-icon="external"
            class="min-h-11"
          >
            Open Bing Webmaster Tools
          </UiButton>
        </div>
      </UiCard>

      <!-- Unconfigured or unverified: two-column onboarding + live "How it works" rail -->
      <section
        v-else-if="setup._tag !== 'connected'"
        class="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start"
      >
        <UiCard title="Set up IndexNow" size="sm" class="min-w-0">
          <UiAlert
            v-if="unsupportedHostNotice"
            status="warning"
            icon="caution"
            :title="unsupportedHostNotice.title"
            :description="`${unsupportedHostNotice.detail} ${unsupportedHostNotice.guidance}`"
            class="mb-4"
            data-testid="indexnow-unsupported-host"
          />
          <UiAlert
            v-if="wordPressNotice"
            status="info"
            :title="wordPressNotice.title"
            :description="wordPressNotice.detail"
            class="mb-4"
            data-testid="indexnow-wordpress-notice"
          >
            <template v-if="canWrite && showKeyForm" #action>
              <UiButton type="button" purpose="secondary" size="sm" @click="useExistingWordPressKey">
                Use existing key
              </UiButton>
            </template>
          </UiAlert>
          <p v-if="pluginPublishesKey" class="mb-4 text-sm text-muted">
            {{ INDEXNOW_WORDPRESS_COPY.lead }}
          </p>
          <!-- Only while the key form is open: once a key is saved, the
               verification block names its location. -->
          <p v-else-if="showKeyForm" class="mb-4 text-sm text-muted">
            Host a one-line text file at <span class="font-mono text-default">{{ draft._tag === 'ready' && keyLocation.trim() ? draft.file.address : `https://${setup.host}/<key>.txt` }}</span>, then save and verify it here.
          </p>
          <p v-if="!canWrite" class="mb-4 text-sm text-muted">
            Your Team role allows viewing only.
          </p>

          <form v-if="showKeyForm" class="space-y-5" novalidate @submit.prevent="saveKey">
            <ReuseKeySetup />

            <UiDisclosure v-model:open="customAddressOpen" :label="pluginPublishesKey ? INDEXNOW_WORDPRESS_COPY.keyDisclosure : 'Already have a key or custom file URL?'">
              <div class="mt-3 space-y-3">
                <div class="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <UFormField label="IndexNow key" :description="pluginPublishesKey ? INDEXNOW_WORDPRESS_COPY.keyField : 'Use 8 to 128 letters, numbers, or hyphens. Generate a key if you do not have one.'" class="min-w-0 flex-1">
                    <UiInput :id="keyInputId" :model-value="key" autocomplete="off" :disabled="!canWrite || busy" class="w-full" :ui="{ base: 'min-h-10 font-mono text-sm' }" @update:model-value="enterKey" />
                  </UFormField>
                  <UiButton v-if="!pluginPublishesKey" type="button" purpose="secondary" class="min-h-10 shrink-0" :disabled="!canWrite || busy" @click="generateKey">
                    Generate key
                  </UiButton>
                </div>
                <UFormField label="Key location" hint="Optional" :description="defaultKeyLocation || `Must stay on https://${setup.host}/.`" class="min-w-0" :ui="{ description: 'text-muted break-all' }">
                  <UiInput :model-value="keyLocation" type="url" :disabled="!canWrite || busy" class="w-full" :placeholder="defaultKeyLocation || publishedKeyLocation || undefined" :ui="{ base: 'min-h-10 font-mono text-sm' }" @update:model-value="keyLocation = $event ?? ''" />
                </UFormField>
              </div>
            </UiDisclosure>

            <div class="flex flex-wrap items-center gap-3 border-t border-default pt-4" :class="pluginPublishesKey && !awaitingPluginKey ? 'justify-end' : 'justify-between'">
              <p v-if="!pluginPublishesKey" class="text-sm text-muted">
                Once deployed, save the key to verify it is live.
              </p>
              <p v-else-if="awaitingPluginKey" class="text-sm text-muted" data-testid="indexnow-plugin-key-hint">
                {{ INDEXNOW_WORDPRESS_COPY.saveHint }}
              </p>
              <div class="flex flex-wrap items-center gap-2">
                <UiButton v-if="editingKey" type="button" purpose="quiet" class="min-h-11" :disabled="busy" @click="closeKeyEditor">
                  Cancel
                </UiButton>
                <UiButton type="submit" purpose="cta" class="min-h-11" :disabled="!canWrite || busy || !key.trim() || awaitingPluginKey" :loading="action._tag === 'busy' && action.action === 'save'">
                  Save key
                </UiButton>
              </div>
            </div>
          </form>

          <!-- Verification-required state -->
          <div v-else-if="storedAddress" class="space-y-3">
            <div class="flex flex-wrap items-center gap-2.5">
              <UiStatusBadge status="warning" label="Key file needs verification" readable />
              <a :href="storedAddress" target="_blank" rel="noopener noreferrer" class="min-w-0 break-all font-mono text-sm text-default underline underline-offset-2">
                {{ storedAddress }}
              </a>
            </div>
            <UiAlert
              v-if="verificationFailure"
              status="warning"
              icon="caution"
              :title="verificationFailure.title"
              :description="verificationFailure.detail"
              data-testid="indexnow-verification-reason"
            >
              <p v-if="verificationFailure.observed" class="mt-1.5 font-mono text-xs text-muted">
                Observed: {{ verificationFailure.observed }}
              </p>
              <template v-if="canWrite && verificationFailure.suggestedHost" #action>
                <UiButton
                  purpose="secondary"
                  size="sm"
                  :disabled="busy"
                  :loading="action._tag === 'busy' && action.action === 'switch-host'"
                  data-testid="indexnow-switch-host-button"
                  @click="switchToSuggestedHost(verificationFailure.suggestedHost)"
                >
                  Switch to {{ verificationFailure.suggestedHost }}
                </UiButton>
              </template>
            </UiAlert>
            <p v-else class="text-sm text-muted">
              {{ pluginPublishesKey ? INDEXNOW_WORDPRESS_COPY.verify : 'Publish a UTF-8 text file containing only your key at this URL, then verify it.' }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <UiButton
                purpose="cta"
                class="min-h-11"
                :disabled="!canWrite || busy || !publishedKeyLocation || setupChanged"
                :loading="action._tag === 'busy' && action.action === 'verify'"
                @click="verifyKey"
              >
                Verify key
              </UiButton>
              <UiButton
                v-if="canWrite && verificationAgentPrompt && !deterministicUnsupportedHost && !pluginPublishesKey"
                type="button"
                purpose="secondary"
                :icon="promptCopied ? 'check' : 'copy'"
                class="min-h-11"
                @click="copyPrompt(verificationAgentPrompt)"
              >
                {{ promptCopied ? 'Copied prompt' : 'Copy agent prompt' }}
              </UiButton>
              <UiButton
                v-if="savedDownload && !pluginPublishesKey"
                :to="downloadUrl(savedDownload)"
                :download="savedDownload.name"
                purpose="quiet"
                icon="download"
                class="min-h-11"
                external
              >
                Download key file
              </UiButton>
              <UiButton v-if="canWrite" purpose="quiet" class="min-h-11" :disabled="busy" @click="openKeyEditor">
                Change key
              </UiButton>
            </div>
            <UiDisclosure v-if="canWrite && verificationAgentPrompt && !deterministicUnsupportedHost && !pluginPublishesKey" label="Preview agent prompt">
              <pre class="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-default bg-muted/30 px-3.5 py-3 font-mono text-xs leading-relaxed text-default" data-testid="indexnow-agent-prompt">{{ verificationAgentPrompt }}</pre>
            </UiDisclosure>
          </div>

          <div v-if="setup._tag === 'verification-required' && !editingKey" class="mt-4 border-t border-default pt-4">
            <IndexNowAutomaticSending
              :connection="setup"
              :engine-site-id="engineId"
              :can-write="canWrite"
              :prevent-turn-on="Boolean(previewRisk?.risky && !previewConfirmed)"
              :prevent-turn-on-reason="previewRisk?.risky && !previewConfirmed ? 'Confirm this is a live production Site above before enabling automatic sending.' : null"
              @updated="connection.data.value = $event"
            />
          </div>
        </UiCard>

        <UiCard title="What gets sent" size="sm" class="min-w-0" data-testid="indexnow-flow-preview">
          <div class="divide-y divide-default">
            <div class="pb-4" data-testid="indexnow-changed-urls-sample">
              <p class="text-xs font-medium text-muted">
                Sitemap changes
              </p>
              <template v-if="changedUrlSample">
                <div class="mt-1.5 flex items-baseline gap-2">
                  <span class="text-2xl font-semibold tabular-nums text-highlighted">
                    {{ formatGroupedNumber(changedUrlSample.totalChanged) }}
                  </span>
                  <span class="text-sm text-muted">
                    {{ changedUrlSample.totalChanged === 1 ? 'changed URL' : 'changed URLs' }} in {{ changedUrlSample.days }}d
                  </span>
                </div>
                <ul class="mt-3 space-y-1.5">
                  <li v-for="item in changedUrlSample.items" :key="`${item.kind}:${item.url}`" class="flex items-center justify-between gap-2 text-sm">
                    <div class="flex min-w-0 flex-1 items-center gap-2">
                      <span class="w-[4.5rem] shrink-0">
                        <UiStatusBadge
                          status="neutral"
                          :label="item.kind === 'added' ? 'Added' : 'Removed'"
                        />
                      </span>
                      <span class="min-w-0 truncate font-mono text-xs text-default" :title="item.url">{{ item.path }}</span>
                    </div>
                    <UiRelativeTime :date="item.timestamp" class="shrink-0 text-xs text-muted" />
                  </li>
                </ul>
              </template>
              <template v-else>
                <p class="mt-2 font-mono text-sm text-default">
                  {{ setup.host }}/sitemap.xml
                </p>
                <p class="mt-1 text-sm text-muted">
                  Watched for new and updated URLs.
                </p>
              </template>
            </div>

            <div class="py-4">
              <div class="flex items-center justify-between gap-2">
                <p class="text-xs font-medium text-muted">
                  Automatic sending
                </p>
                <UiStatusBadge
                  :status="setup._tag === 'verification-required' ? 'warning' : 'neutral'"
                  :label="automaticSendingPaused ? 'Paused' : setup._tag === 'verification-required' ? 'Unverified' : 'Not set up'"
                />
              </div>
              <p class="mt-2 truncate font-mono text-xs text-default" :title="railKeyLocation.title" data-testid="indexnow-rail-key-location">
                {{ railKeyLocation.label }}
              </p>
              <p class="mt-1.5 text-sm text-muted">
                {{ automaticSendingPaused ? AUTOMATIC_SENDING_COPY.pausedUnverified : pluginPublishesKey ? INDEXNOW_WORDPRESS_COPY.rail : 'Once your key file verifies, Request Indexing turns on automatic sending for sitemap updates.' }}
              </p>
            </div>

            <div class="pt-4">
              <p class="text-xs font-medium text-muted">
                Search engines
              </p>
              <ul class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <li v-for="engine in INDEXNOW_ENGINES" :key="engine.name" class="inline-flex items-center gap-1.5 text-sm font-medium text-default">
                  <UiIcon :name="engine.icon" class="size-4 shrink-0" aria-hidden="true" />
                  <span>{{ engine.name }}</span>
                </li>
                <li class="text-sm text-muted">
                  + Seznam, Yep
                </li>
              </ul>
            </div>
          </div>
        </UiCard>
      </section>

      <!-- Connected state: compact verified summary + optional key rotation + automatic sending -->
      <UiCard v-else size="sm" class="space-y-4">
        <p v-if="!canWrite" class="mb-3 text-sm text-muted">
          Your Team role allows viewing only.
        </p>

        <form v-if="editingKey" class="space-y-5" novalidate @submit.prevent="saveKey">
          <ReuseKeySetup />

          <div class="space-y-3">
            <div class="flex flex-col gap-2 sm:flex-row sm:items-end">
              <UFormField label="IndexNow key" :description="pluginPublishesKey ? INDEXNOW_WORDPRESS_COPY.keyField : 'Use 8 to 128 letters, numbers, or hyphens. Generate a key if you do not have one.'" class="min-w-0 flex-1">
                <UiInput :id="keyInputId" :model-value="key" autocomplete="off" :disabled="!canWrite || busy" class="w-full" :ui="{ base: 'min-h-10 font-mono text-sm' }" @update:model-value="enterKey" />
              </UFormField>
              <UiButton v-if="!pluginPublishesKey" type="button" purpose="secondary" class="min-h-10 shrink-0" :disabled="!canWrite || busy || keyEditorWaitsForHint" @click="generateKey">
                Generate key
              </UiButton>
            </div>
            <UFormField label="Key location" hint="Optional" :description="defaultKeyLocation || `Must stay on https://${setup.host}/.`" class="min-w-0" :ui="{ description: 'text-muted break-all' }">
              <UiInput :model-value="keyLocation" type="url" :disabled="!canWrite || busy" class="w-full" :placeholder="defaultKeyLocation || publishedKeyLocation || undefined" :ui="{ base: 'min-h-10 font-mono text-sm' }" @update:model-value="keyLocation = $event ?? ''" />
            </UFormField>
          </div>

          <div class="flex flex-wrap items-center gap-3 border-t border-default pt-4" :class="pluginPublishesKey && !awaitingPluginKey && !keyEditorWaitsForHint ? 'justify-end' : 'justify-between'">
            <p v-if="keyEditorWaitsForHint" class="flex items-center gap-2 text-sm text-muted" role="status" data-testid="indexnow-platform-check-pending">
              <UiIcon name="loading" class="size-4 shrink-0" aria-hidden="true" />
              {{ INDEXNOW_PLATFORM_CHECK_PENDING }}
            </p>
            <p v-else-if="!pluginPublishesKey" class="text-sm text-muted">
              Once deployed, save the key to verify it is live.
            </p>
            <p v-else-if="awaitingPluginKey" class="text-sm text-muted" data-testid="indexnow-plugin-key-hint">
              {{ INDEXNOW_WORDPRESS_COPY.saveHint }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <UiButton type="button" purpose="quiet" class="min-h-11" :disabled="busy" @click="closeKeyEditor">
                Cancel
              </UiButton>
              <UiButton type="submit" purpose="cta" class="min-h-11" :disabled="!canWrite || busy || !key.trim() || awaitingPluginKey || keyEditorWaitsForHint" :loading="action._tag === 'busy' && action.action === 'save'">
                Save key
              </UiButton>
            </div>
          </div>
        </form>

        <div v-else class="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <UiStatusBadge status="neutral" label="Key verified" readable />
            <a v-if="storedAddress" :href="storedAddress" target="_blank" rel="noopener noreferrer" class="min-w-0 break-all font-mono text-sm text-muted underline underline-offset-2">
              {{ storedAddress }}
            </a>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UiButton
              purpose="quiet"
              size="sm"
              class="min-h-11 sm:min-h-8"
              :disabled="!canWrite || busy || !publishedKeyLocation || setupChanged"
              :loading="action._tag === 'busy' && action.action === 'verify'"
              @click="verifyKey"
            >
              Verify key
            </UiButton>
            <UiButton
              v-if="canWrite"
              purpose="quiet"
              size="sm"
              class="min-h-11 sm:min-h-8"
              :disabled="busy"
              @click="openKeyEditor"
            >
              Change key
            </UiButton>
          </div>
        </div>

        <div v-if="!editingKey" class="border-t border-default pt-4">
          <IndexNowAutomaticSending
            :connection="setup"
            :engine-site-id="engineId"
            :can-write="canWrite"
            :prevent-turn-on="Boolean(previewRisk?.risky && !previewConfirmed)"
            :prevent-turn-on-reason="previewRisk?.risky && !previewConfirmed ? 'Confirm this is a live production Site above before enabling automatic sending.' : null"
            @updated="connection.data.value = $event"
          />
        </div>
      </UiCard>
    </ProPageZone>

    <ProPageZone v-if="engineId && setup && !deterministicUnsupportedHost" tier="secondary">
      <UiCard size="lg">
        <form class="space-y-4" @submit.prevent="submitUrls">
          <UFormField label="URLs, one per line" description="Submit up to 1,000 new or changed URLs on this host." :ui="{ description: 'text-muted' }">
            <UTextarea v-model="urlInput" :rows="6" class="w-full" :ui="{ base: 'text-base' }" />
          </UFormField>
          <p v-if="setup._tag !== 'connected' || setupChanged" class="text-base text-muted">
            Verify your key before submitting URLs.
          </p>
          <p v-if="urls.length > 1000" class="text-base text-error">
            This batch exceeds 1,000 URLs. Split it before submitting.
          </p>
          <UiButton type="submit" purpose="cta" class="min-h-11" :disabled="busy || !canSubmit" :loading="action._tag === 'busy' && action.action === 'submit'">
            Submit URLs<span v-if="urls.length"> ({{ urls.length }})</span>
          </UiButton>
        </form>
      </UiCard>
    </ProPageZone>

    <ProPageZone v-if="engineId && !heldHold" tier="secondary">
      <UiCard size="lg">
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <h3 class="text-lg font-strong text-default">
                Submission receipts
              </h3>
              <UiPopover>
                <UButton
                  icon="i-lucide-circle-help"
                  variant="ghost"
                  color="neutral"
                  size="xs"
                  class="min-h-11 min-w-11 justify-center sm:min-h-8 sm:min-w-8"
                  aria-label="About submission receipts"
                />
                <template #panel>
                  <div class="max-w-xs p-3 text-sm text-muted">
                    A receipt records the notification outcome. Search engines decide whether to index each URL.
                  </div>
                </template>
              </UiPopover>
            </div>
            <UiButton purpose="secondary" size="sm" class="min-h-11 sm:min-h-8" :loading="mounted && (connection.status.value === 'pending' || receipts.status.value === 'pending')" @click="refreshIndexNow()">
              Refresh receipts
            </UiButton>
          </div>
        </template>
        <p v-if="receipts.error.value" class="text-base text-error">
          Submission receipts could not load. Retry to read the latest outcomes.
        </p>
        <UiSkeleton v-else-if="(receipts.status.value === 'idle' || receipts.status.value === 'pending') && !receipts.data.value" :lines="3" :base="240" :range="80" />
        <div v-else-if="!receipts.data.value?.submissionReceipts.length">
          <p class="text-base text-default">
            {{ EMPTY_RECEIPTS_COPY.title }}
          </p>
          <p class="mt-2 text-base text-muted">
            {{ emptyReceiptsDetail }}
          </p>
        </div>
        <ul v-else class="divide-y divide-default">
          <li v-for="receipt in receipts.data.value.submissionReceipts" :key="receipt.id" class="py-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex flex-wrap items-center gap-2">
                <UBadge :color="receiptColor(receipt)" variant="subtle">
                  {{ receiptLabels[receipt._tag] }}
                </UBadge>
                <UBadge v-if="receipt.trigger === 'automatic'" color="neutral" variant="subtle">
                  {{ SUBMISSIONS_COPY.automaticBadge }}
                </UBadge>
              </div>
              <time :datetime="receipt.createdAt" class="text-sm tabular-nums text-muted">{{ formatDate(receipt.createdAt) }}</time>
            </div>
            <p v-if="receipt.reason" class="mt-2 text-base text-muted">
              {{ reasonMessage(receipt.reason) }}
            </p>
            <p v-if="receipt.retryAt" class="mt-2 text-base text-muted">
              Next attempt: {{ formatDate(receipt.retryAt) }}
            </p>
            <details class="mt-2">
              <summary class="flex min-h-11 cursor-pointer items-center text-base text-default focus-visible:outline-2 focus-visible:outline-primary">
                {{ receipt.urls.length }} URLs
              </summary>
              <ul class="space-y-2 text-sm text-muted">
                <li v-for="url in receipt.urls" :key="url" class="break-all">
                  {{ url }}
                </li>
              </ul>
            </details>
          </li>
        </ul>
        <div class="mt-4 flex flex-wrap gap-3">
          <UiButton v-if="receiptOffset > 0" purpose="secondary" class="min-h-11" :disabled="receipts.status.value === 'pending'" @click="receiptOffset -= 20">
            Newer receipts
          </UiButton>
          <UiButton v-if="receipts.data.value?.pagination.hasMore" purpose="secondary" class="min-h-11" :disabled="receipts.status.value === 'pending'" @click="receiptOffset += 20">
            Older receipts
          </UiButton>
        </div>
      </UiCard>
    </ProPageZone>
  </ProPageStates>
</template>
