<script setup lang="ts">
const { session, user, clear } = useUserSession()
const pending = ref(false)
const error = ref<string | null>(null)

async function exitUserView() {
  if (pending.value)
    return
  pending.value = true
  error.value = null
  try {
    await clear()
    await navigateTo('/login?redirect=%2Fadmin%2Fusers', { external: true })
  }
  catch {
    error.value = 'Could not exit the user view. Try again.'
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <UAlert
    v-if="session?.readOnly"
    color="warning"
    variant="subtle"
    icon="i-lucide-eye"
    :title="`Viewing ${user?.email || 'user'} · Read only`"
    :description="error || 'This user view expires after 10 minutes. Exit and sign in with your admin account to return.'"
  >
    <template #actions>
      <UButton color="warning" variant="outline" :loading="pending" @click="exitUserView">
        Exit user view
      </UButton>
    </template>
  </UAlert>
</template>
