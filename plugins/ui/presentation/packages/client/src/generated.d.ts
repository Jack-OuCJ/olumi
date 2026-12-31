/** Build-time exports of presentation/scripts/compile.mjs. */
declare module 'virtual:dsh-claude-style/generated' {
  /** The skin's stylesheet: the generated token sheet and the src/ stylesheets in order, the composer gate stamped (D9), left open where a selector reads a part (D101). */
  export const STYLESHEET: import('../../engine/src/part-classes.ts').SheetTemplate
  /** The surface sheets (`scope: 'surface'`), scoped to `body[data-dsh-claude-surface]` and mounted by the surface feature (D74). */
  export const SURFACE_STYLESHEET: import('../../engine/src/part-classes.ts').SheetTemplate
  /** The feature sheets (`scope: 'feature'`), by generator name: each is mounted by the feature that owns it (D108). */
  export const FEATURE_STYLESHEETS: Record<string, import('../../engine/src/part-classes.ts').SheetTemplate>
  /** Vendor lockup markup by brand id (packages/assets/src/icons/combine/). */
  export const COMBINE_SVGS: Record<string, string>
  /** The vendor's own word each lockup draws, by brand id. */
  export const COMBINE_WORDS: Record<string, string>
  /** Revision of generated presentation values and manifests. */
  export const BUILD_ID: string
  /** The version of the package this bundle was built from; the account Remote wants a client build version. */
  export const CLIENT_VERSION: string
  /** The motion tokens, by token name (packages/client/src/theme/tokens.json, D9); read through shared/motion.ts. */
  export const MOTION: Record<string, string>
  /** The colour cards the token sheet resolves (packages/client/src/theme/tokens.json, D97); the settings page's swatches read them. */
  export const PALETTE_CARDS: { id: string, accent: string, canvas: { light: string, dark: string }, text: { light: string, dark: string }, sidebar?: { light: string, dark: string }, bubble?: { light: string, dark: string }, link?: { light: string, dark: string }, code: { light: string, dark: string }, edges: 'highlight' | 'surface', logoInk: 'ink' | 'accent' }[]
}

/** The diagram renderer loads this script as data and runs it only in an opaque iframe. */
declare module 'virtual:dsh-claude-style/chunk-modules' {
  export const MERMAID_FRAME: string
}

/** Feature registry in install order; loaders use the manifest id, not a URL. */
declare module 'virtual:dsh-claude-style/features' {
  export const FEATURES: import('./core/feature').Feature[]
  export const FEATURE_LOADERS: Record<string, () => Promise<{ install: import('./core/feature').FeatureInstall }>>
}

/**
 * The row controls collected from the features' own settings
 * modules (D76), by feature id and the name the manifest's row gives them.
 */
declare module 'virtual:dsh-claude-style/settings-controls' {
  export const ROW_CONTROLS: Record<string, import('./core/feature').SettingsRowControls>
}
