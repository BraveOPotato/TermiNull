/**
 * Remote monitor bar (electerm remote-monitor-bar.jsx): a 28px row above the
 * footer with live summaries of the active ssh session; hover an item for its
 * details, click to keep them open.
 */
import { useEffect, useState } from 'react'
import { Button, Popover } from 'antd'
import { CloseOutlined, WarningOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { updateConfig } from '../../store/data'
import type { Tab } from '../../types'
import Details, { ItemFilter, Sparkline } from './details'
import { BAR_ITEM_IDS, ITEM_GROUP, barItems, formatBytes, formatDuration, formatRate, primaryInterface, sortDisks, type Level } from './model'
import { refreshWatcher, useMonitor, useWatchers, type Snapshot } from './monitor'
import { barSummary, normalizeWatchers } from './watchers'
import { activeTab, killProcess, setWatcherEnabled, watcherLabels } from './terminal-info'

const rank: Record<Level, number> = { unknown: -1, normal: 0, warning: 1, critical: 2 }

/** the bar shows for an ssh tab, unless the host opts out or the info panel is open */
export function useBarTab () {
  return useStore(s => {
    const tab = activeTab(s)
    const show = s.config.remoteMonitorBarEnabled && tab?.type === 'ssh' && !!tab.host && !tab.disableRemoteMonitoring &&
      !(s.rightPanelVisible && s.rightPanelTab === 'info')
    return show ? tab : undefined
  })
}

function summary (id: string, s: Snapshot): React.ReactNode {
  const g = s.groups
  switch (id) {
    case 'hostname': return g.sysinfo.data?.hostname || '—'
    case 'cpu': return `CPU ${Number.isFinite(g.cpu.data) ? Math.round(g.cpu.data) + '%' : '—'}`
    case 'cpuHistory': return <Sparkline history={s.cpuHistory} level={s.levels.cpu} />
    case 'memory': {
      const m = g.memory.data
      return m ? `Mem ${formatBytes(m.usedBytes)} / ${formatBytes(m.totalBytes)}` : 'Mem —'
    }
    case 'upload':
    case 'download': {
      const p = primaryInterface(g.network.data)
      return `${id === 'upload' ? '↑' : '↓'} ${formatRate(id === 'upload' ? p?.txRate : p?.rxRate)}`
    }
    case 'uptime': return `Up ${g.uptime.data ? formatDuration(g.uptime.data.seconds, true) : '—'}`
    case 'users': {
      const u: string[] | undefined = g.users.data?.users
      return !u ? 'Users —' : !u.length ? 'Users 0' : u.length > 1 ? `${u[0]} +${u.length - 1}` : u[0]
    }
    case 'disks': {
      const disks = sortDisks(g.disks.data)
      if (!disks.length) return 'Disk —'
      const ready = g.disks.status === 'ready'
      return (
        <span className='remote-monitor-disk-summary'>
          {disks.slice(0, 3).map(d => (
            <span key={d.mount} className={`remote-monitor-level-${ready ? s.levels.disks[d.mount] || 'unknown' : 'unknown'}`}>{d.mount}:{d.percent}%</span>
          ))}
          {disks.length > 3 && <span>+{disks.length - 3}</span>}
        </span>
      )
    }
  }
  return '—'
}

function level (id: string, s: Snapshot): Level {
  const g = s.groups[ITEM_GROUP[id]]
  if (g.status !== 'ready') return 'unknown'
  if (id === 'cpu' || id === 'cpuHistory') return s.levels.cpu
  if (id === 'memory') return s.levels.memory
  // a disk colours its own text; the item only warns
  if (id === 'disks') return Object.values(s.levels.disks).reduce<Level>((a, b) => rank[b] > rank[a] ? b : a, 'unknown')
  return g.data === null || g.data === undefined ? 'unknown' : 'normal'
}

function Bar ({ tab }: { tab: Tab }) {
  const stored = useStore(s => s.config.remoteMonitorBarItems)
  const hideIP = useStore(s => s.config.hideIP)
  const items = barItems(stored)
  const enabled = items.filter(x => x.enabled).map(x => x.id as string)
  const allWatchers = normalizeWatchers(tab.watchers)
  const watchers = allWatchers.filter(w => w.enabled)
  const [openId, setOpenId] = useState<string | null>(null)
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const connected = tab.status === 'success'
  const groups = enabled.map(id => ITEM_GROUP[id])
  if (openId === 'cpu' || openId === 'memory') groups.push('activities')
  const snapshot = useMonitor(tab.id, groups, connected)
  const states = useWatchers(tab.id, watchers, connected)

  useEffect(() => { setOpenId(null); setPinnedId(null) }, [tab.id])

  function toggle (id: string) {
    if (allWatchers.some(w => w.id === id)) return setWatcherEnabled(tab, id)
    updateConfig({ remoteMonitorBarItems: items.filter(x => x.id === id ? !x.enabled : x.enabled).map(x => x.id) })
  }
  const close = () => { setOpenId(null); setPinnedId(null) }

  function item (id: string) {
    const w = watchers.find(x => x.id === id)
    const lv = w ? (states[id]?.status === 'ready' ? 'normal' : 'unknown') : level(id, snapshot)
    const label = w ? w.name : t(id)
    return (
      <Popover
        key={id} placement='top' mouseEnterDelay={0.2} mouseLeaveDelay={0.15} trigger={['hover', 'focus']}
        open={openId === id}
        onOpenChange={o => {
          if (o) { setOpenId(id); if (pinnedId && pinnedId !== id) setPinnedId(null) } else if (pinnedId !== id) setOpenId(c => c === id ? null : c)
        }}
        content={(
          <div className='remote-monitor-popover'>
            <Details
              id={id} snapshot={snapshot} host={tab.host} hideIP={hideIP} onKill={pid => killProcess(tab.id, pid)}
              watcher={w && { watcher: w, state: states[id], refresh: () => refreshWatcher(tab.id, id) }}
            />
          </div>
        )}
      >
        <button
          type='button' data-monitor-item={id} title={w ? `${w.name}: ${w.command}` : label}
          className={`remote-monitor-item remote-monitor-item-${w ? 'watcher' : id} remote-monitor-level-${id === 'disks' && lv !== 'unknown' ? 'normal' : lv}`}
          onClick={() => { if (pinnedId === id) close(); else { setPinnedId(id); setOpenId(id) } }}
        >
          {(lv === 'warning' || lv === 'critical') && <WarningOutlined className={`remote-monitor-status-marker remote-monitor-level-${lv}`} />}
          {w ? barSummary(w, states[id]) : summary(id, snapshot)}
        </button>
      </Popover>
    )
  }

  const ids = [...enabled, ...watchers.map(w => w.id)]
  return (
    <div className={'remote-monitor-bar' + (filterOpen ? ' remote-monitor-bar-filter-open' : '')} role='region' aria-label={t('remoteMonitorBar')} onKeyDown={e => { if (e.key === 'Escape') close() }}>
      <div className='remote-monitor-scroll'>
        {!connected
          ? <div className='remote-monitor-message'>{tab.status === 'error' ? t('disconnected') : t('loading')}</div>
          : ids.length ? ids.map(item) : <div className='remote-monitor-message'>{t('noItems')}</div>}
      </div>
      <div className='remote-monitor-controls'>
        <ItemFilter
          ids={[...BAR_ITEM_IDS, ...allWatchers.map(w => w.id)]} labels={watcherLabels(allWatchers)} placement='topRight'
          selected={ids} onToggle={toggle} onOpenChange={setFilterOpen}
        />
        <Button size='small' type='text' icon={<CloseOutlined />} title={t('close')} onClick={() => updateConfig({ remoteMonitorBarEnabled: false })} />
      </div>
    </div>
  )
}

export default function MonitorBar () {
  const tab = useBarTab()
  return tab ? <Bar key={tab.id} tab={tab} /> : null
}
