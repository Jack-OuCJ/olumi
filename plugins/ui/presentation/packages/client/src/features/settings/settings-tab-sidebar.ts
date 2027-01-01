import { SIDEBAR_LAYOUT_COMPACT, SIDEBAR_LAYOUT_RELAXED } from '../../constants'
import type { SegmentOption, SettingsTab, SettingsView } from './settings-controls'
import type { Prefs } from '../../constants'
import { copy } from './copy'

/**
 * The settings page's Sidebar tab: the left sidebar's spacing, whose look
 * belongs to no feature (packages/client/src/theme/sidebar.css), so the tab
 * writes that row itself. The footer takeover, the account-hold language, the
 * search button with its style, the entry editor, the Active / Archived view,
 * the hover peek and the conversation details rail are the features' own rows,
 * placed here by their manifests (D76).
 */
export function createSettingsSidebarTab(): SettingsTab {
  const rows = (view: SettingsView) => {
    const prefs = view.prefs
    const write = view.write
    const controls = view.controls
    const layoutOptions: SegmentOption<Prefs['sidebarLayout']>[] = [
      { value: SIDEBAR_LAYOUT_RELAXED, label: copy('sidebarLayoutRelaxed') },
      { value: SIDEBAR_LAYOUT_COMPACT, label: copy('sidebarLayoutCompact') },
    ]
    return [
      controls.item(50, 'sidebarLayout', copy('sidebarLayoutTitle'), null,
        controls.segment(layoutOptions, prefs.sidebarLayout, value => { write({ sidebarLayout: value }) })),
    ]
  }
  return {
    id: 'sidebar', label: () => copy('tabSidebar'),
    groups: () => [{ id: 'sidebar', label: () => copy('groupSidebar'), rows }],
  }
}
