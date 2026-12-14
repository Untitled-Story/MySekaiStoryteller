/**
 * Stable CSS design token contract exposed to extensions.
 *
 * Tailwind utility classes, internal component structures, and React store shapes are NOT part of
 * the extension contract. Extensions should style their UI using these CSS custom properties and
 * mount into named `data-ext-slot` containers.
 */
export const EXTENSION_DESIGN_TOKENS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--destructive-foreground',
  '--border',
  '--input',
  '--ring',
  '--radius',
  '--sidebar',
  '--sidebar-foreground',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-accent',
  '--sidebar-accent-foreground',
  '--sidebar-border',
  '--sidebar-ring'
] as const

export type ExtensionDesignToken = (typeof EXTENSION_DESIGN_TOKENS)[number]

export type ExtensionThemeTokenMap = Partial<Record<ExtensionDesignToken, string>>
