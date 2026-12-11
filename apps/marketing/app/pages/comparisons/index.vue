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
    <UPageHero
      as="section"
      title="Compare Request Indexing with other tools"
      description="Compare Indexly and SEO Gets with Request Indexing. Find a replacement workflow for the closed Tag Parrot service."
      :ui="{
        container: 'max-w-7xl py-16 sm:py-24 lg:py-32 gap-8 sm:gap-16',
        title: 'font-title text-3xl sm:text-4xl lg:text-5xl',
        description: 'text-base sm:text-lg',
      }"
    >
      <UPageGrid>
        <UPageCard
          v-for="comparison in comparisons"
          :key="comparison.path"
          :title="comparison.title"
          :description="comparison.description"
          :to="comparison.path"
          spotlight
          spotlight-color="primary"
          variant="outline"
        />
      </UPageGrid>
    </UPageHero>
  </div>
</template>
