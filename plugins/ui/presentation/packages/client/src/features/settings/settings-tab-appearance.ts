import * as React from 'react'
import { BACKGROUND_OPACITY_DEFAULT, BACKGROUND_OPACITY_MAX, BACKGROUND_OPACITY_MIN, PALETTE_CLAUDE, PALETTE_HOST, TYPEFACE_CLAUDE, TYPEFACE_HOST, TYPEFACE_SYSTEM } from '../../constants'
import { backgroundOpacityPercent } from '../../shared/background-opacity'
import { paletteCardsRow, paletteManageButton } from './palette-cards'
import { PercentControl } from './settings-percent-control'
import { TypefaceCards } from './typeface-cards'
import { copy } from './copy'
import type { SettingsItem, SettingsTab, SettingsView } from './settings-controls'

/**
 * The background fill's opacity row: the percentage field and the seekbar the
 * page's own scale row shares its control with (settings-percent-control.ts),
 * writing the preference the canvas fills read as a colour mix toward
 * transparent (shared/background-opacity.ts). The row stands only under the
 * skin's own palette, like the colour cards above it, and only while a
 * wallpaper plugin holds a layer behind the canvas for it to show through
 * (theme/third-party.css reads that plugin's mark on the body).
 */
function backgroundOpacityRow(view: SettingsView): SettingsItem {
  return view.controls.item(52, 'backgroundOpacity', copy('backgroundOpacityTitle'), null,
    React.createElement(PercentControl, {
      percent: backgroundOpacityPercent(view.prefs.backgroundOpacity),
      min: BACKGROUND_OPACITY_MIN,
      max: BACKGROUND_OPACITY_MAX,
      defaultPercent: Number(BACKGROUND_OPACITY_DEFAULT),
      fieldLabel: copy('backgroundOpacityPercentLabel'),
      trackLabel: copy('backgroundOpacityTrackLabel'),
      resetLabel: copy('backgroundOpacityReset'),
      onPick: percent => { view.write({ backgroundOpacity: String(percent) }) },
      onReset: () => { view.write({ backgroundOpacity: BACKGROUND_OPACITY_DEFAULT }) },
    }), {
      experimental: true, mark: 'backgroundOpacity', sub: true, parent: 'palette',
      hidden: !document.body.hasAttribute('data-we-wallpaper'),
    })
}

export function createSettingsAppearanceTab(): SettingsTab {
  function rows(view: SettingsView): SettingsItem[] {
    const prefs = view.prefs
    const write = view.write
    const controls = view.controls
    const ownPalette = prefs.palette !== PALETTE_HOST
    const paletteTitle = copy('paletteTitle')
    const items = [
      controls.item(5, 'sidebarBrand', copy('brandLockupTitle'), null,
        controls.toggle(prefs.sidebarBrand, on => { write({ sidebarBrand: on }) })),
      controls.item(20, 'typeface', copy('typefaceTitle'), null, React.createElement(TypefaceCards, { prefs, write }), {
        block: true,
        labels: [copy('typefaceRoleProse'), copy('typefaceRoleUi'), copy('typefaceRoleCode')],
        fields: ['fontProse', 'fontUi', 'fontCode'],
        aside: controls.segment([
          { value: TYPEFACE_CLAUDE, label: copy('typefaceClaude') },
          { value: TYPEFACE_SYSTEM, label: copy('typefaceSystem') },
          { value: TYPEFACE_HOST, label: copy('typefaceHost') },
        ], prefs.typeface, value => { write({ typeface: value }) }),
      }),
      controls.item(50, 'palette', paletteTitle, null,
        controls.toggle(ownPalette, on => { write({ palette: on ? PALETTE_CLAUDE : PALETTE_HOST }) }),
        { lead: ownPalette ? paletteManageButton() : null }),
    ]
    if (ownPalette) {
      items.push({
        ...paletteCardsRow(view), pref: 'paletteColors', parent: 'palette',
        labels: [paletteTitle, copy('paletteCardsTitle'), copy('paletteManage'), copy('paletteManagerTitle')],
      }, backgroundOpacityRow(view))
    }
    return items
  }
  return {
    id: 'appearance', label: () => copy('tabAppearance'),
    groups: () => [{ id: 'appearance', label: () => copy('groupAppearance'), rows }],
  }
}
