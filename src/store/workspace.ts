/**
 * Workspaces (electerm): a named layout plus the bookmark tabs open in each
 * pane. Only bookmark tabs are saved; loading replaces every open tab.
 */
import { layouts, type LayoutName } from '../common/constants'
import { uid } from '../common/uid'
import type { Workspace } from '../types'
import { get } from './index'
import { addItem, delItems, editItem } from './data'
import { addTab, closeTabs, setLayout } from './tabs'

export function currentWorkspaceState (): Pick<Workspace, 'layout' | 'tabsByBatch'> {
  const { layout, tabs } = get()
  const tabsByBatch: Workspace['tabsByBatch'] = {}
  for (const t of tabs) {
    if (!t.srcId || !get().bookmarks.some(b => b.id === t.srcId)) continue
    ;(tabsByBatch[t.batch || 0] ||= []).push({ srcId: t.srcId, sshSftpSplitView: t.sshSftpSplitView })
  }
  return { layout, tabsByBatch }
}

export function saveWorkspace (name: string, id?: string) {
  const now = Date.now()
  if (id) return editItem('workspaces', id, { name, ...currentWorkspaceState(), updatedAt: now })
  return addItem('workspaces', { id: uid(), name, ...currentWorkspaceState(), createdAt: now, updatedAt: now })
}

export function loadWorkspace (id: string) {
  const ws = get().workspaces.find(w => w.id === id)
  if (!ws || !Object.hasOwn(layouts, ws.layout) || !ws.tabsByBatch) return
  closeTabs(get().tabs.map(t => t.id))
  setLayout(ws.layout as LayoutName)
  for (const [batch, infos] of Object.entries(ws.tabsByBatch)) {
    for (const { srcId, sshSftpSplitView } of Array.isArray(infos) ? infos : []) {
      const b = get().bookmarks.find(x => x.id === srcId)
      if (b) addTab({ ...b, sshSftpSplitView }, Number(batch))
    }
  }
}

export const deleteWorkspace = (id: string) => delItems('workspaces', [id])
