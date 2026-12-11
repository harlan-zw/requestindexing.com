import type { SiteFleetRow } from '~~/layers/core/app/types'
import { computed } from 'vue'
import { SITES_DATA_KEY } from '~~/layers/core/app/composables/fetch'
import { useNuxtData } from '#imports'
import { teamSiteUrlsOf } from '../utils/pro-shell-sites'

/**
 * The Team's Site hosts, from the roster the dashboard layout reads. Pass them
 * as `teamSiteUrls` to the preview checks, so a free-host mirror next to a
 * custom domain still asks for confirmation before a submission.
 */
export function useTeamSiteUrls() {
  const { data } = useNuxtData<{ sites: SiteFleetRow[] }>(SITES_DATA_KEY)
  return computed(() => teamSiteUrlsOf(data.value?.sites ?? []))
}
