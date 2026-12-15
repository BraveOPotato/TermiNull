/**
 * App state. One zustand store holds *data*; behaviour lives in plain action
 * modules next to this file (data.ts, tabs.ts, transfers.ts), which read and
 * write through `useStore.getState()/setState()`. Components subscribe with
 * selectors: `useStore(s => s.tabs)`.
 */
import { create } from 'zustand'
import type { AppInfo } from '../api'
import type { AddressBookmark, Collections, Config, SuggestState, Tab, Transfer, TransferHistoryItem } from '../types'
import { emptyCollections } from './collections'
import type { LayoutName } from '../common/constants'
import type { SavedStep } from '../terminal/automation'
import type { QmPrompt, QmRun } from './quick-commands'
import defaultSetting from '../common/default-setting'
import type { RightTab } from './right-panel'

export type SettingTab = 'bookmarks' | 'terminalThemes' | 'quickCommands' | 'profiles' | 'triggers' | 'widgets' | 'setting'

/** App state; the persisted collections come from `Collections` (types.ts). */
export interface State extends Collections {
  ready: boolean
  appInfo: AppInfo
  config: Config

  /** local folders, kept in localStorage like electerm */
  addressBookmarksLocal: AddressBookmark[]
  transferHistory: TransferHistoryItem[]
  workspaceSaveOpen: boolean
  /** sync type -> direction while it runs */
  syncing: Record<string, 'up' | 'down'>
  syncServerStatus: Record<string, import('./sync').ServerStatus | undefined>
  batchOp: import('./batch-op').BatchState
  triggerSessionOpen: boolean
  runningQuickCommands: Record<string, QmRun>
  qmPrompts: QmPrompt[]
  qmRecording: { tabId: string, count: number } | null
  qmRecordedSteps: SavedStep[] | null
  /** quick command waiting for the terminal picker */
  qmRunInTabsId: string

  // tabs & layout
  tabs: Tab[]
  /** active tab id per layout pane (index = tab.batch) */
  activeTabIds: string[]
  /** the pane that has focus */
  currentBatch: number
  layout: LayoutName

  // ui
  openedSideBar: '' | 'bookmarks' | 'history'
  sideBarPinned: boolean
  /** bookmarks tab: itemId 'g:<id>' = that folder's settings; groupId = folder of a new bookmark */
  setting: { open: boolean, tab: SettingTab, itemId: string, groupId?: string }
  quickCommandBarOpen: boolean
  transferListOpen: boolean
  fullscreen: boolean
  transfers: Transfer[]
  /** footer batch input: target tabs, and past inputs */
  batchInputSelectedTabIds: string[]
  batchInputs: string[]
  suggest: SuggestState | null
  /** right side panel (terminal info) */
  rightPanelVisible: boolean
  rightPanelTab: RightTab
  /** cmd history / quick commands live in the right panel instead of the footer */
  cmdHistoryInRightPanel: boolean
  quickCommandsInRightPanel: boolean
  rightPanelPinned: boolean
  rightPanelWidth: number
}

export const useStore = create<State>(() => ({
  ready: false,
  appInfo: { platform: 'linux', home: '', defaultShell: '', version: '', dataDir: '', argv: [], repository: '' },
  config: { ...defaultSetting },
  ...emptyCollections(),
  addressBookmarksLocal: [],
  workspaceSaveOpen: false,
  syncing: {},
  syncServerStatus: {},
  batchOp: { status: 'idle', current: '', steps: [] },
  triggerSessionOpen: false,
  runningQuickCommands: {},
  qmPrompts: [],
  qmRecording: null,
  qmRecordedSteps: null,
  qmRunInTabsId: '',
  tabs: [],
  activeTabIds: [],
  currentBatch: 0,
  layout: (localStorage.getItem('layout') as LayoutName) || 'c1',
  openedSideBar: '',
  sideBarPinned: localStorage.getItem('sidebar-pinned') === 'y',
  setting: { open: false, tab: 'bookmarks', itemId: '' },
  quickCommandBarOpen: false,
  transferListOpen: false,
  fullscreen: false,
  transfers: [],
  batchInputSelectedTabIds: [],
  suggest: null,
  rightPanelVisible: false,
  rightPanelTab: 'info',
  cmdHistoryInRightPanel: localStorage.getItem('cmd-history-in-right-panel') === 'true',
  quickCommandsInRightPanel: localStorage.getItem('quick-commands-in-right-panel') === 'true',
  rightPanelPinned: localStorage.getItem('right-panel-pinned') === 'true',
  rightPanelWidth: parseInt(localStorage.getItem('right-sidebar-width') || '', 10) || 340,
  batchInputs: (() => { try { return JSON.parse(localStorage.getItem('batch-inputs') || '[]') } catch { return [] } })()
}))

export const set = useStore.setState
export const get = useStore.getState
