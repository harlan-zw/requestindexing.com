<script setup lang="ts">
definePageMeta({
  layout: 'default',
})

const { data: comparisons } = await useAsyncData('all-comparisons', () =>
  queryCollection('comparisons')
    .select('path', 'title', 'description')
    .all())

useSeoMeta({
  title: 'Request Indexing Comparisons',
  description: 'Compare Request Indexing with Indexly and SEO Gets, or choose a replacement workflow after Tag Parrot closed.',
})

defineOgImage('Page', {
  headline: 'Comparisons',
  title: 'Compare Request Indexing with Other Tools',
  description: 'Indexly, SEO Gets, and a replacement workflow for Tag Parrot.',
})

useSchemaOrg([
  defineWebPage({
    '@type': 'CollectionPage',
    'name': 'Request Indexing Comparisons',
    'description': 'Compare Request Indexing with Indexly and SEO Gets, or choose a replacement workflow after Tag Parrot closed.',
  }),
])
</script>

<template>
  <div>
    <UPageSection
      description="Compare Indexly and SEO Gets with Request Indexing. Find a replacement workflow for the closed Tag Parrot service."
      :ui="{ container: 'max-w-7xl', title: 'font-title' }"
    >
      <template #title>
        <h1 class="font-title">
          Compare Request Indexing with other tools
        </h1>
      </template>
      <UPageGrid>
        <UPageCard
          v-for="comparison in comparisons"
          :key="comparison.path"
          :title="comparison.title"
          :description="comparison.description"
          icon="i-heroicons-scale"
          :to="comparison.path"
          spotlight
          spotlight-color="primary"
          variant="outline"
        />
      </UPageGrid>
    </UPageSection>
  </div>
</template>
