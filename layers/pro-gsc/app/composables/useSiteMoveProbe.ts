import type { MaybeRefOrGetter } from 'vue'
import type { ActiveHostSwitchSignal, SiteMoveProbeSignal } from '#layers/pro-gsc/shared/source-health/site-move'
import { onMounted, ref, toValue, watch } from 'vue'

export interface SiteMoveProbeSnapshot {
  readonly hostSuggestion: { readonly _tag: 'host-redirects', readonly from: string, readonly to: string } | null
  readonly siteMove: SiteMoveProbeSignal | null
  readonly activeHostSwitch: ActiveHostSwitchSignal | null
}

const EMPTY_SNAPSHOT: SiteMoveProbeSnapshot = {
  hostSuggestion: null,
  siteMove: null,
  activeHostSwitch: null,
}

/** Per-tab cache keyed by Site id so moving across Site tabs probes once. */
const probeCache = new Map<string, { value: SiteMoveProbeSnapshot, at: number }>()
const PROBE_TTL_MS = 5 * 60 * 1000

export function clearSiteMoveProbeCache(siteId?: string): void {
  if (siteId)
    probeCache.delete(siteId)
  else
    probeCache.clear()
}

/**
 * Advisory client-side read of canonical redirect / `site_moved` probe and
 * active `site_host_switches` cutover state for one Site.
 *
 * Runs client-side only (`onMounted`), never blocks SSR, and degrades quietly
 * to `EMPTY_SNAPSHOT` when the advisory endpoints fail.
 */
export function useSiteMoveProbe(
  siteId: MaybeRefOrGetter<string | null | undefined>,
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const snapshot = ref<SiteMoveProbeSnapshot>(EMPTY_SNAPSHOT)
  const loading = ref(false)

  async function load(id: string, signal: AbortSignal, force = false): Promise<void> {
    if (!force) {
      const cached = probeCache.get(id)
      if (cached && Date.now() - cached.at < PROBE_TTL_MS) {
        snapshot.value = cached.value
        return
      }
    }

    if (typeof $fetch !== 'function')
      return

    loading.value = true
    const encoded = encodeURIComponent(id)
    const [suggestionRes, switchRes] = await Promise.all([
      $fetch<{
        hostSuggestion?: { _tag: 'host-redirects', from: string, to: string } | null
        siteMove?: SiteMoveProbeSignal | null
      }>(`/api/pro/sites/${encoded}/gsc-host-suggestion`, { signal }).catch(() => {
        // Advisory probe; page stays usable when the remote host or endpoint fails.
        return null
      }),
      $fetch<{ hostSwitch?: ActiveHostSwitchSignal | null }>(
        `/api/pro/sites/${encoded}/gsc-host-switch`,
        { signal },
      ).catch(() => {
        // Advisory host-switch read; page stays usable when unavailable.
        return null
      }),
    ])
    loading.value = false

    if (signal.aborted)
      return

    const next: SiteMoveProbeSnapshot = {
      hostSuggestion: suggestionRes?.hostSuggestion?._tag === 'host-redirects' ? suggestionRes.hostSuggestion : null,
      siteMove: suggestionRes?.siteMove ?? null,
      activeHostSwitch: switchRes?.hostSwitch ?? null,
    }
    probeCache.set(id, { value: next, at: Date.now() })
    snapshot.value = next
  }

  onMounted(() => {
    watch(
      () => [toValue(siteId), options.enabled === undefined ? true : Boolean(toValue(options.enabled))] as const,
      ([id, enabled], _prev, onCleanup) => {
        if (!id || !enabled) {
          snapshot.value = EMPTY_SNAPSHOT
          return
        }
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        void load(id, controller.signal)
      },
      { immediate: true },
    )
  })

  async function refresh(): Promise<void> {
    const id = toValue(siteId)
    if (!id)
      return
    const controller = new AbortController()
    await load(id, controller.signal, true)
  }

  return {
    snapshot,
    loading,
    refresh,
  }
}
