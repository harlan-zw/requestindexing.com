// Request Indexing's brand over `@nuxtseo/design-system` (DESIGN.md: Verdant
// Console). Nuxt merges every app.config with `defuFn`, so this file merges
// over the layer's `app/app.config.ts`. Arrays concatenate. A function receives
// the layer's value and returns the merged one. It is a plain object, as the
// layer's README asks, so it needs no auto-import.

interface ButtonCompoundVariant {
  color?: string
  variant?: string
  class?: string
}

export default {
  ui: {
    colors: {
      primary: 'emerald',
      neutral: 'olive',
      // The layer reserves `pro` for Nuxt SEO's violet purchase moments. Request
      // Indexing has no purchase moment, so `pro` reads as the primary.
      pro: 'emerald',
    },
    button: {
      // Keep the emerald fill and give primary solid buttons dark labels in both themes.
      compoundVariants: ((layer: ButtonCompoundVariant[]) => [
        ...layer.filter(entry => entry.color !== 'primary' && entry.color !== 'pro'),
        { color: 'primary', variant: 'solid', class: 'text-neutral-950' },
      ]) as unknown as ButtonCompoundVariant[],
    },
  },

  designSystem: {
    button: { ctaColor: 'primary' } as const,
    // `UiAtmosphere` behind the setup and empty-state surfaces draws its grain
    // and masks its bloom. The layer draws neither unless a site asks.
    atmosphere: { grain: true, bloomMask: true },
  },

  // The layer's favicon plugin reads these and swaps the icon with the colour
  // mode. Each link's MIME type follows the file extension. The files live in
  // `apps/marketing/public`.
  favicon: {
    light: '/icons/icon-light.svg',
    dark: '/icons/icon-dark.svg',
    appleTouchLight: '/touch-icon.png',
    appleTouchDark: '/touch-icon-dark.png',
  },
}
