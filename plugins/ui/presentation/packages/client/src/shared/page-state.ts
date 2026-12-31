import * as React from 'react'
import { DARK_THEME_ATTRIBUTE } from '../../../contracts/src/dom.ts'
import { subscribeMutations } from '../../../engine/src/bus.ts'
import { MOTION_ATTR } from '../constants'
import { motionReduced } from '../core/prefs'

/** React hooks over live `<body>` appearance and motion attributes, driven by the shared mutation bus (D40). */

function pageAppearance(): 'dark' | 'light' {
  return document.body.hasAttribute(DARK_THEME_ATTRIBUTE) ? 'dark' : 'light'
}

export function usePageAppearance() {
  const [appearance, setAppearance] = React.useState(pageAppearance)
  React.useEffect(
    () => subscribeMutations(document.body, { attributes: true, attributeFilter: [DARK_THEME_ATTRIBUTE] }, () => setAppearance(pageAppearance())),
    [],
  )
  return appearance
}

export function useDarkTheme(): boolean {
  return usePageAppearance() === 'dark'
}

export function useMotionReduced(): boolean {
  const [reduced, setReduced] = React.useState(motionReduced)
  React.useEffect(
    () => subscribeMutations(document.body, { attributes: true, attributeFilter: [MOTION_ATTR] }, () => setReduced(motionReduced())),
    [],
  )
  return reduced
}
