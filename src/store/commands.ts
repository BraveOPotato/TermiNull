/**
 * Commands typed into terminals: the shell's command history (electerm
 * store/common.js addCmdHistory) and the footer's batch input
 * (batch-input-history.js, tab.js batchInputSelectedTabIds).
 */
import { uid } from '../common/uid'
import { terminals } from '../components/terminal/registry'
import { replaceItems } from './data'
import { get, set } from './index'

const maxCmdHistory = 200
const maxBatchInput = 30

export function addCmdHistory (cmd: string) {
  if (!cmd.trim()) return
  const now = new Date().toISOString()
  const old = get().terminalCommandHistory
  const hit = old.find(x => x.cmd === cmd)
  let list = hit
    ? old.map(x => x === hit ? { ...x, count: x.count + 1, lastUseTime: now } : x)
    : [...old, { id: uid(), cmd, count: 1, lastUseTime: now }]
  // over the cap: drop the 20 least recently used
  if (list.length > maxCmdHistory) list = [...list].sort((a, b) => a.lastUseTime.localeCompare(b.lastUseTime)).slice(20)
  return replaceItems('terminalCommandHistory', list)
}

export const deleteCmdHistory = (cmd: string) =>
  replaceItems('terminalCommandHistory', get().terminalCommandHistory.filter(x => x.cmd !== cmd))

export const clearCmdHistory = () => replaceItems('terminalCommandHistory', [])

/** Type `cmd` + Enter into each terminal. */
export function runInTerminals (cmd: string, ids: string[]) {
  for (const id of ids) terminals.get(id)?.input(cmd + '\r')
}

/** Run a history entry in the active terminal (and count it again). */
export function runCmdFromHistory (cmd: string) {
  const { activeTabIds, currentBatch } = get()
  runInTerminals(cmd, [activeTabIds[currentBatch]])
  terminals.get(activeTabIds[currentBatch])?.term.focus()
  addCmdHistory(cmd)
}

// ---------- batch input ----------

const activeId = () => get().activeTabIds[get().currentBatch]

/** Drop closed tabs; never leave the selection empty. */
export function validBatchTabIds () {
  const live = new Set(get().tabs.map(x => x.id))
  const ids = get().batchInputSelectedTabIds.filter(id => live.has(id))
  return ids.length ? ids : [activeId()].filter(Boolean)
}

export function toggleBatchTab (id: string) {
  const ids = validBatchTabIds()
  const next = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]
  set({ batchInputSelectedTabIds: next.length ? next : [activeId()] })
}

export const selectBatchTabs = (ids: string[]) => set({ batchInputSelectedTabIds: ids.length ? ids : [activeId()] })

export function batchInput (cmd: string) {
  runInTerminals(cmd, validBatchTabIds())
  const list = [...get().batchInputs.filter(x => x !== cmd), cmd].slice(-maxBatchInput)
  set({ batchInputs: list })
  try { localStorage.setItem('batch-inputs', JSON.stringify(list)) } catch { /* private mode */ }
}
