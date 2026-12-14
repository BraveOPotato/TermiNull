/**
 * Right side panel actions (electerm store/common.js): the info panel, and the
 * cmd history / quick command panels when docked there instead of the footer.
 */
import { get, set } from '.'

export type RightTab = 'info' | 'cmdHistory' | 'quickCommands'
const dockKeys = { cmdHistory: 'cmd-history-in-right-panel', quickCommands: 'quick-commands-in-right-panel' } as const
const dockState = { cmdHistory: 'cmdHistoryInRightPanel', quickCommands: 'quickCommandsInRightPanel' } as const

export const loadDocked = (tab: keyof typeof dockKeys) => localStorage.getItem(dockKeys[tab]) === 'true'

export const openRightPanel = (tab: RightTab) => set({ rightPanelVisible: true, rightPanelTab: tab })

/** the footer trigger: open, or close when it is already showing */
export function toggleRightPanel (tab: RightTab) {
  const s = get()
  if (s.rightPanelVisible && s.rightPanelTab === tab) set({ rightPanelVisible: false })
  else openRightPanel(tab)
}

/** move a footer panel into the right panel (or back) and show it there */
export function dock (tab: keyof typeof dockKeys, docked: boolean) {
  localStorage.setItem(dockKeys[tab], String(docked))
  set({ [dockState[tab]]: docked })
  if (docked) openRightPanel(tab)
  else if (get().rightPanelTab === tab) set({ rightPanelVisible: false })
}
