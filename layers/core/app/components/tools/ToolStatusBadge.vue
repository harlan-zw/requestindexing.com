<script setup lang="ts">
import { BULK_SEARCH_LABELS } from '#shared/bulk-check'

defineProps<{
  status: keyof typeof BULK_SEARCH_LABELS
}>()

const icons = {
  'found': 'i-heroicons-check-circle',
  'not-found': 'i-heroicons-magnifying-glass',
  'not-checked': 'i-heroicons-minus-circle',
}
</script>

<template>
  <UBadge color="neutral" variant="subtle" size="sm">
    <UIcon :name="icons[status]" class="size-3.5 mr-1" />
    {{ BULK_SEARCH_LABELS[status] }}
  </UBadge>
</template>
