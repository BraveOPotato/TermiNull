/**
 * Batch operations (electerm batch-op-runner): a JSON array of steps run in
 * order, stopping at the first failure.
 *   { name, action: 'connect' | 'command' | 'sftp_upload' | 'sftp_download',
 *     prevDelay?, afterDelay?, params? , command? , localPath?, remotePath? }
 * `connect` opens an ssh tab that later steps act on.
 */
import * as api from '../api'
import { terminals } from '../components/terminal/registry'
import { get, set, useStore } from './index'
import { addTab } from './tabs'
import { addTransfers } from './transfers'
import type { Tab } from '../types'

export interface BatchStep {
  name?: string
  action: string
  prevDelay?: number
  afterDelay?: number
  params?: Record<string, unknown>
  [k: string]: unknown
}
export interface BatchLog { name: string, status: 'success' | 'error', error?: string }
export interface BatchState { status: 'idle' | 'running' | 'completed' | 'error', current: string, steps: BatchLog[] }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** resolves when `pick` returns a value, rejects after `ms` */
function waitFor<T> (pick: () => T | undefined, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = () => {
      let v: T | undefined
      try { v = pick() } catch (e) { done(); return reject(e) }
      if (v !== undefined) { done(); resolve(v) }
    }
    const unsub = useStore.subscribe(check)
    const timer = setTimeout(() => { done(); reject(new Error(what + ' timeout')) }, ms)
    const done = () => { unsub(); clearTimeout(timer) }
    check()
  })
}

// connect params a workflow may set (no scripts, exec or env from a file)
const connectFields = ['host', 'port', 'username', 'password', 'privateKey', 'privateKeyPath', 'passphrase', 'certificate',
  'authType', 'profile', 'enableSftp', 'enableSsh', 'useSshAgent', 'sshAgent', 'agentForward', 'term', 'encode', 'envLang',
  'startDirectory', 'startDirectoryLocal', 'proxy', 'x11', 'sshTunnels', 'connectionHoppings']

async function connect (p: Record<string, unknown>, name?: string) {
  const tab = Object.fromEntries(connectFields.filter(k => p[k] !== undefined).map(k => [k, p[k]])) as Partial<Tab>
  if (!tab.authType) tab.authType = (tab.privateKey || tab.privateKeyPath) && !tab.password ? 'privateKey' : 'password'
  const { id } = addTab({ port: 22, useSshAgent: true, ...tab, type: 'ssh', title: name || `SSH: ${p.host}`, pane: 'terminal' })
  await waitFor(() => {
    const t = get().tabs.find(x => x.id === id)
    if (!t) throw new Error('tab closed')
    if (t.status === 'error') throw new Error('Connection failed')
    return t.status === 'success' ? t : undefined
  }, 30_000, 'Connection')
  return id
}

async function sftp (tabId: string, localPath: string, remotePath: string, upload: boolean) {
  await api.sftpOpen(tabId)
  const [srcFs, fromPath, dstFs, toPath] = upload ? ['local', localPath, tabId, remotePath] : [tabId, remotePath, 'local', localPath]
  const st = await api.fs.stat(srcFs, fromPath)
  const before = new Set(get().transfers.map(x => x.id))
  addTransfers([{
    typeFrom: upload ? 'local' : 'remote', typeTo: upload ? 'remote' : 'local', srcFs, dstFs, fromPath, toPath,
    title: fromPath.split(/[\\/]/).pop() || fromPath, isDirectory: st.isDirectory, tabId
  }])
  const id = get().transfers.find(x => !before.has(x.id))!.id
  await waitFor(() => {
    const tr = get().transfers.find(x => x.id === id)
    if (!tr || tr.status === 'cancelled') throw new Error('Transfer cancelled')
    if (tr.status === 'error') throw new Error('Transfer failed: ' + tr.error)
    return tr.status === 'done' ? tr : undefined
  }, 3600_000, 'Transfer')
}

let tabId = ''

async function step (s: BatchStep) {
  const p = { ...s, ...(s.params || {}) }
  if (!s.action) throw new Error('Step must have an "action" field')
  if (Number(s.prevDelay) > 0) await sleep(Number(s.prevDelay))
  switch (s.action) {
    case 'connect':
      tabId = await connect(p, s.name)
      break
    case 'command': {
      if (!tabId) throw new Error('No active tab. Please connect first.')
      const h = await waitFor(() => terminals.get(tabId), 10_000, 'Terminal')
      h.input(String(p.command ?? '') + '\r')
      break
    }
    case 'sftp_upload':
    case 'sftp_download':
      if (!tabId) throw new Error('No active tab. Please connect first.')
      await sftp(tabId, String(p.localPath ?? ''), String(p.remotePath ?? ''), s.action === 'sftp_upload')
      break
    default:
      throw new Error(`Unknown action: ${s.action}`)
  }
  if (Number(s.afterDelay) > 0) await sleep(Number(s.afterDelay))
}

const setBatch = (p: Partial<BatchState>) => set({ batchOp: { ...get().batchOp, ...p } })

export async function runBatchOp (steps: unknown) {
  if (!Array.isArray(steps)) throw new Error('Workflow must be an array')
  tabId = ''
  setBatch({ status: 'running', current: '', steps: [] })
  for (const s of steps as BatchStep[]) {
    const name = s?.name || s?.action || 'unnamed'
    setBatch({ current: name })
    try {
      await step(s)
      setBatch({ steps: [...get().batchOp.steps, { name, status: 'success' }] })
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      setBatch({ status: 'error', current: '', steps: [...get().batchOp.steps, { name, status: 'error', error }] })
      throw e
    }
  }
  setBatch({ status: 'completed', current: '' })
}

/** `electerm -bo file.json` */
export async function runBatchOpFile (path: string) {
  return runBatchOp(JSON.parse(await api.fs.readText('local', path)))
}
