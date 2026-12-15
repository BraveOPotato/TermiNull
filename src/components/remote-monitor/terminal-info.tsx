/**
 * Terminal info (electerm terminal-info/): the active tab's id and session log
 * switches, then the remote monitor sections (ssh) or this machine (local).
 */
import { useEffect, useReducer, useState } from 'react'
import { Switch, message } from 'antd'
import { CopyOutlined, FolderOpenOutlined } from '@ant-design/icons'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { get, useStore } from '../../store'
import { editItem, updateConfig } from '../../store/data'
import { updateTab } from '../../store/tabs'
import type { Tab } from '../../types'
import { sessions } from '../../terminal/session'
import Details, { ItemFilter } from './details'
import { INFO_PANEL_ITEM_IDS, ITEM_GROUP, infoPanelItems } from './model'
import { emptySnapshot, refreshWatcher, useMonitor, useWatchers } from './monitor'
import { normalizeWatchers, toggleWatcher, type Watcher } from './watchers'

export const activeTab = (s: ReturnType<typeof get>) => s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch])

/** a watcher lives on the bookmark (next connection) and the tab (now) */
export function setWatcherEnabled (tab: Tab, id: string) {
  const watchers = toggleWatcher(normalizeWatchers(tab.watchers), id)
  updateTab(tab.id, { watchers })
  if (tab.srcId && get().bookmarks.some(b => b.id === tab.srcId)) editItem('bookmarks', tab.srcId, { watchers })
}

export function killProcess (tabId: string, pid: number) {
  api.sshExec(tabId, `kill ${pid}`).then(r => {
    if (r.exitCode) message.error(r.stderr.trim() || `kill ${pid}: exit ${r.exitCode}`)
  }, e => message.error(String(e)))
}

export const watcherLabels = (ws: Watcher[]) => Object.fromEntries(ws.map(w => [w.id, w.name]))

function Base ({ tab, watchers, showFilter }: { tab: Tab, watchers: Watcher[], showFilter: boolean }) {
  const terminalInfos = useStore(s => s.config.terminalInfos)
  const [, rerender] = useReducer(x => x + 1, 0)
  const session = sessions.get(tab.id)
  // the terminal registers after mount: look again shortly
  useEffect(() => {
    if (session) return
    const timer = setTimeout(rerender, 200)
    return () => clearTimeout(timer)
  })
  const path = session?.logPath || ''

  function toggleItem (id: string) {
    if (watchers.some(w => w.id === id)) return setWatcherEnabled(tab, id)
    const on = new Set(terminalInfos)
    if (!on.delete(id)) on.add(id)
    updateConfig({ terminalInfos: INFO_PANEL_ITEM_IDS.filter(x => on.has(x)) })
  }

  return (
    <div className='terminal-info-section terminal-info-base'>
      <div className='terminal-info-id-label'>{t('sessionId')}</div>
      <div className='pd1b terminal-info-id'>
        <span className='terminal-info-id-value'>{tab.id}</span>
        <button type='button' className='icon-btn' title={t('copy')} aria-label={`${t('copy')} ${t('sessionId')}`} onClick={() => writeText(tab.id).then(() => message.success(t('copied')))}><CopyOutlined /></button>
      </div>
      {session && (
        <div className='pd1b'>
          <label className='mg2r'>
            <Switch checked={!!path} onChange={on => { if (on) session.startLog(); else session.stopLog(); rerender() }} /> {t('saveTerminalLogToFile')}
          </label>
          {path && (
            <label>
              <Switch checked={session.logTimestamp} onChange={v => { session.logTimestamp = v; rerender() }} /> {t('addTimeStampToTermLog')}
            </label>
          )}
        </div>
      )}
      {path && (
        <div className='pd1b font12 color-dark'>
          {t('terminalLogPath')}: {path} <FolderOpenOutlined className='pointer' onClick={() => revealItemInDir(path).catch(() => {})} />
        </div>
      )}
      {showFilter && (
        <ItemFilter
          ids={[...INFO_PANEL_ITEM_IDS, ...watchers.map(w => w.id)]}
          labels={watcherLabels(watchers)}
          selected={[...terminalInfos, ...watchers.filter(w => w.enabled).map(w => w.id)]}
          onToggle={toggleItem}
        />
      )}
    </div>
  )
}

function RemoteInfo ({ tab, watchers }: { tab: Tab, watchers: Watcher[] }) {
  const terminalInfos = useStore(s => s.config.terminalInfos)
  const hideIP = useStore(s => s.config.hideIP)
  const items = infoPanelItems(terminalInfos)
  const connected = tab.status === 'success'
  const snapshot = useMonitor(tab.id, items.map(id => ITEM_GROUP[id]), connected)
  const on = watchers.filter(w => w.enabled)
  const states = useWatchers(tab.id, on, connected)
  return (
    <>
      {items.map(id => (
        <Details key={id} id={id} snapshot={snapshot} host={tab.host} hideIP={hideIP} activity={false} onKill={pid => killProcess(tab.id, pid)} />
      ))}
      {on.map(w => (
        <Details key={w.id} id={w.id} snapshot={snapshot} watcher={{ watcher: w, state: states[w.id], refresh: () => refreshWatcher(tab.id, w.id) }} />
      ))}
    </>
  )
}

function LocalInfo ({ tab }: { tab: Tab }) {
  const [info, setInfo] = useState<api.LocalInfo | null>(null)
  useEffect(() => {
    const { appInfo: { platform }, config } = get()
    const shell = tab.exec || (platform === 'windows'
      ? tab.execWindows || config.execWindows
      : platform === 'macos' ? tab.execMac || config.execMac : tab.execLinux || config.execLinux)
    let alive = true
    api.localInfo(shell || '').then(i => {
      // "GNU bash, version 5.3.20(1)-release (x86_64-pc-linux-gnu)" -> "5.3.20"
      if (alive) setInfo({ ...i, shellVersion: i.shellVersion.match(/\d+(\.\d+)+/)?.[0] || i.shellVersion })
    }, () => {})
    return () => { alive = false }
  }, [tab.id, tab.exec, tab.execLinux, tab.execMac, tab.execWindows])
  if (!info) return null
  const snapshot = emptySnapshot()
  snapshot.groups.sysinfo = { status: 'ready', data: info, updatedAt: Date.now(), error: null }
  return <Details id='hostname' snapshot={snapshot} />
}

export default function TerminalInfo () {
  const tab = useStore(activeTab)
  if (!tab) return null
  const remote = tab.type === 'ssh'
  const monitored = remote && !tab.disableRemoteMonitoring
  const watchers = normalizeWatchers(tab.watchers)
  return (
    <>
      {monitored && <RemoteInfo key={tab.id + 'r'} tab={tab} watchers={watchers} />}
      {tab.type === 'local' && <LocalInfo key={tab.id + 'l'} tab={tab} />}
      <Base key={tab.id} tab={tab} watchers={watchers} showFilter={monitored} />
    </>
  )
}
