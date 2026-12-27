/** Content retention for hidden sidebars and collapsed rails. */
import type { SidebarRootComponentProps } from './contract/slots.ts'

type CollapseInputs = Pick<SidebarRootComponentProps, 'collapsed' | 'drawer' | 'width'> & {
  darwinDesktop: boolean
  windowsTitlebar: boolean
  settled: boolean
}

/**
 * Keep expanded content mounted in a closed drawer or hidden macOS column.
 * @param inputs - Current geometry, platform chrome and rail fade state.
 * @param lastWideWidth - Content width before the column started closing.
 * @returns Content visibility, rail fade and the width to retain while clipped.
 */
export function resolveSidebarCollapse(
  inputs: CollapseInputs,
  lastWideWidth: number,
): { wide: boolean; fading: boolean; contentWidth: number } {
  const { collapsed, drawer, width, darwinDesktop, windowsTitlebar, settled } = inputs
  const retainContent = drawer || darwinDesktop
  const wide = retainContent || !collapsed || (!windowsTitlebar && !settled)
  return {
    wide,
    fading: !retainContent && collapsed && wide,
    contentWidth: drawer || !collapsed ? width : lastWideWidth,
  }
}
