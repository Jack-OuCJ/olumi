/** Product-facing subset of the feature registry's validated settings. */
export type PrefSpec =
  | { readonly type: 'boolean'; readonly default: boolean }
  | { readonly type: 'choice'; readonly values: readonly string[]; readonly default: string }
  | { readonly type: 'color'; readonly default: string }
  | { readonly type: 'text'; readonly max: number; readonly default: string }
  | { readonly type: 'list'; readonly max: number; readonly entryMax: number; readonly default: readonly string[] }
export type Prefs = Record<string, string | boolean | string[]>
export declare const PREFS: Readonly<Record<string, PrefSpec>>
export declare function clampPrefs(value: unknown): Prefs
export declare function presentationPrefs(value: Record<string, unknown>): Prefs
export declare function visualPrefs(saved: Prefs, enabled: boolean): Prefs
export declare function nativePatch(patch: Partial<Prefs>): Record<string, unknown>
