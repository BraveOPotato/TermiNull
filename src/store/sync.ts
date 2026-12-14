/**
 * Settings sync (electerm store/sync.js). The Rust side only moves files
 * (src-tauri sync_*); this decides which files, encrypts, and applies them.
 * Gist layout and encryption match electerm, so both apps can share a gist.
 */
import { Modal, message } from 'antd'
import { open, save } from '@tauri-apps/plugin-dialog'
import * as api from '../api'
import { t } from '../common/i18n'
import { ensureDefaultGroup, replaceItems, updateConfig } from './data'
import { get, set, useStore, type State } from './index'
import type { Collection, Config } from '../types'

export const SYNC_TYPES = ['github', 'gitee', 'custom', 'cloud', 'webdav'] as const
export type SyncType = typeof SYNC_TYPES[number]

/** the data-select checkboxes -> what they sync */
export const SYNC_DATA: Record<string, string[]> = {
  settings: ['config'],
  bookmarks: ['bookmarks', 'bookmarkGroups'],
  terminalThemes: ['terminalThemes'],
  quickCommands: ['quickCommands'],
  profiles: ['profiles'],
  addressBookmarks: ['addressBookmarks'],
  workspaces: ['workspaces'],
  triggers: ['triggers']
}
type Synced = Extract<Collection, keyof State>

/** these carry credentials, so they get the sync password */
const ENCRYPTED = new Set(['bookmarks', 'profiles', 'aiConfigs'])
export const CLOUD_API = 'https://sync.electerm.org/api/sync'
const MAX_CLOUD_KB = 280

/** settings that travel; everything else describes this machine */
const CONFIG_KEYS = [
  'keepaliveInterval', 'rightClickSelectsWord', 'mouseEventsRequireAlt', 'rightClickBehavior',
  'ctrlOrMetaOpenTerminalLink', 'hotkey', 'sshReadyTimeout', 'scrollback', 'scrollOnEraseInDisplay',
  'fontSize', 'execWindows', 'execMac', 'execLinux', 'execWindowsArgs', 'execMacArgs', 'execLinuxArgs',
  'disableSshHistory', 'disableTransferHistory', 'terminalType', 'keepaliveCountMax', 'saveTerminalLogToFile',
  'checkUpdateOnStart', 'cursorBlink', 'cursorStyle', 'terminalWordSeparator', 'confirmBeforeExit',
  'autoRefreshWhenSwitchToSftp', 'addTimeStampToTermLog', 'showHiddenFilesOnSftpStart', 'terminalInfos',
  'remoteMonitorBarEnabled', 'remoteMonitorBarItems', 'filePropsEnabled', 'hideIP', 'terminalTimeout',
  'theme', 'language', 'copyWhenSelect', 'customCss', 'dataSyncSelected', 'activeAIConfigId',
  'disableDeveloperTool', 'terminalBackgroundText', 'terminalBackgroundTextSize',
  'terminalBackgroundTextColor', 'terminalBackgroundTextFontFamily'
]
/** never overwritten by an import: they belong to this install */
const LOCAL_KEYS = ['tokenElecterm', 'host', 'port', 'server', 'wsHost', 'wsPort', 'useSystemTitleBar', 'sessionLogPath']

export interface ServerStatus { lastSyncTime: number, electermVersion: string, deviceName: string }
export type SyncSetting = Record<string, string | number | boolean | undefined>

export const syncSetting = (): SyncSetting => (get().config.syncSetting as SyncSetting) || {}
const s = (type: SyncType, k: string) => String(syncSetting()[type + k] ?? '')

export function updateSyncSetting (patch: SyncSetting) {
  return updateConfig({ syncSetting: { ...syncSetting(), ...patch } } as Partial<Config>)
}

/** null until the type has what it needs */
export function syncRequest (type: SyncType) {
  const proxy = s(type, 'Proxy')
  switch (type) {
    case 'github':
    case 'gitee':
      return s(type, 'AccessToken') && s(type, 'GistId') ? { proxy, target: { type, token: s(type, 'AccessToken'), gistId: s(type, 'GistId') } } : null
    case 'custom':
      return s(type, 'AccessToken') && s(type, 'ApiUrl') ? { proxy, target: { type, token: s(type, 'AccessToken'), apiUrl: s(type, 'ApiUrl'), userId: s(type, 'GistId') } } : null
    case 'cloud':
      return s(type, 'AccessToken') ? { proxy, target: { type, token: s(type, 'AccessToken'), apiUrl: s(type, 'ApiUrl') || CLOUD_API } } : null
    case 'webdav':
      return s(type, 'ServerUrl') && s(type, 'Username') && s(type, 'Password')
        ? { proxy, target: { type, serverUrl: s(type, 'ServerUrl'), username: s(type, 'Username'), password: s(type, 'Password'), skipVerify: !!syncSetting().webdavSkipVerify } }
        : null
  }
}

export function selectedData (all = false) {
  const sel = String(get().config.dataSyncSelected || 'all')
  const keys = all || sel === 'all' ? Object.keys(SYNC_DATA) : sel.split(',').filter(k => SYNC_DATA[k])
  return { names: keys.filter(k => k !== 'settings').flatMap(k => SYNC_DATA[k]) as Synced[], withConfig: keys.includes('settings') }
}

export function toggleDataSelected (key: string) {
  const sel = String(get().config.dataSyncSelected || 'all')
  const arr = sel === 'all' ? Object.keys(SYNC_DATA) : sel.split(',').filter(Boolean)
  const next = arr.includes(key) ? arr.filter(k => k !== key) : [...arr, key]
  return updateConfig({ dataSyncSelected: next.length === Object.keys(SYNC_DATA).length ? 'all' : next.join(',') })
}

// ---------- encode / decode ----------

async function encode (items: unknown[], pass: string, name: string) {
  const str = JSON.stringify(items)
  return pass && ENCRYPTED.has(name) ? api.syncEncrypt(str, pass) : str
}

/** fail closed: plain data where a password is set means someone swapped it */
export async function decode (str: string, pass: string, name: string) {
  if (str.startsWith('[')) {
    if (pass && ENCRYPTED.has(name)) {
      throw new Error('Sync data is plaintext but a sync password is configured. This may indicate the data was tampered with or the sync backend is compromised. Aborting sync download for safety.')
    }
    return JSON.parse(str) as unknown[]
  }
  return JSON.parse(await api.syncDecrypt(str, pass)) as unknown[]
}

function stripLocal (conf: Record<string, unknown>) {
  const c = { ...conf }
  LOCAL_KEYS.forEach(k => delete c[k])
  return c
}

/** a synced config never brings auto sync or credentials along; a full backup brings credentials */
async function applyConfig (conf: unknown, fromBackup = false) {
  if (!conf || typeof conf !== 'object') return
  const c = stripLocal(conf as Record<string, unknown>)
  if (!fromBackup) delete c.syncSetting
  else if (c.syncSetting) c.syncSetting = { ...(c.syncSetting as SyncSetting), autoSync: syncSetting().autoSync }
  await updateConfig(c as Partial<Config>)
}

// ---------- the three operations ----------

let applying = false
const busy = new Set<SyncType>()

async function guarded<T> (type: SyncType, dir: 'up' | 'down', fn: () => Promise<T>) {
  if (busy.has(type)) return undefined
  busy.add(type)
  set({ syncing: { ...get().syncing, [type]: dir } })
  try {
    return await fn()
  } finally {
    busy.delete(type)
    const { [type]: _, ...rest } = get().syncing
    set({ syncing: rest })
  }
}

function confirmUnencrypted (type: SyncType) {
  return new Promise<boolean>(resolve => Modal.confirm({
    title: t('uploadSettings'),
    content: `${t('unencryptedSyncDetails')} (${type})`,
    okText: t('upload'),
    okButtonProps: { danger: true },
    autoFocusButton: 'cancel',
    onOk: () => resolve(true),
    onCancel: () => resolve(false)
  }))
}

export async function testSync (type: SyncType) {
  const req = syncRequest(type)
  if (!req) throw new Error('sync is not configured')
  await api.syncTest(req)
}

/** true when it uploaded */
export function uploadSync (type: SyncType, automatic = false) {
  return guarded(type, 'up', async () => {
    const req = syncRequest(type)
    if (!req) return false
    const pass = s(type, 'SyncPassword')
    if (!automatic && !pass && !await confirmUnencrypted(type)) return false
    const { names, withConfig } = selectedData()
    const files: Record<string, string> = {}
    for (const n of names) {
      files[n + '.json'] = await encode(get()[n] as unknown[], pass, n)
      files[n + '.order.json'] = 'empty'
    }
    if (withConfig) {
      const c = get().config as Record<string, unknown>
      files['userConfig.json'] = JSON.stringify(Object.fromEntries(CONFIG_KEYS.filter(k => k in c).map(k => [k, c[k]])))
    }
    const status: ServerStatus = { lastSyncTime: Date.now(), electermVersion: get().appInfo.version, deviceName: (await api.localInfo()).hostname || 'unknown' }
    files['electerm-status.json'] = JSON.stringify(status)
    if (type === 'cloud' || type === 'custom') {
      const kb = Math.ceil(new TextEncoder().encode(JSON.stringify(files)).length / 1024)
      if (kb > MAX_CLOUD_KB) throw new Error(`Sync data too large: ${kb}KB, max ${MAX_CLOUD_KB}KB. Try syncing fewer data types, or delete unused bookmarks.`)
    }
    await api.syncUpload(req, files)
    set({ syncServerStatus: { ...get().syncServerStatus, [type]: status } })
    await updateSyncSetting({ [type + 'LastSyncTime']: status.lastSyncTime })
    return true
  })
}

async function fetchRemote (type: SyncType) {
  const req = syncRequest(type)
  if (!req) throw new Error('sync is not configured')
  const { names } = selectedData()
  const wanted = [...names.map(n => n + '.json'), 'userConfig.json', 'electerm-status.json']
  const remote = await api.syncDownload(req, wanted)
  const st = remote.files['electerm-status.json']
  let status: ServerStatus | undefined
  try { status = st ? JSON.parse(st) : undefined } catch {}
  set({ syncServerStatus: { ...get().syncServerStatus, [type]: status } })
  return remote
}

export function downloadSync (type: SyncType) {
  return guarded(type, 'down', async () => {
    const remote = await fetchRemote(type)
    const pass = s(type, 'SyncPassword')
    const { names, withConfig } = selectedData()
    if (!remote.files['bookmarks.json'] && names.includes('bookmarks')) {
      throw new Error(type === 'webdav'
        ? 'Seems you have a empty WebDAV folder, you can try upload first'
        : 'Seems you have a empty gist, you can try use existing gist ID or upload first')
    }
    // decode everything first: a wrong password must not leave half the data replaced
    const decoded: [Synced, unknown[]][] = []
    for (const n of names) {
      const str = remote.files[n + '.json']
      if (str) decoded.push([n, await decode(str, pass, n)])
    }
    applying = true
    try {
      for (const [n, arr] of decoded) await replaceItems(n, arr as never)
      if (names.includes('bookmarkGroups')) ensureDefaultGroup()
      if (withConfig && remote.files['userConfig.json']) {
        try { await applyConfig(JSON.parse(remote.files['userConfig.json'])) } catch {}
      }
    } finally {
      applying = false
    }
    const up: SyncSetting = { [type + 'LastSyncTime']: Date.now() }
    if (remote.id && type !== 'custom') Object.assign(up, { [type + 'GistId']: remote.id, [type + 'Url']: remote.url })
    await updateSyncSetting(up)
  })
}

export interface CompareRow { name: string, local: number, remote: number, encrypted: boolean }

/** how the server's data differs from ours, by count (electerm's compare view) */
export async function compareSync (type: SyncType): Promise<CompareRow[]> {
  const remote = await fetchRemote(type)
  const pass = s(type, 'SyncPassword')
  const rows: CompareRow[] = []
  for (const n of selectedData().names) {
    const local = get()[n] as { id: string }[]
    const str = remote.files[n + '.json']
    let items: { id: string }[] = []
    let encrypted = false
    if (str) {
      try { items = await decode(str, pass, n) as { id: string }[] } catch { encrypted = !str.startsWith('[') }
    }
    const ids = new Set(items.map(i => i.id))
    const localIds = new Set(local.map(i => i.id))
    if (encrypted || local.some(i => !ids.has(i.id)) || items.some(i => !localIds.has(i.id))) {
      rows.push({ name: n, local: local.length, remote: items.length, encrypted })
    }
  }
  return rows
}

// ---------- backup file ----------

export async function exportAllData () {
  const ok = await new Promise<boolean>(resolve => Modal.confirm({
    title: t('export'), content: t('exportDataWarn'), okButtonProps: { danger: true }, autoFocusButton: 'cancel', onOk: () => resolve(true), onCancel: () => resolve(false)
  }))
  if (!ok) return
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  const path = await save({ defaultPath: `${stamp}-electerm-all-data.json`, filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (!path) return
  const data: Record<string, unknown> = { config: get().config }
  for (const n of selectedData(true).names) data[n] = get()[n]
  await api.fs.writeText('local', path, JSON.stringify(data))
  message.success(t('export') + ': ' + path)
}

export async function importAllData () {
  const path = await open({ multiple: false, filters: [{ name: 'JSON', extensions: ['json'] }] })
  if (typeof path !== 'string') return
  const data = JSON.parse(await api.fs.readText('local', path)) as Record<string, unknown>
  applying = true
  try {
    for (const n of selectedData(true).names) {
      if (Array.isArray(data[n])) await replaceItems(n, data[n] as never)
    }
    ensureDefaultGroup()
    await applyConfig(data.config, true)
  } finally {
    applying = false
  }
  message.success(t('importFromFile'))
}

// ---------- auto sync ----------

function configured () {
  return SYNC_TYPES.filter(type => syncRequest(type))
}

async function autoRun () {
  const { autoSync, autoSyncDirection } = syncSetting()
  if (!autoSync) return
  for (const type of configured()) {
    try {
      if (autoSyncDirection === 'download') await downloadSync(type)
      else await uploadSync(type, true)
    } catch (e) {
      message.error(`sync ${type}: ${(e as Error).message || e}`)
    }
  }
}

/**
 * Interval > 0: every n minutes. 0 ("on change"): upload a few seconds after
 * synced data changes. ponytail: electerm's download-on-local-change is not
 * copied, it would overwrite the edit that triggered it.
 */
export function startAutoSync () {
  let last = Date.now()
  setInterval(() => {
    const { autoSync, autoSyncInterval } = syncSetting()
    const min = Number(autoSyncInterval || 0)
    if (!autoSync || min <= 0 || Date.now() - last < min * 60000) return
    last = Date.now()
    autoRun()
  }, 10000)
  let timer: ReturnType<typeof setTimeout> | undefined
  useStore.subscribe((st, prev) => {
    const { autoSync, autoSyncInterval, autoSyncDirection } = syncSetting()
    if (applying || !autoSync || Number(autoSyncInterval || 0) !== 0 || autoSyncDirection === 'download') return
    const { names, withConfig } = selectedData()
    const changed = names.some(n => st[n] !== prev[n]) ||
      (withConfig && CONFIG_KEYS.some(k => (st.config as Record<string, unknown>)[k] !== (prev.config as Record<string, unknown>)[k]))
    if (!changed) return
    clearTimeout(timer)
    timer = setTimeout(autoRun, 3000)
  })
}
