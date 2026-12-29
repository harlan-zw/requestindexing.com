<script setup lang="ts">
import type { EntityRef } from '@nuxtseo/design-system/app/shared/entity-ref'
import type { GscdumpEjectTarget } from '#layers/pro-gsc/shared/gscdump-eject'
import { useEntitySheet } from '@nuxtseo/design-system/app/composables/useEntitySheet'
import { formatEntityRef, pageEntityUrl, pageVisitUrl } from '@nuxtseo/design-system/app/shared/entity-ref'
import { navigateTo, useRoute } from 'nuxt/app'
import { computed, nextTick, ref } from 'vue'
import { UiButton, UiDetailSheet, UiSheetStepper, UiTooltip } from '#components'
import { useSite, useSitePeriod } from '#imports'
import { periodToDateRange } from '#layers/pro-gsc/app/composables/useGscPeriod'
import { useProGscFilters } from '#layers/pro-gsc/app/composables/useProGscFilters'
import { entitySheetSurfaceRoute } from '#layers/pro-gsc/shared/entity-sheet-route'
import { readSiteRouteId } from '#layers/pro-saas/shared/site-lookup'
import ProGscdumpEjectMenu from './ProGscdumpEjectMenu.vue'
import ProPageSheetLens from './sheet/ProPageSheetLens.vue'
import ProQuerySheetLens from './sheet/ProQuerySheetLens.vue'

/**
 * URL-synced Entity sheet host for Request Indexing (`?sheet=page:...` and
 * `?sheet=query:...`). Mirrors `nuxtseo.com`'s `EntitySheetHost.vue`: keeps
 * the frame, stepper (`j`/`k`), back stack (`h`/`Backspace`), full-page link
 * (`o`), and `gscdump` CLI / Hosted MCP handoff in one place.
 */
const sheet = useEntitySheet()
const route = useRoute()
const { siteId, site, gscdumpSiteId } = useSite()
const { period } = useSitePeriod()
const { stableData, searchType, country, device, googleSlice } = useProGscFilters()

const siteKey = computed(() => readSiteRouteId(route.params) || siteId.value)
const entity = computed<EntityRef | null>(() => siteKey.value ? sheet.top.value : null)
const recordKey = computed(() => entity.value ? formatEntityRef(entity.value) : '')

function pagePath(key: string): string {
  if (!URL.canParse(key))
    return key
  const url = new URL(key)
  return `${url.pathname}${url.search}${url.hash}`
}

function labelFor(ref: EntityRef): string {
  return ref.kind === 'page' ? pagePath(ref.key) : `“${ref.key}”`
}

const displayTitle = computed(() => entity.value ? labelFor(entity.value) : '')
const fullTitle = computed(() => entity.value?.kind === 'page' ? pageEntityUrl(entity.value.key, site.value?.url) : entity.value?.key)
const dialogTitle = computed(() => entity.value ? `${entity.value.kind === 'page' ? 'Page' : 'Query'} ${displayTitle.value}` : undefined)

const parent = computed(() => sheet.frames.value.length > 1 ? sheet.frames.value.at(-2)! : null)
const parentLabel = computed(() => parent.value ? labelFor(parent.value) : '')

const visit = computed(() => {
  const ref = entity.value
  if (!ref)
    return null
  if (ref.kind === 'query')
    return { label: 'Search on Google', icon: 'search', href: `https://www.google.com/search?q=${encodeURIComponent(ref.key)}` }
  const href = pageVisitUrl(ref.key, site.value?.url)
  return href ? { label: 'Visit page', icon: 'arrow-up-right', href } : null
})

const surface = computed(() => entity.value && siteKey.value ? entitySheetSurfaceRoute(siteKey.value, entity.value) : null)

const dateRange = computed(() => periodToDateRange(period.value, stableData.value))
const ejectTarget = computed<GscdumpEjectTarget | null>(() => {
  const engineId = gscdumpSiteId.value
  const ref = entity.value
  if (!engineId || !ref)
    return null
  if (ref.kind === 'page') {
    return {
      kind: 'url-inspection',
      siteId: engineId,
      url: pageEntityUrl(ref.key, site.value?.url),
    }
  }
  if (
    (searchType?.value && searchType.value !== 'web')
    || country?.value
    || device?.value
    || googleSlice?.value
  ) {
    return null
  }
  return {
    kind: 'query-details',
    siteId: engineId,
    query: ref.key,
    startDate: dateRange.value.start,
    endDate: dateRange.value.end,
  }
})

const body = ref<HTMLElement | null>(null)
function toTop() {
  void nextTick(() => body.value?.closest('.overflow-y-auto')?.scrollTo({ top: 0 }))
}

function step(delta: -1 | 1) {
  toTop()
  void sheet.step(delta)
}

function onKey(event: KeyboardEvent) {
  let handled = true
  if (event.key === 'J' || event.key === 'K') {
    toTop()
    void sheet.popToRoot(event.key === 'J' ? 1 : -1)
  }
  else if ((event.key === 'h' || event.key === 'Backspace') && sheet.frames.value.length > 1) {
    toTop()
    void sheet.pop()
  }
  else if (event.key === 'o' && surface.value) {
    void navigateTo(surface.value.to)
  }
  else {
    handled = false
  }
  if (handled)
    event.preventDefault()
}

const open = computed({
  get: () => Boolean(entity.value),
  set: (value) => {
    if (!value)
      sheet.close()
  },
})

const content = {
  onOpenAutoFocus: (event: Event) => {
    event.preventDefault()
    ;(event.target as HTMLElement | null)?.focus({ preventScroll: true })
  },
}
</script>

<template>
  <UiDetailSheet
    v-model:open="open"
    size="lg"
    :title="dialogTitle"
    :content="content"
    :queue-index="sheet.queueIndex.value"
    :queue-length="sheet.queueLength.value"
    @step="step"
    @key="onKey"
  >
    <template #header>
      <div class="space-y-1.5 border-b border-default py-3 pl-6 pr-4" data-entity-sheet-header>
        <UiButton
          v-if="parent"
          purpose="quiet"
          size="xs"
          icon="back"
          class="-ml-2 max-w-full min-h-11 sm:min-h-0"
          data-sheet-back
          @click="sheet.pop()"
        >
          <span class="truncate">{{ parentLabel }}</span>
        </UiButton>
        <div class="flex items-center gap-2">
          <p v-if="displayTitle" class="min-w-0 text-base font-semibold text-highlighted" :title="fullTitle" aria-hidden="true">
            <span class="block truncate">{{ displayTitle }}</span>
          </p>
          <div class="ml-auto flex shrink-0 items-center gap-1">
            <UiTooltip v-if="visit" :text="visit.label">
              <UiButton
                :href="visit.href"
                target="_blank"
                rel="noopener"
                purpose="quiet"
                size="xs"
                :icon="visit.icon"
                :aria-label="visit.label"
                class="min-h-11 min-w-11 justify-center sm:min-h-0 sm:min-w-0"
              />
            </UiTooltip>
            <UiSheetStepper
              :queue-index="sheet.queueIndex.value"
              :queue-length="sheet.queueLength.value"
              :item-label="entity?.kind ?? 'item'"
              @step="step"
              @close="sheet.close()"
            />
          </div>
        </div>
      </div>
    </template>

    <template #body>
      <div ref="body" class="min-w-0 px-6 py-5">
        <ProPageSheetLens v-if="entity?.kind === 'page'" :key="recordKey" :entity="entity" />
        <ProQuerySheetLens v-else-if="entity?.kind === 'query'" :key="recordKey" :entity="entity" />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-wrap items-center gap-2">
        <ProGscdumpEjectMenu v-if="ejectTarget" :target="ejectTarget" size="xs" />
        <UiButton
          v-if="surface"
          :to="surface.to"
          purpose="quiet"
          size="xs"
          trailing-icon="next"
          class="ml-auto min-h-11 sm:min-h-0"
          aria-keyshortcuts="o"
          data-sheet-surface
        >
          {{ surface.label }}
        </UiButton>
      </div>
    </template>
  </UiDetailSheet>
</template>
