export const defaultBookmarkGroupId = 'default'
/** electerm's stock bookmark/folder color: counts as no color */
export const noColor = '#0088cc'
export const footerHeight = 36
export const tabsHeight = 36
export const sidebarWidth = 43
export const maxHistory = 50
export const isMac = navigator.platform.toUpperCase().includes('MAC')
export const isWin = navigator.platform.toUpperCase().includes('WIN')
export const ctrlOrCmd = isMac ? 'Meta' : 'Control'

export const terminalTypes = [
  'xterm-256color', 'xterm-new', 'xterm-color', 'xterm-vt220', 'xterm', 'linux', 'vt100', 'ansi', 'rxvt'
]

/** Split layouts: name -> [columns, rows] of the pane grid. */
export const layouts = {
  c1: { desc: 'single', grid: '"a"' },
  c2: { desc: 'twoColumns', grid: '"a b"' },
  c3: { desc: 'threeColumns', grid: '"a b c"' },
  r2: { desc: 'twoRows', grid: '"a" "b"' },
  r3: { desc: 'threeRows', grid: '"a" "b" "c"' },
  c2x2: { desc: 'grid2x2', grid: '"a b" "c d"' },
  c1r2: { desc: 'twoRowsRight', grid: '"a b" "a c"' },
  r1c2: { desc: 'twoColumnsBottom', grid: '"a a" "b c"' }
} as const
export type LayoutName = keyof typeof layouts
export const layoutAreas = ['a', 'b', 'c', 'd']
export const paneCount = (l: LayoutName) => new Set(layouts[l].grid.replace(/[" ]/g, '')).size
