<script setup lang="ts">
import type { SiteFleetRow } from '~~/layers/core/app/types'
import type { LiveWork, LiveWorkLoad } from '#layers/pro-saas/shared/live-work'
import { useDocumentVisibility, useEventBus, useIntervalFn, watchThrottled } from '@vueuse/core'
import { computed, defineAsyncComponent, ref, shallowRef, watch } from 'vue'
import { SITES_DATA_KEY } from '~~/layers/core/app/composables/fetch'
import { refreshNuxtData, useNuxtApp, useNuxtData } from '#imports'
import { holdLiveWork, liveWorkRefreshMs, readLiveWork, resolveLiveWorkSurface, SITE_ACTIVITY_EVENT, summarizeLiveWork } from '#layers/pro-saas/shared/live-work'

const { siteRef = null, inHeader = false } = defineProps<{
  /** Restrict to one Site on Site pages; null reads the whole Team roster. */
  siteRef?: string | null
  /** True while the header owns `#site-activity-control`. */
  inHeader?: boolean
}>()

const LiveWorkDetailsModal = defineAsyncComponent(() => import('./ProLiveWorkDetailsModal.vue'))

const nuxtApp = useNuxtApp()
const { data: roster } = useNuxtData<{ sites: SiteFleetRow[], activityUnavailable?: boolean }>(SITES_DATA_KEY)

const reading = computed(() => readLiveWork(roster.value?.sites, !!nuxtApp.payload._errors[SITES_DATA_KEY] || !!roster.value?.activityUnavailable, siteRef))
const load = shallowRef<LiveWorkLoad<SiteFleetRow>>(reading.value)
watch(reading, (next) => {
  load.value = holdLiveWork(load.value, next, roster.value?.sites)
})

const surface = computed(() => resolveLiveWorkSurface(load.value))
const work = computed(() => load.value._tag === 'live' ? load.value.work : [])
const summary = computed(() => summarizeLiveWork(work.value).join(' · '))
const running = computed(() => work.value.some(item => item.phase === 'running'))
const paused = computed(() => !running.value && work.value.some(item => item.phase === 'paused'))

// One refresh owner while work is live. Nothing else polls the roster.
const refreshMs = computed(() => liveWorkRefreshMs(load.value))
const visibility = useDocumentVisibility()
const { pause, resume } = useIntervalFn(() => refreshNuxtData(SITES_DATA_KEY), () => refreshMs.value ?? 30_000, { immediate: false })
watch(() => refreshMs.value !== null && visibility.value === 'visible', active => active ? resume() : pause(), { immediate: true })

const icons = computed(() => work.value.map(({ site }) => ({ domain: site.property, label: site.property })))
const revision = ref(0)
useEventBus<ReadonlySet<string>>(SITE_ACTIVITY_EVENT).on((ids) => {
  if (roster.value?.sites.some(site => (!siteRef || site.siteId === siteRef) && site.gscdumpSiteId && ids.has(site.gscdumpSiteId)))
    revision.value++
})
watchThrottled(revision, () => {
  if (visibility.value === 'visible')
    void refreshNuxtData(SITES_DATA_KEY)
}, { throttle: 5_000, trailing: true })
watch(visibility, (current) => {
  if (current === 'visible')
    void refreshNuxtData(SITES_DATA_KEY)
})

const popoverOpen = ref(false)
const detailsSiteId = ref<string | null>(null)
const detailsSnapshot = shallowRef<LiveWork<SiteFleetRow> | null>(null)
const detailsOpen = computed({
  get: () => detailsSiteId.value !== null,
  set: (value: boolean) => {
    if (!value) {
      detailsSiteId.value = null
      detailsSnapshot.value = null
    }
  },
})
const activeDetailsWork = computed(() => {
  if (!detailsSiteId.value)
    return null
  return work.value.find(item => item.site.siteId === detailsSiteId.value) ?? detailsSnapshot.value
})
function openDetails(entry: LiveWork<SiteFleetRow>) {
  popoverOpen.value = false
  detailsSiteId.value = entry.site.siteId
  detailsSnapshot.value = entry
}
</script>

<template>
  <span role="status" class="sr-only">{{ summary }}</span>
  <Teleport v-if="surface === 'pill'" to="#site-activity-control" :disabled="!inHeader">
    <div data-live-work="pill" :class="inHeader ? 'flex' : 'mb-3 flex justify-end'">
      <UiPopover v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end', sideOffset: 8 }">
        <button
          type="button"
          class="inline-flex min-h-11 max-w-[min(10.5rem,48vw)] cursor-pointer items-center gap-1.5 rounded-full border border-default bg-default px-2.5 text-xs text-muted outline-none transition-colors hover:text-default focus-visible:ring-2 focus-visible:ring-primary sm:min-h-8 sm:max-w-[16rem] sm:gap-2 sm:px-3"
        >
          <span
            class="size-1.5 shrink-0 rounded-full"
            :class="running ? 'bg-primary motion-safe:animate-pulse' : paused ? 'bg-warning' : 'bg-muted'"
            aria-hidden="true"
          />
          <UiFaviconStack :sites="icons" :max="3" size="xs" class="hidden sm:inline-flex" />
          <span class="truncate">{{ summary }}</span>
          <UiIcon name="chevron-down" class="size-3.5 shrink-0 transition-transform duration-150" :class="{ 'rotate-180': popoverOpen }" aria-hidden="true" />
        </button>
        <template #panel>
          <div class="w-[min(22rem,calc(100vw-2rem))]" data-live-work="panel">
            <div v-if="work.length > 1" class="flex min-h-9 items-center gap-2 border-b border-default/60 px-4 py-1.5 text-xs text-muted">
              <span class="min-w-0 flex-1 truncate">{{ summary }}</span>
            </div>
            <div class="max-h-[min(70vh,32rem)] overflow-y-auto">
              <ProLiveWorkDetails :work="work" @open-details="openDetails" />
            </div>
          </div>
        </template>
      </UiPopover>
    </div>
  </Teleport>
  <LiveWorkDetailsModal
    v-if="activeDetailsWork"
    v-model:open="detailsOpen"
    :work="activeDetailsWork"
  />
</template>
