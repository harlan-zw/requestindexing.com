<script setup lang="ts">
import type { UserSelect } from '#shared/types/database'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'

definePageMeta({
  layout: 'admin',
  title: 'Admin Users',
})

type AdminUserRow = Pick<UserSelect, 'userId' | 'name' | 'email' | 'createdAt' | 'updatedAt'>

const { user: currentAdmin } = useUserSession()
const data = ref<AdminUserRow[]>([])
const viewingUserId = ref<number | null>(null)
const viewError = ref<string | null>(null)

onMounted(async () => {
  data.value = await getAppFetch()('/api/admin/users')
})

const columns: { key: string, label: string }[] = [
  { key: 'userId', label: 'ID' },
  { key: 'name', label: 'Name' },
  { key: 'email', label: 'Email' },
  { key: 'createdAt', label: 'Created At' },
  { key: 'updatedAt', label: 'Updated At' },
  { key: 'actions', label: 'Actions' },
]

function canView(row: AdminUserRow) {
  return !!row.userId && row.email !== currentAdmin.value?.email
}

async function viewAsUser(row: AdminUserRow) {
  if (!canView(row) || viewingUserId.value !== null)
    return
  viewingUserId.value = row.userId
  viewError.value = null
  try {
    await getAppFetch()(`/api/admin/users/${row.userId}/view`, { method: 'POST' })
    // Full navigation discards operator-scoped query and session caches.
    await navigateTo('/pro/dashboard', { external: true })
  }
  catch {
    viewError.value = `Could not open read-only view for ${row.email || `user ${row.userId}`}.`
  }
  finally {
    viewingUserId.value = null
  }
}
</script>

<template>
  <div class="space-y-4">
    <UAlert
      v-if="viewError"
      color="error"
      variant="subtle"
      :title="viewError"
    />
    <TableData :value="data" :columns="columns">
      <template #actions-data="{ row }">
        <UButton
          v-if="canView(row)"
          size="xs"
          color="neutral"
          variant="outline"
          icon="i-lucide-eye"
          :loading="viewingUserId === row.userId"
          @click="viewAsUser(row)"
        >
          View as user
        </UButton>
      </template>
    </TableData>
  </div>
</template>
