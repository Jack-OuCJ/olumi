/** Hidden-panel limits; Plugins is host-pinned and must never be stored as hidden. */
export const SIDEBAR_HIDDEN_MAX = 32
export const PANEL_ID_MAX = 128
export const PLUGINS_PANEL_ID = 'plugins'

/** Palette edits override file-defined bases in the same volatile settings namespace. */
export const APPEARANCE_RECORD_KEYS = ['paletteSchemes', 'paletteColors'] as const

/** Accept structured palette definitions as well as the editor's serialized records. */
export const STRUCTURED_RECORD_LIST_KEYS = ['paletteSchemes', 'paletteSchemeOverrides'] as const
