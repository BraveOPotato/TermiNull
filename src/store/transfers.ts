/** File transfer queue: at most `maxParallel` run at once, the rest wait. */
import * as api from '../api'
import { uid } from '../common/uid'
import { get, set } from './index'
import { addItem, delItems } from './data'
import type { Transfer } from '../types'

const maxParallel = 5
const maxTransferHistory = 100

/** Fired with the tab id when a transfer ends, so file lists can refresh. */
export const transferEvents = new EventTarget()

type NewTransfer = Omit<Transfer, 'id' | 'transferred' | 'total' | 'startTime' | 'status'>

export function addTransfers (list: NewTransfer[]) {
  const items: Transfer[] = list.map(x => ({
    ...x, id: uid(), transferred: 0, total: 0, startTime: 0, status: 'pending'
  }))
  set({ transfers: [...get().transfers, ...items] })
  pump()
}

function patch (id: string, p: Partial<Transfer>) {
  set({ transfers: get().transfers.map(x => x.id === id ? { ...x, ...p } : x) })
}

function pump () {
  const all = get().transfers
  let free = maxParallel - all.filter(x => x.status === 'running').length
  for (const tr of all) {
    if (free <= 0) break
    if (tr.status !== 'pending') continue
    free--
    run(tr)
  }
}

async function run (tr: Transfer) {
  patch(tr.id, { status: 'running', startTime: Date.now() })
  try {
    await api.transferStart(tr.id, tr.srcFs, tr.fromPath, tr.dstFs, tr.toPath, (transferred, total) => {
      patch(tr.id, { transferred, total })
    })
    patch(tr.id, { status: 'done' })
  } catch (e) {
    const cancelled = String(e) === 'cancelled'
    patch(tr.id, { status: cancelled ? 'cancelled' : 'error', error: String(e) })
  }
  record(get().transfers.find(x => x.id === tr.id) || tr)
  transferEvents.dispatchEvent(new CustomEvent('done', { detail: tr.tabId }))
  pump()
}

/** electerm transferHistory, newest first, unless disableTransferHistory */
function record (tr: Transfer) {
  if (get().config.disableTransferHistory || tr.status === 'running' || tr.status === 'pending') return
  const finishTime = Date.now()
  const tab = get().tabs.find(x => x.id === tr.tabId)
  addItem('transferHistory', {
    id: tr.id, title: tr.title, typeFrom: tr.typeFrom, typeTo: tr.typeTo, host: tab?.host || '',
    fromPath: tr.fromPath, toPath: tr.toPath, size: tr.total, startTime: tr.startTime, finishTime,
    speed: Math.round(tr.total / Math.max(1, (finishTime - tr.startTime) / 1000)), status: tr.status, error: tr.error
  }, true)
  const extra = get().transferHistory.slice(maxTransferHistory)
  if (extra.length) delItems('transferHistory', extra.map(x => x.id))
}

export function clearTransferHistory () {
  delItems('transferHistory', get().transferHistory.map(x => x.id))
}

export function cancelTransfer (id: string) {
  const tr = get().transfers.find(x => x.id === id)
  if (tr?.status === 'running') api.transferCancel(id)
  else if (tr?.status === 'pending') patch(id, { status: 'cancelled' })
}

export function clearFinishedTransfers () {
  set({ transfers: get().transfers.filter(x => x.status === 'running' || x.status === 'pending') })
}
