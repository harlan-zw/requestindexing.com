import { defineNuxtPlugin, useRouter } from 'nuxt/app'
import { inPlaceSheetLocation } from '../../shared/entity-sheet-route'

// Every Page and Query sheet link opens in place over the current Site page
// instead of navigating away, and stacks a drill frame when a sheet is open.
export default defineNuxtPlugin({
  name: 'request-indexing:entity-sheet-links',
  setup() {
    const router = useRouter()
    router.beforeEach((to, from) => {
      if (router.options.history.location === to.fullPath)
        return undefined
      const state = router.options.history.state as Record<string, unknown> | null
      const open = from.query.sheet != null
      const count = (value: unknown) => open && typeof value === 'number' ? value : 0
      return inPlaceSheetLocation(to, from, { marked: count(state?.entitySheet), drills: count(state?.entitySheetDrills) }) ?? undefined
    })
  },
})
