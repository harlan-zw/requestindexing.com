<script setup lang="ts">
// The front door. No card: the content sits on the page, the wordmark is the way
// home, and the homepage star stands on the tilted ground at the bottom edge.
//
// The page drives the star with two attributes on any element, read with
// `:has()` because a layout renders before its page on the server:
//   data-auth-opening  a sign-in is under way, so the star takes off
//   data-auth-message  a message needs the room, so the star recedes

// Sign-in and sign-up take the dashboard's theme. The reserved scrollbar gutter
// would cut a blank strip down a full-bleed page.
useHead({
  htmlAttrs: {
    class: 'dashboard-theme',
    style: 'scrollbar-gutter: auto',
  },
})
</script>

<template>
  <main class="auth-surface bg-verdant relative isolate flex min-h-dvh flex-col overflow-clip">
    <header class="relative z-[2] flex h-16 shrink-0 items-center px-5 sm:h-20 sm:px-8">
      <NuxtLink
        to="/"
        :prefetch="false"
        aria-label="Request Indexing home"
        class="inline-flex min-h-11 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
      >
        <OgBrand :size="34" wordmark semantic />
      </NuxtLink>
    </header>

    <div class="auth-surface__stage relative z-[2] flex flex-1 flex-col items-center justify-center px-5">
      <slot />
    </div>

    <div class="auth-surface__art pointer-events-none absolute inset-x-0 bottom-0 z-[1]" aria-hidden="true">
      <div class="auth-surface__ground" />
      <HeroSvg class="auth-surface__star" view-box="214 195 690 620" />
    </div>
  </main>
</template>

<style scoped>
.auth-surface {
  --star: clamp(11rem, 36dvh, 25rem);
  --ground: clamp(3.5rem, 11dvh, 8rem);
  --ink: #032033;
}

.auth-surface:has([data-auth-message]) {
  --star: clamp(6.5rem, 20dvh, 13rem);
}

/* The star's outline reads against its own yellow. The loose strokes stand on
   the page, so they lighten with it. */
:global(.dark .auth-surface) {
  --ink: var(--color-olive-200);
}

/* The content always ends above the star. */
.auth-surface__stage {
  padding-bottom: calc(var(--star) + var(--ground) + 1rem);
}

/* The brand's tilted divider, here as the ground. It runs past both sides and
   the bottom, so the tilt never shows a corner. */
.auth-surface__ground {
  position: absolute;
  inset: auto -5% -10vw;
  height: calc(var(--ground) + 10vw);
  background: color-mix(in oklab, var(--ui-primary) 24%, var(--ui-bg-canvas));
  rotate: -2deg;
}

.auth-surface__star {
  position: absolute;
  bottom: calc(var(--ground) - 1.25rem);
  left: 50%;
  height: var(--star);
  overflow: visible;
  translate: -50% 0;
  rotate: -2deg;
  animation: star-arrive 0.4s ease-out both;
}

.auth-surface__star :deep(:is(.hero-star__lines, .hero-star__shadow) path),
.auth-surface__star :deep(.hero-star__sparkle path:is(:first-child, :nth-child(3), :nth-child(4))) {
  fill: var(--ink);
}

/* The yellow base shares its edge with the outline above it. At this size it
   shows through as a dashed rim, so it steps back behind the outline. */
.auth-surface__star :deep(.hero-star__body path:first-child) {
  scale: 0.985;
  transform-box: fill-box;
  transform-origin: center;
}

.auth-surface__star :deep(g) {
  transform-box: fill-box;
  transform-origin: 50% 100%;
}

.auth-surface__star :deep(:is(.hero-star__eyes, .hero-star__sparkle, .hero-star__shadow)) {
  transform-origin: center;
}

/* The artwork shows the star mid-hop. Here it lands on its shadow, then
   breathes and blinks. */
.auth-surface__star :deep(.hero-star__star) {
  transform: translateY(44px);
  animation: star-breathe 4s ease-in-out infinite;
}

.auth-surface__star :deep(.hero-star__eyes) {
  animation: star-blink 5.2s ease-in-out infinite;
}

/* The speed lines belong to a star in flight. */
.auth-surface__star :deep(.hero-star__lines) {
  opacity: 0;
}

.auth-surface:has([data-auth-opening]) .auth-surface__star :deep(.hero-star__lines) {
  opacity: 1;
  animation: star-streak 0.64s ease-out infinite;
}

.auth-surface:has([data-auth-opening]) .auth-surface__star :deep(.hero-star__star) {
  animation: star-hop 0.64s infinite;
}

.auth-surface:has([data-auth-opening]) .auth-surface__star :deep(.hero-star__shadow) {
  animation: star-shadow 0.64s infinite;
}

.auth-surface:has([data-auth-opening]) .auth-surface__star :deep(.hero-star__sparkle) {
  animation: star-twinkle 0.64s ease-in-out infinite alternate;
}

@keyframes star-arrive {
  from {
    opacity: 0;
    translate: -50% 1.5rem;
  }
}

@keyframes star-breathe {
  0%, 100% {
    transform: translateY(44px);
  }

  50% {
    transform: translateY(44px) scaleY(0.98);
  }
}

@keyframes star-blink {
  0%, 95%, 100% {
    transform: none;
  }

  97.5% {
    transform: scaleY(0.08);
  }
}

@keyframes star-hop {
  0%, 100% {
    transform: translateY(44px);
    animation-timing-function: ease-out;
  }

  50% {
    transform: translateY(-12px);
    animation-timing-function: ease-in;
  }
}

@keyframes star-shadow {
  0%, 100% {
    transform: none;
    animation-timing-function: ease-out;
  }

  50% {
    transform: scaleX(0.72);
    animation-timing-function: ease-in;
  }
}

@keyframes star-streak {
  from {
    opacity: 0;
    transform: translate(48px, -39px);
  }

  40% {
    opacity: 1;
  }

  to {
    opacity: 0;
    transform: translate(-24px, 20px);
  }
}

@keyframes star-twinkle {
  to {
    transform: rotate(18deg) scale(1.2);
  }
}

/* A short window belongs to the content. */
@media (max-height: 600px) {
  .auth-surface__art {
    display: none;
  }

  .auth-surface__stage {
    padding-bottom: 2.5rem;
  }
}

/* The speed lines still mark a sign-in under way, without the movement. */
@media (prefers-reduced-motion: reduce) {
  .auth-surface__star,
  .auth-surface__star :deep(g) {
    animation: none !important;
  }
}
</style>
