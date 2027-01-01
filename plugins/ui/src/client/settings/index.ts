/** Interface settings registration. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { createMigration, type Migration } from './migration/service.ts'
import { hasDockBridge } from '../desktop/dock-unread.ts'
import { SettingsPage } from './SettingsPage.tsx'
import { createEditor } from './editor.ts'
import { dictionaries, type SettingsLocale } from './locales.ts'
import type { PreferenceStore } from './preferences.ts'

/** One independent settings section. Publish successful writes in the snapshot and reject failed ones. */
export interface SettingsSectionOptions {
  id: string
  label?: string
  order: number
  dock: boolean
  /** A fixed list replaces local font discovery, including when empty. */
  fonts?: readonly string[]
  store: Pick<PreferenceStore, 'subscribe' | 'save'> & {
    /** Increment resetKey to discard drafts when restarting a scenario. */
    getSnapshot(): ReturnType<PreferenceStore['getSnapshot']> & { resetKey?: number }
  }
}

/**
 * @param ctx - Owner of this registration and its translations.
 * @param options - Unique navigation entry and independent settings source.
 */
export function registerSettingsSection(ctx: Context, options: SettingsSectionOptions): void {
  mountSection(ctx, options, createSnapshotStore(false))
}

function mountSection(ctx: Context, options: SettingsSectionOptions, external: ObservableSnapshot<boolean>,
  migration?: Migration): void {
  const { id, label, order, store, dock, fonts } = options
  ctx.inject(['slots', 'locale'], scope => {
    const locale: SettingsLocale = `olumi.settings.${id}`
    scope.effect(() => scope.locale.register(locale, dictionaries))
    const t = scope.locale.bind(locale)
    const { source, save } = createEditor(store)
    // Independent previews use the basic form and never declare or consume the product's enhancement.
    const children = migration ? { 'olumi.settings.content': { kind: 'hoc', scope: 'root' } } as const : {}
    scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id, order, locale, label: label ?? (() => t('title')),
      children,
      inject: () => ({
        hooks: { preferences: source, external }, save, dock, fonts, migration,
        setPaused: (presentationPaused: boolean) => store.save({ presentationPaused }),
      }),
    }, SettingsPage))
  })
}

/**
 * @param ctx - Product UI plugin lifetime.
 * @param settings - Live preferences, independent of the theme's activation.
 * @param external - Running external theme state.
 */
export function registerSettings(ctx: Context, settings: PreferenceStore, external: ObservableSnapshot<boolean> = createSnapshotStore(false)): void {
  mountSection(ctx, { id: 'olumi-ui', order: 5, store: settings, dock: hasDockBridge() }, external, createMigration(ctx, settings))
}
