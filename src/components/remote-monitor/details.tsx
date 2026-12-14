/**
 * One monitor section in detail (electerm remote-monitor/monitor-details.jsx):
 * shown in the bar's popovers and stacked in the terminal info panel.
 * Tables filter by their categorical columns and page 10 rows at a time.
 */
import { Button, Popconfirm, Popover, Table, type TableColumnsType } from 'antd'
import { CheckOutlined, CloseCircleOutlined, FilterOutlined, ReloadOutlined } from '@ant-design/icons'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { t } from '../../common/i18n'
import {
  commandName, formatBytes, formatDuration, formatRate, primaryInterface, sortDisks,
  type Activity, type Disk, type Iface, type Level, type Session
} from './model'
import type { GroupState, Snapshot } from './monitor'
import type { Watcher, WatcherState } from './watchers'

export function Sparkline ({ history, level = 'normal', large = false }: { history: Snapshot['cpuHistory'], level?: Level, large?: boolean }) {
  if (!history.length) return <span>—</span>
  const [w, h] = large ? [360, 88] : [72, 20]
  const start = history[0].timestamp
  const span = Math.max(1, history[history.length - 1].timestamp - start)
  // a gap (missed samples) breaks the line
  const segments: string[][] = [[]]
  history.forEach((s, i) => {
    if (i && s.timestamp - history[i - 1].timestamp > 12000) segments.push([])
    segments[segments.length - 1].push(`${((s.timestamp - start) * w / span).toFixed(1)},${(h - Math.max(0, Math.min(100, s.value)) * h / 100).toFixed(1)}`)
  })
  return (
    <svg className={`remote-monitor-sparkline remote-monitor-level-${level}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      {segments.map((p, i) => <polyline key={i} fill='none' points={p.join(' ')} stroke='currentColor' strokeWidth={large ? 2 : 1.5} strokeLinecap='round' strokeLinejoin='round' />)}
    </svg>
  )
}

function Rows ({ rows }: { rows: [string, unknown][] }) {
  return (
    <dl className='remote-monitor-detail-rows'>
      {rows.filter(r => r[1] !== null && r[1] !== undefined && r[1] !== '').map(([k, v]) => (
        <div className='remote-monitor-detail-row' key={k}><dt>{k}</dt><dd title={String(v)}>{String(v)}</dd></div>
      ))}
    </dl>
  )
}

function State ({ group }: { group: GroupState }) {
  if (group.data !== null) {
    return group.status === 'stale'
      ? <div className='remote-monitor-detail-state remote-monitor-level-warning'>{t('stale')}: {new Date(group.updatedAt!).toLocaleTimeString()}</div>
      : null
  }
  const text = group.status === 'loading' || group.status === 'idle' ? t('loading') : group.status === 'unsupported' ? t('unavailable') : group.error || t('unavailable')
  return <div className='remote-monitor-detail-state'>{text}</div>
}

/** a column filtered by its distinct values (only when there is more than one) */
function filterable<T> (rows: T[], value: (r: T) => string | null) {
  const values = [...new Set(rows.map(value).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return values.length < 2 ? {} : { filters: values.map(v => ({ text: v, value: v })), filterSearch: true, onFilter: (v: unknown, r: T) => value(r) === v }
}

/** click a cell to copy it */
function copyCell<T> (text: (r: T) => unknown) {
  return { onCell: (r: T) => ({ className: 'remote-monitor-copy-cell', onClick: () => { if (!window.getSelection()?.toString()) writeText(String(text(r))).catch(() => {}) } }) }
}

function DataTable<T extends object> ({ rows, columns, rowKey }: { rows: T[], columns: TableColumnsType<T>, rowKey: (r: T) => string | number }) {
  return (
    <Table<T>
      className='remote-monitor-table'
      size='small'
      columns={columns}
      dataSource={rows}
      rowKey={rowKey}
      locale={{ emptyText: '—' }}
      pagination={{ pageSize: 10, hideOnSinglePage: true, size: 'small', showSizeChanger: false }}
      scroll={{ x: 'max-content' }}
    />
  )
}

function Activities ({ group, sortBy, onKill }: { group: GroupState, sortBy: 'cpu' | 'memory', onKill?: (pid: number) => void }) {
  const rows = [...(group.data as Activity[] | null) || []].sort(sortBy === 'memory'
    ? (a, b) => b.memBytes - a.memBytes || b.cpu - a.cpu
    : (a, b) => b.cpu - a.cpu || b.memBytes - a.memBytes)
  const columns: TableColumnsType<Activity> = [
    ...(onKill
      ? [{
          key: 'kill',
          width: 32,
          render: (_: unknown, r: Activity) => (
            <Popconfirm title={`${t('close')} pid: ${r.pid}?`} onConfirm={() => onKill(r.pid)}>
              <Button size='small' type='text' icon={<CloseCircleOutlined />} />
            </Popconfirm>
          )
        }]
      : []),
    { key: 'pid', title: 'PID', dataIndex: 'pid', width: 64, ...copyCell((r: Activity) => r.pid) },
    { key: 'user', title: t('users'), dataIndex: 'user', width: 80, ellipsis: true, ...filterable(rows, r => r.user) },
    { key: 'cpu', title: 'CPU', width: 56, render: (_, r) => `${r.cpu}%` },
    { key: 'mem', title: t('memory'), width: 80, render: (_, r) => formatBytes(r.memBytes) },
    { key: 'cmd', title: t('process'), dataIndex: 'cmd', ellipsis: true, ...filterable(rows, r => commandName(r.cmd)), ...copyCell((r: Activity) => r.cmd) }
  ]
  return (
    <div className='remote-monitor-activity'>
      <div className='remote-monitor-detail-heading'>{t('activity')}</div>
      <State group={group} />
      {rows.length > 0 && <DataTable rows={rows} columns={columns} rowKey={r => r.pid} />}
    </div>
  )
}

function Network ({ group, ids, hideIP }: { group: GroupState, ids: ('upload' | 'download')[], hideIP: boolean }) {
  const rows: Iface[] = group.data?.interfaces || []
  const primary = primaryInterface(group.data)
  const columns: TableColumnsType<Iface> = [
    { key: 'name', title: t('interface'), width: 90, ellipsis: true, render: (_, r) => r.name === primary?.name ? `${r.name} *` : r.name, ...filterable(rows, r => r.name) },
    ...(hideIP ? [] : [{ key: 'ip', title: t('address'), width: 110, render: (_: unknown, r: Iface) => r.ipv4 || '—', ...filterable(rows, r => r.ipv4) }]),
    ...ids.flatMap(d => [
      { key: d, title: t(d), width: 80, render: (_: unknown, r: Iface) => formatRate(d === 'upload' ? r.txRate : r.rxRate) },
      { key: d + 'Total', title: t(d === 'upload' ? 'sent' : 'received'), width: 80, render: (_: unknown, r: Iface) => formatBytes(d === 'upload' ? r.txBytes : r.rxBytes) }
    ])
  ]
  return (
    <>
      <State group={group} />
      {group.data && (
        <>
          <Rows rows={[[t('primaryInterface'), primary?.name]]} />
          <DataTable rows={rows} columns={columns} rowKey={r => r.name} />
        </>
      )}
    </>
  )
}

function Users ({ group, hideIP }: { group: GroupState, hideIP: boolean }) {
  const rows: Session[] = group.data?.sessions || []
  const columns: TableColumnsType<Session> = [
    { key: 'user', title: t('users'), dataIndex: 'user', width: 90, ellipsis: true, ...filterable(rows, r => r.user) },
    { key: 'tty', title: 'TTY', width: 70, render: (_, r) => r.terminal || '—', ...filterable(rows, r => r.terminal) },
    { key: 'time', title: t('sessions'), width: 130, render: (_, r) => r.loginTime || '—' },
    ...(hideIP ? [] : [{ key: 'src', title: t('address'), width: 110, render: (_: unknown, r: Session) => r.source || '—', ...filterable(rows, r => r.source) }])
  ]
  return (
    <>
      <State group={group} />
      {group.data && (rows.length
        ? <DataTable rows={rows} columns={columns} rowKey={r => `${r.user}-${r.terminal}-${r.loginTime}`} />
        : <div className='remote-monitor-detail-state'>{t('noUsers')}</div>)}
    </>
  )
}

function Disks ({ group, levels }: { group: GroupState, levels: Record<string, Level> }) {
  const rows = sortDisks(group.data)
  const columns: TableColumnsType<Disk> = [
    { key: 'mount', title: t('mount'), dataIndex: 'mount', width: 90, ellipsis: true, ...filterable(rows, r => r.mount) },
    { key: 'pct', title: '%', width: 56, render: (_, r) => <span className={`remote-monitor-level-${levels[r.mount] || 'unknown'}`}>{r.percent}%</span> },
    { key: 'used', title: t('used'), width: 80, render: (_, r) => formatBytes(r.usedBytes) },
    { key: 'avail', title: t('available'), width: 80, render: (_, r) => formatBytes(r.availableBytes) },
    { key: 'total', title: t('total'), width: 80, render: (_, r) => formatBytes(r.totalBytes) },
    { key: 'fs', title: t('filesystem'), dataIndex: 'filesystem', width: 120, ellipsis: true, ...filterable(rows, r => r.filesystem) }
  ]
  return (
    <>
      <State group={group} />
      {rows.length > 0 && <DataTable rows={rows} columns={columns} rowKey={r => `${r.filesystem}-${r.mount}`} />}
    </>
  )
}

function WatcherDetail ({ watcher, state, onRefresh }: { watcher: Watcher, state?: WatcherState, onRefresh?: () => void }) {
  const output = state?.output || ''
  return (
    <>
      <Rows rows={[[t('interval'), `${watcher.interval}s`], [t('command'), watcher.command], [t('updated'), state?.updatedAt ? new Date(state.updatedAt).toLocaleTimeString() : null]]} />
      {onRefresh && <Button size='small' type='link' icon={<ReloadOutlined />} onClick={onRefresh}>{t('refresh')}</Button>}
      {state?.error && <div className='remote-monitor-detail-state remote-monitor-level-warning'>{state.error}</div>}
      {!output && !state?.error && <div className='remote-monitor-detail-state'>{t('loading')}</div>}
      {output && <pre className='remote-monitor-custom-output'>{output}</pre>}
    </>
  )
}

export interface DetailsProps {
  id: string
  snapshot: Snapshot
  host?: string
  hideIP?: boolean
  /** with the top processes under cpu / memory */
  activity?: boolean
  onKill?: (pid: number) => void
  watcher?: { watcher: Watcher, state?: WatcherState, refresh?: () => void }
}

export default function Details ({ id, snapshot, host, hideIP = false, activity = true, onKill, watcher }: DetailsProps) {
  const g = snapshot.groups
  const levels = snapshot.levels
  let body: React.ReactNode = null
  // the hostname item lists the whole system (os, kernel, arch, shell)
  let title = id === 'hostname' ? t('system') : t(id)
  if (watcher) {
    title = watcher.watcher.name
    body = <WatcherDetail watcher={watcher.watcher} state={watcher.state} onRefresh={watcher.refresh} />
  } else if (id === 'hostname') {
    const s = g.sysinfo.data
    body = (
      <>
        <State group={g.sysinfo} />
        <Rows rows={[[t('hostname'), s?.hostname], [t('address'), hideIP ? null : host], ['OS', s?.os], ['Kernel', s?.kernel], ['Arch', s?.arch], ['Shell', [s?.shell, s?.shellVersion].filter(Boolean).join(' ')]]} />
      </>
    )
  } else if (id === 'cpu' || id === 'cpuHistory') {
    const values = snapshot.cpuHistory.map(s => s.value)
    const pct = (v: number) => `${v.toFixed(1)}%`
    body = (
      <>
        <State group={g.cpu} />
        {Number.isFinite(g.cpu.data) && (
          <>
            <Rows rows={[
              [t('current'), pct(g.cpu.data)],
              [t('average'), values.length ? pct(values.reduce((a, b) => a + b, 0) / values.length) : null],
              [t('minimum'), values.length ? pct(Math.min(...values)) : null],
              [t('maximum'), values.length ? pct(Math.max(...values)) : null]
            ]}
            />
            <div className='remote-monitor-detail-chart'><Sparkline history={snapshot.cpuHistory} level={levels.cpu} large /></div>
          </>
        )}
        {id === 'cpu' && activity && <Activities group={g.activities} sortBy='cpu' onKill={onKill} />}
      </>
    )
  } else if (id === 'memory' || id === 'swap') {
    const m = g.memory.data
    const swapOnly = id === 'swap'
    body = (
      <>
        <State group={g.memory} />
        {m && (
          <Rows rows={[
            [t('used'), swapOnly ? null : `${formatBytes(m.usedBytes)} (${m.percent.toFixed(1)}%)`],
            [t('available'), swapOnly ? null : formatBytes(m.availableBytes)],
            [t('total'), swapOnly ? null : formatBytes(m.totalBytes)],
            [t('swap'), m.swapTotalBytes === null ? null : `${formatBytes(m.swapUsedBytes)} / ${formatBytes(m.swapTotalBytes)}`]
          ]}
          />
        )}
        {!swapOnly && activity && <Activities group={g.activities} sortBy='memory' onKill={onKill} />}
      </>
    )
  } else if (id === 'upload' || id === 'download' || id === 'network') {
    body = <Network group={g.network} ids={id === 'network' ? ['upload', 'download'] : [id]} hideIP={hideIP} />
  } else if (id === 'uptime') {
    const u = g.uptime.data
    body = (
      <>
        <State group={g.uptime} />
        {u && <Rows rows={[[t('uptime'), formatDuration(u.seconds)], [t('bootTime'), new Date(u.bootTime).toLocaleString()]]} />}
      </>
    )
  } else if (id === 'users') {
    body = <Users group={g.users} hideIP={hideIP} />
  } else if (id === 'disks') {
    body = <Disks group={g.disks} levels={levels.disks} />
  } else if (id === 'activities') {
    title = t('activity')
    body = <Activities group={g.activities} sortBy='cpu' onKill={onKill} />
  }
  return (
    <div className='remote-monitor-detail'>
      {id !== 'activities' && <div className='remote-monitor-detail-title'>{title}</div>}
      {body}
    </div>
  )
}

/** filter icon with a checklist of items (shared by the bar and the info panel) */
export function ItemFilter ({ ids, labels = {}, selected, onToggle, onOpenChange, placement = 'bottomRight' }: {
  ids: string[]
  labels?: Record<string, string>
  selected: string[]
  onToggle: (id: string) => void
  onOpenChange?: (open: boolean) => void
  placement?: 'bottomRight' | 'topRight'
}) {
  const on = new Set(selected)
  const content = (
    <div className='item-filter-list' role='menu'>
      {ids.map(id => (
        <div
          key={id} role='menuitemcheckbox' aria-checked={on.has(id)} tabIndex={0} data-filter-item={id}
          className={'item-filter-item' + (on.has(id) ? ' item-filter-item-on' : '')}
          onClick={() => onToggle(id)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(id) } }}
        >
          <span className='item-filter-check'>{on.has(id) && <CheckOutlined />}</span>
          {labels[id] || t(id)}
        </div>
      ))}
    </div>
  )
  return (
    <Popover content={content} title={t('filter')} trigger='click' placement={placement} onOpenChange={onOpenChange}>
      <button type='button' className='item-filter' title={t('filter')}>
        <FilterOutlined /> <span className='item-filter-count'>({ids.filter(id => on.has(id)).length}/{ids.length})</span>
      </button>
    </Popover>
  )
}
