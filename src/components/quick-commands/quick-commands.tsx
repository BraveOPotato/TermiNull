/**
 * Footer quick command panel (electerm quick-commands-box.jsx and
 * quick-command-item.jsx): search (names and steps), label filter, sort by
 * use, group by label, drag to reorder, record, pin. Click runs in the
 * active terminal; right click can run in several.
 */
import { useState } from 'react'
import { Button, Dropdown, Input, Popover, Select, Space, Tooltip } from 'antd'
import {
  CaretRightOutlined, CloseCircleOutlined, CodeOutlined, EditOutlined, PushpinOutlined, SearchOutlined,
  TagOutlined, TagsOutlined, VerticalAlignBottomOutlined, VerticalLeftOutlined
} from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { replaceItems } from '../../store/data'
import { currentQuickCommands, runQuickCommandItem, startQuickCommandRecording } from '../../store/quick-commands'
import { openBookmarkForm, openSetting } from '../setting/open'
import type { QuickCommand } from '../../types'
import { dock, toggleRightPanel } from '../../store/right-panel'

/** a localStorage-backed preference */
function usePref<T> (key: string, init: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key)
      return s === null ? init : JSON.parse(s)
    } catch {
      return init
    }
  })
  return [v, (x: T) => {
    setV(x)
    try { localStorage.setItem(key, JSON.stringify(x)) } catch { /* private mode */ }
  }]
}

function stepLabel (c: QuickCommand['commands'][number]) {
  return c.type === 'key' ? t('key') : c.type === 'wait' ? t('waitForText') : c.type === 'prompt' ? t('askForInput') : t('command')
}

function Tip ({ qm }: { qm: QuickCommand }) {
  return (
    <div className='qm-tooltip'>
      <div className='qm-tooltip-title'><b>{qm.name}</b></div>
      {(qm.commands || []).map((c, i) => (
        <div key={c.id || i} className='qm-tooltip-step'>
          {c.name && <div>{t('name')}: {c.name}</div>}
          <span className='color-dark'>{stepLabel(c)}: </span>
          <code>{c.type === 'key' ? `${c.key}${(c.repeat || 1) > 1 ? ' ×' + c.repeat : ''}` : (c.text ?? c.command)}</code>
          {!!c.delay && <span className='color-dark'> · {t('delay')}: {c.delay}ms</span>}
        </div>
      ))}
      {qm.shortcut && <div className='qm-tooltip-step'><span className='color-dark'>{t('settingShortcuts')}: </span><code>{qm.shortcut}</code></div>}
    </div>
  )
}

function edit (id: string) {
  const m = /^tab-qm-(.+)#\d+$/.exec(id)
  const store = useStore.getState()
  if (m) openBookmarkForm(store.tabs.find(x => x.id === m[1])?.srcId || '')
  else openSetting('quickCommands', id)
}

function Item ({ qm, onRun, drag }: { qm: QuickCommand, onRun: (id: string) => void, drag?: { start: () => void, drop: () => void } }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = [
    { key: 'run', icon: <CaretRightOutlined />, label: t('execute') },
    { key: 'runInTabs', icon: <CodeOutlined />, label: t('runInTerminals') },
    { key: 'edit', icon: <EditOutlined />, label: t('edit') }
  ]
  return (
    <Dropdown
      trigger={['contextMenu']} onOpenChange={setMenuOpen}
      menu={{
        items: menu,
        onClick: ({ key }) => key === 'run' ? onRun(qm.id) : key === 'runInTabs' ? set({ qmRunInTabsId: qm.id }) : edit(qm.id)
      }}
    >
      <Tooltip title={<Tip qm={qm} />} open={menuOpen ? false : undefined} mouseEnterDelay={0.5}>
        <Button
          size='small' className='qm-item mg1r mg1b' onClick={() => onRun(qm.id)} draggable={!!drag}
          onDragStart={drag?.start} onDragOver={e => drag && e.preventDefault()} onDrop={drag?.drop}
        >
          {qm.name}
        </Button>
      </Tooltip>
    </Dropdown>
  )
}

/** labels by name, no-label last; a command with several labels shows in each */
function groupByLabel (list: QuickCommand[], only?: string) {
  const groups = new Map<string, QuickCommand[]>()
  const rest: QuickCommand[] = []
  for (const qm of list) {
    const own = [...new Set((qm.labels || []).filter(Boolean))]
    if (!own.length) rest.push(qm)
    for (const l of own) groups.set(l, [...(groups.get(l) || []), qm])
  }
  const out = [...groups.keys()].filter(l => !only || l === only)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map(label => ({ label, items: groups.get(label)! }))
  if (rest.length && !only) out.push({ label: '', items: rest })
  return out
}

/** `inline` = docked in the right panel: it owns pin and close there */
export function Panel ({ pinned, setPinned, close, inline = false }: { pinned: boolean, setPinned: (v: boolean) => void, close: () => void, inline?: boolean }) {
  const tab = useStore(s => s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch]))
  const saved = useStore(s => s.quickCommands)
  const recording = useStore(s => !!s.qmRecording)
  const all = currentQuickCommands(saved, tab)
  const [q, setQ] = useState('')
  const [label, setLabel] = usePref<string | undefined>('qm-label', undefined)
  const [byFreq, setByFreq] = usePref('qm-sort-by-frequency', false)
  const [grouped, setGrouped] = usePref('qm-group-by-label', false)
  const [collapsed, setCollapsed] = usePref<string[]>('qm-collapsed-labels', [])
  const [dragId, setDragId] = useState('')
  const labels = [...new Set(all.flatMap(x => x.labels || []))]
  const k = q.toLowerCase()
  let shown = all.filter(x =>
    (!k || x.name.toLowerCase().includes(k) || (x.commands || []).some(c =>
      (c.command || c.key || c.text || '').toLowerCase().includes(k) || (c.name || '').toLowerCase().includes(k))) &&
    (!label || x.labels?.includes(label)))
  if (byFreq) shown = [...shown].sort((a, b) => (b.clickCount || 0) - (a.clickCount || 0))

  const run = (id: string) => {
    if (!pinned) close()
    runQuickCommandItem(id)
  }
  // reorder the saved list; only when it is shown as is
  const canDrag = !byFreq && !grouped
  const drag = (qm: QuickCommand) => canDrag && saved.some(x => x.id === qm.id)
    ? {
        start: () => setDragId(qm.id),
        drop: () => {
          const from = saved.findIndex(x => x.id === dragId)
          const to = saved.findIndex(x => x.id === qm.id)
          if (from < 0 || from === to) return
          const list = [...saved]
          list.splice(to, 0, ...list.splice(from, 1))
          replaceItems('quickCommands', list)
        }
      }
    : undefined
  const item = (qm: QuickCommand) => <Item key={qm.id} qm={qm} onRun={run} drag={drag(qm)} />
  const hasLabels = shown.some(x => (x.labels || []).some(Boolean))

  return (
    <div className={'qm-panel' + (inline ? ' qm-panel-inline' : '')}>
      <div className='qm-panel-head'>
        <Input size='small' prefix={<SearchOutlined />} allowClear aria-label={t('search')} placeholder={t('search')} value={q} onChange={e => setQ(e.target.value)} className='qm-search-input' />
        <Select size='small' allowClear placeholder={t('labels')} value={label} onChange={setLabel} options={labels.map(l => ({ value: l }))} className='qm-label-select' />
        <Button size='small' type={byFreq ? 'primary' : 'default'} onClick={() => setByFreq(!byFreq)}>{t('sortByFrequency')}</Button>
        <Button size='small' type={grouped ? 'primary' : 'default'} icon={<TagsOutlined />} title={t('group')} onClick={() => setGrouped(!grouped)} className='qm-group-btn' />
        <Space.Compact size='small'>
          {inline
            ? <Button icon={<VerticalAlignBottomOutlined />} title={t('moveToFooter')} onClick={() => dock('quickCommands', false)} />
            : <Button icon={<VerticalLeftOutlined />} title={t('moveToRightPanel')} onClick={() => { setPinned(false); close(); dock('quickCommands', true) }} />}
          {!inline && <Button icon={<PushpinOutlined />} title={t(pinned ? 'unpin' : 'pin')} type={pinned ? 'primary' : 'text'} onClick={() => setPinned(!pinned)} />}
          <Button
            icon={<span className='qm-rec-dot' />} disabled={recording} title={t('record')} className='qm-record-btn'
            onClick={() => { close(); startQuickCommandRecording() }}
          />
          <Button icon={<EditOutlined />} title={t('edit')} onClick={() => openSetting('quickCommands')} />
          {!inline && <Button icon={<CloseCircleOutlined />} title={t('close')} onClick={() => { setPinned(false); close() }} />}
        </Space.Compact>
      </div>
      <div className='qm-list'>
        {!shown.length && <Button type='primary' onClick={() => openSetting('quickCommands')}>{t('addQuickCommands')}</Button>}
        {grouped && hasLabels
          ? groupByLabel(shown, label).map(g => {
            const isCollapsed = !q && collapsed.includes(g.label)
            return (
              <div key={'g-' + g.label} className={classnames('qm-label-group', { collapsed: isCollapsed })}>
                <div className='qm-label-head pointer' onClick={() => setCollapsed(isCollapsed ? collapsed.filter(x => x !== g.label) : [...collapsed, g.label])}>
                  <CaretRightOutlined className='qm-label-caret' /> <TagOutlined /> <span className='qm-label-name'>{g.label || t('default')}</span>
                  <span className='color-dark mg1l'>{g.items.length}</span>
                </div>
                {!isCollapsed && <div className='qm-label-items'>{g.items.map(item)}</div>}
              </div>
            )
          })
          : shown.map(item)}
      </div>
    </div>
  )
}

export default function QuickCommandsButton () {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = usePref('qm-pinned', false)
  const docked = useStore(s => s.quickCommandsInRightPanel)
  const active = useStore(s => s.rightPanelVisible && s.rightPanelTab === 'quickCommands')
  if (docked) {
    return (
      <span className={'footer-item pointer' + (active ? ' active' : '')} onClick={() => toggleRightPanel('quickCommands')}>
        {t('quickCommands')}
      </span>
    )
  }
  return (
    <Popover
      trigger='click' placement='topLeft' open={open || pinned}
      onOpenChange={v => { if (!pinned) setOpen(v) }}
      content={<Panel pinned={pinned} setPinned={setPinned} close={() => setOpen(false)} />}
    >
      <span className='footer-item pointer'>{t('quickCommands')}</span>
    </Popover>
  )
}
