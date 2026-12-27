/** Grid transitions and focus access to the sidebar and its external opener. */

interface TrackInputs {
  viewport: number
  rightbarTrack: string
  sidebarCollapsed: boolean
  centeredSidebar: boolean
  darwin: boolean
  drawer: boolean
  moving: boolean
}

/**
 * Apply geometry changes immediately, even during a sidebar transition.
 * @param inputs - Current frame geometry, sidebar presentation and pending motion.
 * @param previousGeometry - Last committed viewport and right panel occupancy.
 * @param previousToggle - Last committed sidebar and fold state.
 * @returns Transition decisions and focus access for the current frame.
 */
export function resolveTrackMotion(
  inputs: TrackInputs,
  previousGeometry: Pick<TrackInputs, 'viewport' | 'rightbarTrack'>,
  previousToggle: Pick<TrackInputs, 'sidebarCollapsed' | 'centeredSidebar'>,
): { instant: boolean; toggled: boolean; animateTracks: boolean; sidebarInert: boolean; leadingMounted: boolean } {
  const { viewport, rightbarTrack, sidebarCollapsed, centeredSidebar, darwin, drawer, moving } = inputs
  const instant = (darwin && !drawer) || previousGeometry.viewport !== viewport
    || previousGeometry.rightbarTrack !== rightbarTrack
  const toggled = previousToggle.sidebarCollapsed !== sidebarCollapsed
    || previousToggle.centeredSidebar !== centeredSidebar
  return {
    instant, toggled,
    animateTracks: !instant && (moving || toggled),
    sidebarInert: sidebarCollapsed && (drawer || darwin),
    leadingMounted: drawer || darwin && sidebarCollapsed,
  }
}
