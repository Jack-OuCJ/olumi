import * as React from 'react'
import { BRAND_CLAUDE, BRAND_DEEPSEEK, INTERFACE_FONT_SIZE_DEFAULT, INTERFACE_FONT_SIZE_MAX, INTERFACE_FONT_SIZE_MIN, PAGE_ZOOM_DEFAULT, PAGE_ZOOM_MAX, PAGE_ZOOM_MIN, PALETTE_COLORING_BRAND, USERNAME_MAX } from '../../constants'
import { PALETTE_CARDS } from 'virtual:dsh-claude-style/generated'
import { createHostToast } from '../../shared/host-toast'
import { FONT_AREAS, interfaceFontSizePercent } from '../../shared/interface-font-size'
import { FontSizeRow } from './settings-font-sizes'
import { pageZoomPercent } from '../../shared/page-zoom'
import { cardSchemes, presetLabel, schemeLabel } from './palette-parts'
import { PercentControl } from './settings-percent-control'
import { PreviewCards } from '../../shared/preview-cards'
import type { Prefs } from '../../constants'
import type { PreviewOption } from '../../shared/preview-cards'
import type { SettingsTab, SettingsView } from './settings-controls'
import { copy } from './copy'

export function createSettingsGeneralTab(): SettingsTab {
  const toast = createHostToast()

  /** The name of the colour card that is keeping the page's colours fixed. */
  function paletteName(prefs: Prefs) {
    const scheme = cardSchemes(prefs).find(card => card.id === prefs.paletteColors)
    return scheme ? schemeLabel(scheme) : copy('paletteCustom')
  }

  function themePicker(prefs: Prefs, write: SettingsView['write']) {
    const options: PreviewOption<Prefs['brand']>[] = ([BRAND_DEEPSEEK, BRAND_CLAUDE] as const).map(value => ({
      value,
      label: presetLabel(value),
      content: React.createElement('span', {
        className: 'dsh-claude-brand-card-logo',
        'aria-hidden': 'true',
        style: { backgroundColor: PALETTE_CARDS.find(card => card.id === value)?.accent },
      }),
    }))
    return React.createElement(PreviewCards<Prefs['brand']>, {
      cardClass: 'dsh-claude-brand-card',
      options,
      label: copy('brandTitle'),
      showLabels: true,
      value: prefs.brand,
      write: (value: Prefs['brand']) => write({ brand: value }),
      press: (option) => {
        write({ brand: option.value })
        if (prefs.paletteColors === PALETTE_COLORING_BRAND) return
        toast.show({
          text: copy('paletteFixed', { name: paletteName(prefs) }),
          actions: [{
            label: copy('paletteFollowBrand'),
            onClick: () => {
              write({ paletteColors: PALETTE_COLORING_BRAND })
              toast.hide()
            },
          }],
        })
      },
    })
  }

  function rows(view: SettingsView) {
    const prefs = view.prefs
    const write = view.write
    const controls = view.controls
    const username = view.username
    return [
      {
        rank: 10,
        node: controls.row(
          'brand',
          copy('brandTitle'),
          copy('brandDesc'),
          themePicker(prefs, write),
          { block: true },
        ),
      },
      {
        rank: 20,
        node: controls.row(
          'username',
          copy('usernameTitle'),
          copy('usernameDesc'),
          React.createElement('input', {
            type: 'text',
            className: 'dsh-claude-settings-input',
            'aria-label': copy('usernameTitle'),
            value: username.value,
            maxLength: USERNAME_MAX,
            placeholder: copy('usernamePlaceholder'),
            spellCheck: false,
            autoComplete: 'off',
            onChange: username.onChange,
            onCompositionStart: username.onCompositionStart,
            onCompositionEnd: username.onCompositionEnd,
            onBlur: username.onBlur,
            onKeyDown: username.onKeyDown,
          }),
        ),
      },
      {
        rank: 30,
        node: controls.row(
          'pageZoom',
          copy('pageZoomTitle'),
          null,
          React.createElement(PercentControl, {
            percent: pageZoomPercent(prefs.pageZoom),
            min: PAGE_ZOOM_MIN,
            max: PAGE_ZOOM_MAX,
            defaultPercent: Number(PAGE_ZOOM_DEFAULT),
            fieldLabel: copy('pageZoomPercentLabel'),
            trackLabel: copy('pageZoomTrackLabel'),
            resetLabel: copy('pageZoomReset'),
            onPick: percent => { write({ pageZoom: String(percent) }) },
            onReset: () => { write({ pageZoom: PAGE_ZOOM_DEFAULT }) },
          }),
          { experimental: true },
        ),
      },
      {
        rank: 35,
        node: controls.row(
          'interfaceFontSize',
          copy('interfaceFontSizeTitle'),
          copy('interfaceFontSizeDesc'),
          React.createElement(PercentControl, {
            percent: interfaceFontSizePercent(prefs.interfaceFontSize),
            min: INTERFACE_FONT_SIZE_MIN,
            max: INTERFACE_FONT_SIZE_MAX,
            defaultPercent: Number(INTERFACE_FONT_SIZE_DEFAULT),
            fieldLabel: copy('interfaceFontSizePercentLabel'),
            trackLabel: copy('interfaceFontSizeTrackLabel'),
            resetLabel: copy('interfaceFontSizeReset'),
            onPick: percent => { write({ interfaceFontSize: String(percent) }) },
            onReset: () => { write({ interfaceFontSize: INTERFACE_FONT_SIZE_DEFAULT }) },
          }),
        ),
      },
    ]
  }
  return {
    id: 'general',
    label: () => copy('tabGeneral'),
    groups: () => [
      { id: 'general', label: () => copy('groupBasics'), rows },
      {
        id: 'font-sizes', label: () => copy('fontSizes'),
        rows: ({ prefs, controls }) => FONT_AREAS.map((area, rank) => ({
          rank, node: React.createElement(FontSizeRow, { key: area, area, prefs, row: controls.row }),
        })),
      },
      { id: 'billing', label: () => copy('groupBilling') },
    ],
  }
}
