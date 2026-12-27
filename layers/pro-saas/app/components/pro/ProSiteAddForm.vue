<script setup lang="ts">
import type { SiteAllowance } from '#layers/pro-gsc/shared/free-allowance'

import type { ApexWwwPair, CanonicalHostProbe, ConnectRedirectGuard, HostRedirectCheck, PairRecommendation, PropertyPickerResponse } from '#layers/pro-gsc/shared/property-picker'
import { useIntervalFn } from '@vueuse/core'
import { isVerifiedGscPermission, pickBestGscProperty } from 'gscdump'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import ProGscAddVerify from '#layers/pro-gsc/app/components/pro/ProGscAddVerify.vue'
import { ADD_VERIFY_ACTION } from '#layers/pro-gsc/shared/add-verify-copy'
import { siteAllowanceReached, siteAllowanceSummary } from '#layers/pro-gsc/shared/entitlement-copy'
import {
  apexWwwNotice,
  apexWwwPairs,
  CONNECTED_SITES_COLLAPSE_THRESHOLD,
  filterPickerProperties,
  isPathScopedProperty,
  projectPropertyPicker,
  PROPERTY_PICKER_FILTER_THRESHOLD,
  propertyKindLabel,
  propertyPickerBlocksConnect,
  RECOMMENDED_PROPERTY_LABEL,
  recommendedPairRow,
  resolveConnectRedirectGuard,
  settlePairProbe,
  SINGLE_PROPERTY_DETAIL,
  singleConnectableProperty,
  singlePropertyAction,
} from '#layers/pro-gsc/shared/property-picker'
import { sitePropertyRefusalMessage } from '#layers/pro-gsc/shared/site-property'
import { PAGE_SETUP_COPY, pagePropertyCoversUrl } from '#layers/pro-saas/shared/page-task'
import { connectedSiteDomain, parseSiteUrlInput } from '#layers/pro-saas/shared/site-url'
import ProNoPropertyNotice from './ProNoPropertyNotice.vue'

// Connect a Site from the caller's Search Console properties.
//
// nuxtseo.com's `gsc` entry mode (`apps/pro/app/components/pro/ProSiteAddForm.vue`):
// the list comes from gscdump, with a Refresh that reads Google live, a
// reconnect state, a failed read, and a state for an account with no property.
// nuxtseo.com also takes any typed address, because its Sites have value
// without Search Console. A Site here has none, so the server refuses an
// address no verified property covers, and the address field is only for a
// subdomain of a listed property.
//
// A property the reader lacks can be added and verified here (nuxtseo.com
// ADR-0074): from the no-property state, from an unverified row, from a typed
// address no property covers, and from the action under the list. The new
// property then joins the list and connects like any other.
//
// Three pages render it: the onboarding wizard, Connect a Site, and the
// Manage Sites modal. `gscReturnTo` is required because the Google grant must
// come back to the page that started it. A default of the wizard once sent
// finished users there, and the onboarding gate bounced them to the dashboard.
const { gscReturnTo, targetUrl } = defineProps<{
  gscReturnTo: string
  targetUrl?: string
}>()

const emit = defineEmits<{
  changed: [count: number]
  /** One Site connected. */
  connected: [site: { siteId: string, domain: string | null }]
  /**
   * Nothing can connect right now: no property, no Google connection, a failed
   * read, a refused attempt, or a full Free allowance. The wizard reveals its
   * skip on this, as nuxtseo.com does.
   */
  blocked: []
  /** Connectable state restored (for example after provisioning finishes). */
  unblocked: []
}>()

interface ConnectedSite {
  siteId: string
  domain: string | null
  property: string | null
  gscdumpSiteUrl?: string | null
}

interface SitesPreviewResponse {
  sites: ConnectedSite[]
  /** gscdump's Site allowance. `Uncapped` while the partner is exempt. */
  siteAllowance: SiteAllowance
}

const toast = useToast()
const { session } = useUserSession()

// Both reads are lazy, as on nuxtseo.com, so they start together and the
// form renders its loading text at once. Awaited, they ran one after the
// other, and the Manage Sites modal stayed empty until both answered.
//
// `defer`: a background refresh (the realtime resync) joins a read already
// running instead of cancelling and restarting it. A re-read the user or a
// connect asks for passes `cancel`, so it always starts fresh.
const { data: preview, refresh: refreshSites, status: sitesStatus } = useFetch<SitesPreviewResponse>('/api/sites/preview', {
  key: 'site-add-form-sites',
  server: false,
  lazy: true,
  dedupe: 'defer',
})

// gscdump answers from its stored copy of the Google list. The Refresh button
// asks for a live read once, for a property the user added a moment ago.
const liveRead = ref(false)
const { data: gsc, refresh: refreshGsc, status: gscStatus } = useFetch<PropertyPickerResponse>('/api/pro/gsc-properties', {
  key: 'site-add-form-gsc-properties',
  server: false,
  lazy: true,
  dedupe: 'defer',
  query: { refresh: computed(() => liveRead.value ? '1' : undefined) },
  watch: false,
})

async function refreshProperties() {
  liveRead.value = true
  try {
    await refreshGsc({ dedupe: 'cancel' })
  }
  finally {
    liveRead.value = false
  }
}

async function rereadAfterConnect() {
  await Promise.all([refreshSites({ dedupe: 'cancel' }), refreshGsc({ dedupe: 'cancel' })])
}

const sitesLoaded = computed(() => preview.value != null || sitesStatus.value === 'error')

const connectedSites = computed(() => preview.value?.sites ?? [])
// nuxtseo.com shows the count against its cap and stops the form at the cap.
// Here the cap is the Free allowance, which gscdump counts across every Team
// the owner has, so the count can be higher than this Team's list. With no
// cap (an exempt partner, or an unknown read) the form shows no count.
const cappedAllowance = computed(() => {
  const allowance = preview.value?.siteAllowance
  return allowance?._tag === 'Capped' ? allowance : null
})
const allowancePercent = computed(() => {
  if (!cappedAllowance.value || cappedAllowance.value.allowance <= 0)
    return 100
  return Math.min(100, Math.round((cappedAllowance.value.used / cappedAllowance.value.allowance) * 100))
})
const atLimit = computed(() => !!cappedAllowance.value && cappedAllowance.value.used >= cappedAllowance.value.allowance)
// One notice for a full allowance, above every way to connect. Every Connect
// control is disabled under it, so no click can fail with the same message.
const allowanceFullNotice = computed(() => atLimit.value && cappedAllowance.value ? siteAllowanceReached(cappedAllowance.value.allowance) : null)

const connectedDomains = computed(() => new Set(connectedSites.value.map(connectedSiteDomain).filter((domain): domain is string => domain !== null)))

// The Search Console section as one tagged state.
const picker = computed(() => projectPropertyPicker({
  queryStatus: gscStatus.value,
  data: gsc.value,
  sitesLoaded: sitesLoaded.value,
  connectedDomains: connectedDomains.value,
}))
// A re-read keeps the list on screen, so the Refresh button carries the wait.
const listReading = computed(() => picker.value._tag === 'Loading' || gscStatus.value === 'pending')

const propertyFilter = ref('')
const collapseConnected = computed(() => connectedSites.value.length > CONNECTED_SITES_COLLAPSE_THRESHOLD)
const showPropertyFilter = computed(() => picker.value._tag === 'Properties' && picker.value.properties.length > PROPERTY_PICKER_FILTER_THRESHOLD)
const filteredProperties = computed(() => {
  if (picker.value._tag !== 'Properties')
    return []
  return showPropertyFilter.value
    ? filterPickerProperties(picker.value.properties, propertyFilter.value)
    : picker.value.properties
})
// One verified property leads with its own Connect action, as gscdump.com's
// fast lane does (#1681). The list below keeps every other row, so the lead
// is never listed twice. A saved-page connect shows no list, so no lead.
const singleProperty = computed(() => picker.value._tag === 'Properties' && !targetUrl ? singleConnectableProperty(picker.value.properties) : null)
const listedProperties = computed(() => singleProperty.value
  ? filteredProperties.value.filter(property => property.siteUrl !== singleProperty.value!.siteUrl)
  : filteredProperties.value)

const PROVISIONING_POLL_INTERVAL_MS = 3_000
const PROVISIONING_MAX_POLLS = 20
const provisioningPolls = ref(0)
const provisioningTimedOut = ref(false)

const { pause: pauseProvisioningPoll, resume: resumeProvisioningPoll } = useIntervalFn(async () => {
  if (picker.value._tag !== 'Provisioning') {
    pauseProvisioningPoll()
    return
  }
  provisioningPolls.value += 1
  if (provisioningPolls.value > PROVISIONING_MAX_POLLS) {
    pauseProvisioningPoll()
    provisioningTimedOut.value = true
    return
  }
  await refreshGsc({ dedupe: 'cancel' })
}, PROVISIONING_POLL_INTERVAL_MS, { immediate: false })

watch(() => picker.value._tag, (tag) => {
  if (tag === 'Provisioning') {
    provisioningPolls.value = 0
    provisioningTimedOut.value = false
    resumeProvisioningPoll()
  }
  else {
    pauseProvisioningPoll()
    provisioningTimedOut.value = false
  }
}, { immediate: true })

watch([atLimit, picker, provisioningTimedOut], ([full, state, timedOut]) => {
  if (full || timedOut || propertyPickerBlocksConnect(state))
    emit('blocked')
  else if (state._tag !== 'Loading' && state._tag !== 'Provisioning')
    emit('unblocked')
}, { immediate: true })

watch(connectedSites, sites => emit('changed', sites.length), { immediate: true })

// The address field serves a subdomain of a listed property. Shown to an
// account with no property, it invites an address the server must refuse.
const showAddressField = computed(() => picker.value._tag === 'Properties' || picker.value._tag === 'AllConnected')

// Read-only, as nuxtseo.com's Site add form asks: listing and connecting a
// property needs no write access.
const gscConnectUrl = computed(() => `/auth/integrations/gsc/connect?scope=read&returnTo=${encodeURIComponent(gscReturnTo)}`)
// Another account must show Google's account chooser (see ProNoPropertyActions).
const anotherAccountConnectUrl = computed(() => `/auth/integrations/gsc/connect?scope=read&account=choose&returnTo=${encodeURIComponent(gscReturnTo)}`)
const target = computed(() => targetUrl ? parseSiteUrlInput(targetUrl) : null)
const matchingProperties = computed(() => target.value?._tag === 'Ok'
  ? (gsc.value?.properties ?? []).filter(property => !isPathScopedProperty(property.siteUrl) && pagePropertyCoversUrl(targetUrl!, property.siteUrl) && isVerifiedGscPermission(property.permissionLevel))
  : [])
const chosenProperty = ref('')
const recommendedProperty = computed(() => target.value?._tag === 'Ok' ? pickBestGscProperty(target.value.origin, matchingProperties.value)?.siteUrl : undefined)
const selectedProperty = computed(() => matchingProperties.value.find(property => property.siteUrl === chosenProperty.value)?.siteUrl ?? recommendedProperty.value)
const targetRefusal = computed(() => {
  if (target.value?._tag !== 'Ok' || !gsc.value || gsc.value.error || !gsc.value.connected)
    return null
  if (selectedProperty.value)
    return null
  const covering = gsc.value.properties.filter(property => pagePropertyCoversUrl(targetUrl!, property.siteUrl))
  const reason = !gsc.value.properties.length
    ? 'no_properties'
    : covering.some(property => !isPathScopedProperty(property.siteUrl))
      ? 'unverified'
      : covering.length
        ? 'folder_property'
        : 'not_owned'
  return sitePropertyRefusalMessage(reason, target.value.domain)
})

const url = ref('')
const submitting = ref<string | null>(null)
const pendingRedirect = ref<{ guard: ConnectRedirectGuard, source: 'field' | 'list', origin: string } | null>(null)
// A refusal shows where the attempt started: under the field for a typed
// address, above the list for a row. `domain` is set when Add and verify can
// fix the refusal: no property covers the address, or its property is not
// verified for this Google account.
const connectError = ref<{ source: 'field' | 'list', message: string, domain: string | null } | null>(null)
const ADD_VERIFY_REASONS: ReadonlySet<unknown> = new Set(['not_owned', 'unverified', 'folder_property'])
const addVerifyDomain = computed(() => connectError.value?.source === 'field' ? connectError.value.domain : null)

const typedError = computed(() => {
  if (!url.value.trim())
    return ''
  const parsed = parseSiteUrlInput(url.value)
  return parsed._tag === 'Err' ? parsed.message : ''
})

// A refusal that raced the page says what the notice above already says once
// the re-read lands; show it in one place only.
function visibleError(source: 'field' | 'list'): string | undefined {
  const error = connectError.value
  if (error?.source === source && error.message !== allowanceFullNotice.value)
    return error.message
  return undefined
}
const fieldError = computed(() => visibleError('field') || typedError.value || undefined)
const listError = computed(() => visibleError('list'))

// A refused or failed check is its own answer, never "no redirect": the pair
// badge must not recommend a host the check could not see.
async function checkHostRedirect(domain: string): Promise<HostRedirectCheck> {
  return getAppFetch()<{ redirect?: { _tag: 'host-redirects', from: string, to: string } | null, unknown?: boolean }>('/api/pro/gsc-host-check', {
    query: { host: domain },
  }).then((res): HostRedirectCheck => {
    if (res?.redirect?._tag === 'host-redirects' && res.redirect.to !== domain)
      return { _tag: 'Redirects', from: res.redirect.from, to: res.redirect.to }
    return res?.unknown ? { _tag: 'Failed' } : { _tag: 'NoRedirect' }
  }).catch((): HostRedirectCheck => ({ _tag: 'Failed' }))
}

// An apex and its www sibling, both listed: mark the one to connect before
// the reader picks, as gscdump.com does. The redirect check decides, so the
// badge never contradicts the redirect warning on Connect. Only the first few
// pairs are checked.
//
// A decided check stands while the pair's properties stay the same. A check
// that saw nothing (`Failed`) runs again after the property list is read
// again, such as after Refresh list or Add and verify, because the server
// may now cover the host.
const PAIR_PROBE_LIMIT = 5
// A saved-page connect shows no list, so it checks nothing.
const pairs = computed(() => picker.value._tag === 'Properties' && !targetUrl ? apexWwwPairs(picker.value.properties) : [])

interface PairProbeEntry {
  probe: CanonicalHostProbe
  /** The pair's properties and their verification when the check ran. */
  signature: string
  /** The property list read the check ran against. */
  list: unknown
}

function pairSignature(pair: ApexWwwPair): string {
  return [pair.apex, pair.www].map(row => `${row.siteUrl}:${row.verified}`).join('|')
}

const pairProbes = shallowRef<Record<string, PairProbeEntry>>({})

function checkPair(pair: ApexWwwPair, signature: string) {
  const key = pair.apex.domain
  const entry: PairProbeEntry = { probe: { _tag: 'Pending' }, signature, list: gsc.value }
  pairProbes.value = { ...pairProbes.value, [key]: entry }
  void Promise.all([checkHostRedirect(pair.apex.domain), checkHostRedirect(pair.www.domain)]).then((checks) => {
    // A newer check for this pair replaced this one.
    if (pairProbes.value[key] !== entry)
      return
    const probe = settlePairProbe(pair, checks)
    pairProbes.value = { ...pairProbes.value, [key]: { ...entry, probe } }
    // A newer property list arrived while this check ran and saw nothing.
    // Check again only while the pair is still one of the checked pairs.
    const stillChecked = pairs.value.slice(0, PAIR_PROBE_LIMIT).some(candidate => candidate.apex.domain === key && pairSignature(candidate) === signature)
    if (probe._tag === 'Failed' && gsc.value !== entry.list && stillChecked)
      checkPair(pair, signature)
  })
}

watch(pairs, (next) => {
  for (const pair of next.slice(0, PAIR_PROBE_LIMIT)) {
    const signature = pairSignature(pair)
    const current = pairProbes.value[pair.apex.domain]
    if (current && current.signature === signature && (current.probe._tag !== 'Failed' || current.list === gsc.value))
      continue
    checkPair(pair, signature)
  }
}, { immediate: true })
// A check counts only for the properties it ran against.
const pairRecommendations = computed(() => pairs.value.map((pair) => {
  const entry = pairProbes.value[pair.apex.domain]
  const probe = entry?.signature === pairSignature(pair) ? entry.probe : undefined
  const recommendation: PairRecommendation | null = probe ? recommendedPairRow(pair, probe) : null
  return { pair, recommendation }
}))
const recommendedDomains = computed(() => new Set(pairRecommendations.value.flatMap(({ recommendation }) => recommendation ? [recommendation.row.domain] : [])))
// One notice per pair: on the recommended row, else on the first of its rows
// the list shows.
const pairNotices = computed(() => {
  const listed = listedProperties.value.map(property => property.domain)
  const notices = new Map<string, string>()
  for (const { pair, recommendation } of pairRecommendations.value) {
    const domain = recommendation && listed.includes(recommendation.row.domain)
      ? recommendation.row.domain
      : listed.find(candidate => candidate === pair.apex.domain || candidate === pair.www.domain)
    if (domain)
      notices.set(domain, apexWwwNotice(pair, recommendation))
  }
  return notices
})

async function connect(
  value: string,
  source: 'field' | 'list',
  options: { skipRedirectCheck?: boolean, keepHost?: boolean } = {},
) {
  if (submitting.value || atLimit.value)
    return
  connectError.value = null
  pendingRedirect.value = null

  const parsed = parseSiteUrlInput(value)
  if (parsed._tag === 'Err') {
    connectError.value = { source, message: parsed.message, domain: null }
    return
  }

  submitting.value = parsed.domain
  try {
    if (!options.skipRedirectCheck && !targetUrl) {
      // Advisory: a failed check lets the connect go ahead, and the server
      // still refuses an address no verified property covers.
      const redirect = await checkHostRedirect(parsed.domain)
      if (redirect._tag === 'Redirects') {
        pendingRedirect.value = {
          guard: resolveConnectRedirectGuard({
            from: redirect.from,
            to: redirect.to,
            properties: gsc.value?.properties ?? [],
            connectedDomains: connectedDomains.value,
          }),
          source,
          origin: parsed.origin,
        }
        return
      }
    }

    const body: { url: string, propertyUrl?: string, keepHost?: boolean } = {
      url: parsed.origin,
      ...(targetUrl && selectedProperty.value ? { propertyUrl: selectedProperty.value } : {}),
      ...(options.keepHost ? { keepHost: true } : {}),
    }
    const { site } = await getAppFetch()<{ site: { id: string, domain: string | null } }>('/api/pro/sites', { method: 'POST', body })
    url.value = ''
    await rereadAfterConnect()
    toast.add({ title: `Connected ${parsed.domain}`, color: 'success' })
    emit('connected', { siteId: site.id, domain: site.domain })
  }
  catch (err: unknown) {
    // The API error envelope carries the reader-facing message: this app's
    // copy for a property refusal or a Free allowance refusal.
    const envelope = (err as { data?: { data?: { message?: unknown, details?: { reason?: unknown } } } } | null)?.data?.data
    const message = envelope?.message
    connectError.value = {
      source,
      message: typeof message === 'string' && message ? message : 'Request Indexing could not connect that site. Try again.',
      domain: ADD_VERIFY_REASONS.has(envelope?.details?.reason) ? parsed.domain : null,
    }
    emit('blocked')
    // A refusal means the allowance or the property list moved since the page
    // loaded. Re-read both so the list and the count match what gscdump said.
    await rereadAfterConnect()
  }
  finally {
    submitting.value = null
  }
}
</script>

<template>
  <div class="space-y-6">
    <div v-if="connectedSites.length && !targetUrl" class="space-y-2">
      <UiDisclosure v-if="collapseConnected" :label="`Connected (${connectedSites.length})`">
        <ul class="max-h-52 space-y-2 overflow-y-auto pr-1">
          <li
            v-for="site in connectedSites"
            :key="site.siteId"
            class="flex items-center gap-2 rounded-lg border border-default bg-elevated px-3 py-2"
          >
            <UIcon name="i-heroicons-check-circle" class="size-5 shrink-0 text-primary" aria-hidden="true" />
            <span class="truncate text-sm text-highlighted">{{ site.domain || site.property }}</span>
          </li>
        </ul>
      </UiDisclosure>
      <template v-else>
        <h2 class="text-sm font-semibold text-highlighted">
          Connected
        </h2>
        <ul class="space-y-2">
          <li
            v-for="site in connectedSites"
            :key="site.siteId"
            class="flex items-center gap-2 rounded-lg border border-default bg-elevated px-3 py-2"
          >
            <UIcon name="i-heroicons-check-circle" class="size-5 shrink-0 text-primary" aria-hidden="true" />
            <span class="truncate text-sm text-highlighted">{{ site.domain || site.property }}</span>
          </li>
        </ul>
      </template>
    </div>

    <ProAlert v-if="allowanceFullNotice" color="warning" :title="allowanceFullNotice" />

    <section class="space-y-3" aria-labelledby="site-add-form-properties">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 id="site-add-form-properties" class="text-sm font-semibold text-highlighted">
            Your Search Console properties
          </h2>
          <div
            v-if="cappedAllowance"
            class="inline-flex items-center gap-2 rounded-full border border-default bg-muted px-2.5 py-1 text-xs tabular-nums text-muted"
            data-testid="site-allowance-pill"
          >
            <span class="h-1.5 w-10 overflow-hidden rounded-full bg-accented" aria-hidden="true">
              <span
                class="block h-full rounded-full transition-all"
                :class="atLimit ? 'bg-error' : allowancePercent >= 80 ? 'bg-warning' : 'bg-primary'"
                :style="{ width: `${allowancePercent}%` }"
              />
            </span>
            <span>{{ siteAllowanceSummary(cappedAllowance.used, cappedAllowance.allowance) }}</span>
          </div>
        </div>
        <UButton
          v-if="picker._tag !== 'NotConnected' && picker._tag !== 'Reconnect'"
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-heroicons-arrow-path"
          class="min-h-11 shrink-0"
          label="Refresh list"
          :loading="listReading"
          :disabled="listReading"
          data-testid="gsc-refresh"
          @click="refreshProperties()"
        />
      </div>

      <ProAlert v-if="listError" color="error" :title="listError" />

      <div
        v-if="pendingRedirect"
        class="space-y-3 rounded-lg border border-warning/40 bg-elevated p-4"
        data-testid="gsc-connect-redirect-warning"
        role="alert"
      >
        <div class="space-y-1">
          <p class="text-sm font-medium text-highlighted">
            {{ pendingRedirect.guard.from }} redirects to {{ pendingRedirect.guard.to }}
          </p>
          <p class="text-sm text-muted">
            <template v-if="pendingRedirect.guard._tag === 'already-connected'">
              {{ pendingRedirect.guard.to }} is already connected to this Team. Search Console data, sitemaps, and automatic sending follow the exact host.
            </template>
            <template v-else-if="pendingRedirect.guard._tag === 'connect-target'">
              Search Console data, sitemaps, and automatic sending follow the exact host. Connect {{ pendingRedirect.guard.to }} to track the canonical host.
            </template>
            <template v-else>
              Search Console data, sitemaps, and automatic sending follow the exact host. Verify {{ pendingRedirect.guard.to }} in Search Console first, or connect {{ pendingRedirect.guard.from }} anyway.
            </template>
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            v-if="pendingRedirect.guard._tag === 'connect-target'"
            color="primary"
            size="sm"
            class="min-h-11"
            :label="`Connect ${pendingRedirect.guard.to}`"
            :loading="submitting === pendingRedirect.guard.to"
            :disabled="atLimit || !!submitting"
            @click="connect(`https://${pendingRedirect.guard.to}`, pendingRedirect.source, { skipRedirectCheck: true })"
          />
          <ProGscAddVerify
            v-else-if="pendingRedirect.guard._tag === 'verify-target'"
            :domain="pendingRedirect.guard.to"
            :gsc-return-to="gscReturnTo"
            :label="`Verify ${pendingRedirect.guard.to}`"
            @verified="pendingRedirect = null"
          />
          <UButton
            color="neutral"
            variant="subtle"
            size="sm"
            class="min-h-11"
            :label="`Connect ${pendingRedirect.guard.from} anyway`"
            :loading="submitting === pendingRedirect.guard.from"
            :disabled="atLimit || !!submitting"
            @click="connect(pendingRedirect.origin, pendingRedirect.source, { skipRedirectCheck: true, keepHost: true })"
          />
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            class="min-h-11"
            label="Cancel"
            :disabled="!!submitting"
            @click="pendingRedirect = null"
          />
        </div>
      </div>

      <p v-if="picker._tag === 'Loading'" class="text-sm text-muted" role="status" aria-live="polite">
        Reading your Search Console properties.
      </p>

      <div v-else-if="picker._tag === 'NotConnected'" class="space-y-3 rounded-lg border border-dashed border-default p-4" data-testid="gsc-not-connected">
        <p class="text-sm font-medium text-highlighted">
          Connect Google Search Console
        </p>
        <UButton :to="gscConnectUrl" external color="primary" icon="i-simple-icons-google" class="min-h-11" label="Connect Google" />
      </div>

      <div v-else-if="picker._tag === 'Provisioning'" class="space-y-1 rounded-lg border border-dashed border-default p-4" role="status">
        <p class="text-sm font-medium text-highlighted">
          Search Console setup is in progress
        </p>
        <p class="text-sm text-muted">
          {{ picker.message }}
        </p>
      </div>

      <div v-else-if="picker._tag === 'Reconnect'" class="space-y-2">
        <ProAlert color="warning" :title="picker.message" />
        <UButton :to="gscConnectUrl" external color="neutral" variant="subtle" class="min-h-11" label="Reconnect Google" />
      </div>

      <ProAlert v-else-if="picker._tag === 'Failed'" color="warning" title="Your Search Console properties could not load" :description="picker.message" />

      <div v-else-if="picker._tag === 'NoProperties'" class="rounded-lg border border-dashed border-default p-4" data-testid="gsc-empty-state">
        <ProNoPropertyNotice :email="session?.gscEmail ?? null" :gsc-return-to="gscReturnTo" in-list />
      </div>

      <p v-else-if="picker._tag === 'AllConnected' && !targetUrl" class="text-sm text-muted">
        Every property in this Google account is already connected. Add and verify another site here, or add it in Search Console and refresh this list.
      </p>

      <div v-else-if="targetUrl && target?._tag === 'Ok'" class="space-y-4">
        <template v-if="selectedProperty">
          <p class="text-sm text-muted">
            {{ PAGE_SETUP_COPY.review }}
          </p>
          <dl class="grid gap-2 text-sm sm:grid-cols-2">
            <dt>{{ PAGE_SETUP_COPY.host }}</dt><dd class="break-all">
              {{ target.domain }}
            </dd>
            <dt>{{ PAGE_SETUP_COPY.property }}</dt><dd class="break-all">
              {{ selectedProperty }}
            </dd>
          </dl>
          <UFormField v-if="matchingProperties.length > 1" :label="PAGE_SETUP_COPY.property">
            <select v-model="chosenProperty" :aria-label="PAGE_SETUP_COPY.property" class="min-h-11 w-full rounded border border-default bg-default px-3">
              <option value="">
                {{ recommendedProperty }}
              </option>
              <option v-for="property in matchingProperties" :key="property.siteUrl" :value="property.siteUrl">
                {{ property.siteUrl }}
              </option>
            </select>
          </UFormField>
          <UButton :label="PAGE_SETUP_COPY.connect" color="primary" class="min-h-11" :loading="!!submitting" :disabled="atLimit || !!submitting" @click="connect(target.origin, 'list')" />
        </template>
        <template v-else>
          <ProAlert color="warning" :title="targetRefusal ?? PAGE_SETUP_COPY.unavailable" />
          <ProGscAddVerify :domain="target.domain" :gsc-return-to="gscReturnTo" :label="ADD_VERIFY_ACTION" />
          <UButton :to="anotherAccountConnectUrl" external color="neutral" variant="outline" label="Connect another Google account" class="min-h-11" />
        </template>
      </div>
      <div v-else-if="picker._tag === 'Properties'" class="space-y-2.5">
        <div
          v-if="singleProperty"
          class="flex flex-col gap-3 rounded-lg border border-primary/40 bg-elevated p-4 sm:flex-row sm:items-center sm:justify-between"
          data-testid="gsc-single-property"
        >
          <div class="min-w-0 space-y-1">
            <p class="text-sm text-muted">
              {{ SINGLE_PROPERTY_DETAIL }}
            </p>
          </div>
          <!-- White on emerald is DESIGN.md's button contrast exception, which
               holds only for a large bold label. The label wraps, so a long
               host is never cut short on a phone. -->
          <UButton
            color="primary"
            size="xl"
            class="min-h-11 shrink-0 justify-center font-semibold"
            :loading="submitting === singleProperty.domain"
            :disabled="atLimit || !!submitting"
            @click="connect(singleProperty.siteUrl, 'list')"
          >
            <span class="min-w-0 text-center [overflow-wrap:anywhere]">{{ singlePropertyAction(singleProperty.domain) }}</span>
          </UButton>
        </div>

        <div v-if="showPropertyFilter" class="flex flex-wrap items-center gap-2.5">
          <UiInput
            v-model="propertyFilter"
            icon="i-heroicons-magnifying-glass"
            placeholder="Filter properties..."
            aria-label="Filter Search Console properties"
            class="min-w-0 flex-1"
            data-testid="gsc-property-filter"
          />
          <span class="shrink-0 text-xs tabular-nums text-muted" role="status" aria-live="polite">
            {{ propertyFilter.trim() ? `${filteredProperties.length} of ${picker.properties.length} matching` : `${picker.properties.length} available` }}
          </span>
        </div>

        <div
          v-if="showPropertyFilter && !filteredProperties.length"
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-default px-3.5 py-3 text-sm text-muted"
        >
          <span>No properties match "{{ propertyFilter.trim() }}".</span>
          <UButton color="neutral" variant="ghost" size="xs" label="Clear filter" @click="propertyFilter = ''" />
        </div>

        <ul v-else-if="listedProperties.length" class="space-y-2" :class="showPropertyFilter ? 'max-h-80 overflow-y-auto pr-1' : ''">
          <li
            v-for="property in listedProperties"
            :key="property.siteUrl"
            class="flex items-center gap-3 rounded-lg border border-default bg-elevated px-3 py-2"
            data-testid="gsc-property"
          >
            <div class="min-w-0 flex-1">
              <!-- The host wraps whole and the badges move to their own line
                   on a phone, so the host is never cut short. -->
              <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span class="min-w-0 break-all text-sm text-highlighted">
                  {{ property.domain }}
                </span>
                <UBadge
                  color="neutral"
                  variant="subtle"
                  size="md"
                  :label="propertyKindLabel(property.siteUrl)"
                  class="shrink-0"
                />
                <UiTooltip
                  v-if="!property.verified && !isPathScopedProperty(property.siteUrl)"
                  text="Unverified for this Google account. Select Verify here, or verify it in Search Console and refresh the list."
                  trigger-as="span"
                >
                  <UBadge
                    color="warning"
                    variant="subtle"
                    size="md"
                    label="Unverified"
                    class="shrink-0"
                    data-testid="gsc-property-unverified-badge"
                  />
                </UiTooltip>
                <UiTooltip
                  v-if="property.preview"
                  text="Preview or staging host. Connect your production domain first if you have one."
                  trigger-as="span"
                >
                  <UBadge
                    color="warning"
                    variant="subtle"
                    size="md"
                    label="Preview"
                    class="shrink-0"
                    data-testid="gsc-property-preview-badge"
                  />
                </UiTooltip>
                <UBadge
                  v-if="recommendedDomains.has(property.domain)"
                  color="primary"
                  variant="subtle"
                  size="md"
                  :label="RECOMMENDED_PROPERTY_LABEL"
                  class="shrink-0"
                />
              </div>
              <div v-if="pairNotices.has(property.domain)" class="text-xs text-muted" data-testid="gsc-apex-www-notice">
                {{ pairNotices.get(property.domain) }}
              </div>
              <div v-if="isPathScopedProperty(property.siteUrl)" class="text-xs text-muted" data-testid="gsc-path-scoped-note">
                {{ sitePropertyRefusalMessage('folder_property', property.domain) }}
              </div>
            </div>
            <ProGscAddVerify
              v-if="isPathScopedProperty(property.siteUrl)"
              class="shrink-0"
              :domain="property.domain"
              :gsc-return-to="gscReturnTo"
            />
            <ProGscAddVerify
              v-else-if="!property.verified"
              class="shrink-0"
              :domain="property.domain"
              :gsc-return-to="gscReturnTo"
              label="Verify"
              :aria-label="`Verify ${property.domain}`"
            />
            <UButton
              v-else
              color="neutral"
              variant="subtle"
              size="sm"
              class="min-h-11 shrink-0"
              label="Connect"
              :aria-label="`Connect ${property.domain}`"
              :loading="submitting === property.domain"
              :disabled="atLimit || !!submitting"
              @click="connect(property.siteUrl, 'list')"
            />
          </li>
        </ul>
      </div>
    </section>

    <form v-if="showAddressField && !targetUrl" class="space-y-2" @submit.prevent="connect(url, 'field')">
      <UFormField label="Site address" help="For a subdomain of one of your properties, type its address." :error="fieldError">
        <div class="flex flex-col gap-2 sm:flex-row">
          <UiInput
            v-model="url"
            placeholder="blog.example.com"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            class="w-full"
            :disabled="atLimit"
          />
          <!-- One solid Connect at a time: the fast lane's leads while it shows. -->
          <UButton
            type="submit"
            :color="singleProperty ? 'neutral' : 'primary'"
            :variant="singleProperty ? 'subtle' : 'solid'"
            size="lg"
            class="min-h-11 shrink-0"
            label="Connect"
            :loading="!!submitting && !!url.trim()"
            :disabled="!url.trim() || !!typedError || atLimit || !!submitting"
          />
        </div>
      </UFormField>
    </form>

    <!-- The address no property covers: add and verify it, then connect it. -->
    <ProGscAddVerify v-if="addVerifyDomain" :domain="addVerifyDomain" :gsc-return-to="gscReturnTo" @verified="connectError = null" />
    <!-- A property this Google account lacks, for an account that has others. -->
    <ProGscAddVerify v-else-if="showAddressField" :gsc-return-to="gscReturnTo" :label="ADD_VERIFY_ACTION" />
  </div>
</template>
