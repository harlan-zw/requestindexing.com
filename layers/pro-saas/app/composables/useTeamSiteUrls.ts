import type { MaybeRefOrGetter } from 'vue'
import type { SiteFleetRow } from '~~/layers/core/app/types'
import { computed, toValue } from 'vue'
import { SITES_DATA_KEY } from '~~/layers/core/app/composables/fetch'
import { useNuxtData } from '#imports'
import { teamSiteUrlsOf } from '../utils/pro-shell-sites'
import { useCallerState } from './useCaller'

/**
 * The hosts of the Sites in the Team that owns a Site, from the roster the
 * dashboard layout reads. The roster lists the selected Team, so this is null
 * while the roster is not loaded, or when the Site belongs to another Team.
 * The preview checks treat null as unknown, never as an empty Team.
 */
export function useTeamSiteUrls(siteTeamId: MaybeRefOrGetter<number | null | undefined>) {
  const { data } = useNuxtData<{ sites: SiteFleetRow[] }>(SITES_DATA_KEY)
  const caller = useCallerState()
  return computed<string[] | null>(() => {
    const teamId = toValue(siteTeamId)
    if (!data.value || teamId == null || caller.value?.currentTeamId !== teamId)
      return null
    return teamSiteUrlsOf(data.value.sites)
  })
}
