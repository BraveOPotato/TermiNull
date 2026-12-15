import { useState } from 'react'
import { Button, Input, Modal, Popconfirm, Tooltip, message } from 'antd'
import { BookOutlined, DeleteOutlined, CloseOutlined, HistoryOutlined, SearchOutlined, StarOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { get, set, useStore } from '../../store'
import { defaultBookmarkGroupId } from '../../common/constants'
import { GroupSelect } from '../bookmark-form/form'
import { delItems, replaceItems } from '../../store/data'
import { saveBookmark } from '../../store/bookmarks'
import { addTab, tabTitle } from '../../store/tabs'
import { formatTime } from '../sftp/fs-utils'
import { PanelHeader } from './bookmark-panel'
import type { Bookmark, HistoryItem, Tab } from '../../types'

/** user@host:port, a device path or a URL */
function endpoint (tab: Partial<Tab>) {
  if (tab.host) return `${tab.username || tab.user ? (tab.username || tab.user) + '@' : ''}${tab.host}${tab.port ? ':' + tab.port : ''}`
  return tab.path || tab.url || ''
}

const defaultPorts: Record<string, number> = { ssh: 22, telnet: 23, ftp: 21 }

/** keep both ends of long paths: /tmp/claude-10…/scratchpad/ttyA */
function midTrunc (s: string, n = 56) {
  return s.length <= n ? s : s.slice(0, 16) + '…' + s.slice(s.length - (n - 17))
}

/** short label: title, host, URL host or device name */
function shortName (tab: Partial<Tab>) {
  if (tab.title) return tab.title
  if (tab.host) return (tab.username || tab.user ? (tab.username || tab.user) + '@' : '') + tab.host
  if (tab.url) { try { return new URL(tab.url).host || tab.url } catch { return tab.url } }
  return tab.path?.split('/').pop() || tabTitle(tab)
}

/** day header label: Today, Yesterday or the date */
function dayLabel (ms: number) {
  const d = new Date(ms).toDateString()
  if (d === new Date().toDateString()) return t('today')
  if (d === new Date(Date.now() - 864e5).toDateString()) return t('yesterday')
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export default function HistoryPanel () {
  const history = useStore(s => s.history)
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState<HistoryItem | null>(null)
  const [groupId, setGroupId] = useState(defaultBookmarkGroupId)
  const save = async () => {
    if (!saving) return
    await saveBookmark({ ...saving.tab, id: uid() } as Bookmark, groupId)
    const g = get().bookmarkGroups.find(x => x.id === groupId)
    message.success(`${t('savedToGroup')} ${g?.title || t('bookmarks')}: ${tabTitle(saving.tab)}`)
    setSaving(null)
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  // every word must hit the title, protocol, host, user, port or path
  const shown = words.length ? history.filter(h => { const hay = [h.tab.title, h.tab.type || 'ssh', endpoint(h.tab)].join(' ').toLowerCase(); return words.every(w => hay.includes(w)) }) : history
  return (
    <div className='sidebar-panel-inner'>
      <PanelHeader title={t('history')}>
        {history.length > 0 && (
          <Popconfirm title={t('clearHistoryConfirm')} okText={t('clearHistory')} okButtonProps={{ danger: true }} onConfirm={() => replaceItems('history', [])}>
            <Tooltip title={t('clearHistory')}><DeleteOutlined className='pointer' role='button' tabIndex={0} aria-label={t('clearHistory')} /></Tooltip>
          </Popconfirm>
        )}
      </PanelHeader>
      {history.length > 0 && (
        <div className='history-search'>
          <Input className='panel-search' prefix={<SearchOutlined />} allowClear aria-label={t('search')} placeholder={t('search')} value={q} onChange={e => setQ(e.target.value)} />
        </div>
      )}
      <div className='history-body'>
        {!shown.length && (history.length
          ? <div className='panel-empty'>{t('notFoundContent')}</div>
          : (
            <div className='panel-empty panel-empty-composed'>
              <span className='panel-empty-icon'><HistoryOutlined /></span>
              <div className='panel-empty-text'>{t('historyEmpty')}</div>
              <Button size='small' icon={<BookOutlined />} onClick={() => set({ openedSideBar: 'bookmarks' })}>{t('bookmarks')}</Button>
            </div>
            ))}
        {shown.map((h, i) => { const name = shortName(h.tab), ep = endpoint(h.tab), day = dayLabel(h.time); return (
          <div key={h.id} className='history-entry'>
          {(i === 0 || dayLabel(shown[i - 1].time) !== day) && <div className='history-day'>{day}</div>}
          <div className='history-item'>
            <button type='button' className='history-item-open' title={ep || tabTitle(h.tab)} aria-label={`${t('reconnectTo')} ${tabTitle(h.tab)}${ep ? ', ' + ep : ''}`} onClick={() => addTab(h.tab)}>
            <div className='history-item-main'>
              <div className='history-item-row'>
                <span className='history-item-title' title={tabTitle(h.tab)}>{name}{!h.tab.title && h.tab.host && h.tab.port && h.tab.port !== defaultPorts[h.tab.type || 'ssh'] && <span className='history-item-port'>:{h.tab.port}</span>}</span>
                <span className='history-item-time' title={formatTime(h.time)}>{formatTime(h.time).slice(11, 16)}</span>
              </div>
              <div className='history-item-line2'>
                <span className='history-item-proto'>{t(h.tab.type || 'ssh')}</span>
                {/* untitled entries already show user@host above: only a non-default port is left to say */}
                {h.tab.title
                  ? ep && <span className='history-item-endpoint'>{midTrunc(ep)}</span>
                  : !h.tab.host && ep && ep !== name && <span className='history-item-endpoint'>{midTrunc(ep)}</span>}
                <span className='go-pill' aria-hidden>{t('connect')}</span>
              </div>
            </div>
            </button>
            <span className='history-item-ops'>
              <Tooltip title={t('save')}>
                <button type='button' className='icon-btn' aria-label={t('save')} onClick={() => setSaving(h)}><StarOutlined /></button>
              </Tooltip>
              <Tooltip title={t('del')}>
                <button type='button' className='icon-btn' aria-label={t('del')} onClick={() => delItems('history', [h.id])}><CloseOutlined /></button>
              </Tooltip>
            </span>
          </div>
          </div>
        ) })}
      </div>
      <Modal open={!!saving} title={t('saveToBookmarks')} okText={t('save')} onOk={save} onCancel={() => setSaving(null)} destroyOnHidden>
        {saving && <div className='history-item-title' style={{ marginBottom: 8 }}>{tabTitle(saving.tab)}</div>}
        <GroupSelect value={groupId} onChange={setGroupId} />
      </Modal>
    </div>
  )
}
