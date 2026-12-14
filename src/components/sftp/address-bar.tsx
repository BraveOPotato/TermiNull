/**
 * Address bar extras (electerm address-bookmark.jsx, location-history.js):
 * starred folders (per host, or global; local ones live in localStorage) and
 * the recently visited folders of this host.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Dropdown, Popover, Tag } from 'antd'
import { CloseCircleOutlined, DownOutlined, EditOutlined, ClockCircleOutlined, PlusSquareOutlined, StarOutlined } from '@ant-design/icons'
import { fitCrumbs, pathCrumbs } from './fs-utils'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { set, useStore } from '../../store'
import { addItem, delItems } from '../../store/data'
import type { AddressBookmark } from '../../types'

export const localKey = 'local-addr-bookmark'
const lsJson = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) || '') ?? d } catch { return d } }

export function localAddressBookmarks (): AddressBookmark[] {
  return lsJson(localKey, [])
}

function addBookmark (b: AddressBookmark) {
  if (!b.host) {
    const list = [...localAddressBookmarks(), b]
    localStorage.setItem(localKey, JSON.stringify(list))
    set({ addressBookmarksLocal: list })
  } else addItem('addressBookmarks', b)
}

function delBookmark (b: AddressBookmark) {
  if (!b.host) {
    const list = localAddressBookmarks().filter(x => x.id !== b.id)
    localStorage.setItem(localKey, JSON.stringify(list))
    set({ addressBookmarksLocal: list })
  } else delItems('addressBookmarks', [b.id])
}

export function AddressBookmarks ({ host, path, go }: { host: string, path: string, go: (p: string) => void }) {
  const [open, setOpen] = useState(false)
  const remote = useStore(s => s.addressBookmarks)
  const local = useStore(s => s.addressBookmarksLocal)
  const list = host ? remote.filter(b => b.isGlobal || b.host === host) : local
  const add = (isGlobal: boolean) => addBookmark({ id: uid(), addr: path, host, isGlobal })
  const title = (
    <div>
      <Button className='add-addr-bookmark mg1r' size='small' icon={<PlusSquareOutlined />} onClick={() => add(false)} />
      {host && <Button size='small' icon={<PlusSquareOutlined />} onClick={() => add(true)}>{t('global')}</Button>}
    </div>
  )
  const content = (
    <div className='addr-bookmark-list'>
      {list.map(b => (
        <div key={b.id} className='addr-bookmark-item pointer' onClick={() => { setOpen(false); go(b.addr) }}>
          {b.isGlobal && <Tag color='green'>G</Tag>}
          <b className='elli'>{b.addr}</b>
          <CloseCircleOutlined className='del-addr-bookmark' onClick={e => { e.stopPropagation(); delBookmark(b) }} />
        </div>
      ))}
    </div>
  )
  return (
    <Popover title={title} content={content} trigger='click' placement='bottom' open={open} onOpenChange={setOpen}>
      <button type='button' className='icon-btn' title={t('bookmarks')} aria-label={t('bookmarks')}><StarOutlined /></button>
    </Popover>
  )
}

const historyLimit = 20

/** recent folders per host+user (local: one list) */
export function rememberLocation (key: string, path: string) {
  const next = [path, ...lsJson<string[]>(key, []).filter(p => p !== path)].slice(0, historyLimit)
  try { localStorage.setItem(key, JSON.stringify(next)) } catch {}
}

export function LocationHistory ({ storeKey, path, go }: { storeKey: string, path: string, go: (p: string) => void }) {
  const [open, setOpen] = useState(false)
  const list = open ? lsJson<string[]>(storeKey, []).filter(p => p !== path) : []
  const content = (
    <div className='sftp-locations'>
      {list.length
        ? list.map(p => <div key={p} className='sftp-location pointer elli' title={p} onClick={() => { setOpen(false); go(p) }}>{p}</div>)
        : <span className='color-dark'>{t('noData')}</span>}
    </div>
  )
  return (
    <Popover content={content} trigger='click' placement='bottomRight' open={open} onOpenChange={setOpen}>
      <button type='button' className='icon-btn sftp-crumbs-history' title={t('recentFolders')} aria-label={t('recentFolders')}><ClockCircleOutlined /><span className='sftp-crumbs-history-label'>{t('recent')}</span></button>
    </Popover>
  )
}

export const historyKey = (host: string, port: number | undefined, user: string | undefined) =>
  host ? 'sftp-locations:' + JSON.stringify(['sftp', host, String(port || 22), user || '']) : 'sftp-locations:["local"]'

let ctx: CanvasRenderingContext2D | null = null
function textWidth (s: string) {
  ctx ??= document.createElement('canvas').getContext('2d')
  if (!ctx) return s.length * 7
  ctx.font = `13px ${getComputedStyle(document.body).getPropertyValue('--font-ui') || 'sans-serif'}`
  return ctx.measureText(s).width
}

/**
 * The current path as clickable crumbs. Ancestors that don't fit collapse
 * whole into a "…" menu; clicking the empty part (or the pencil) edits it.
 */
export function PathCrumbs ({ path, fsId, go, onEdit, suffix }: {
  path: string
  fsId: string
  go: (p: string) => void
  onEdit: () => void
  suffix?: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  useEffect(() => {
    const ob = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ob.observe(box.current!)
    return () => ob.disconnect()
  }, [])
  // crumbs measured in the UI font; padding 8 + separator 12, the "…" button ~28
  const { hidden, shown } = fitCrumbs(pathCrumbs(path, fsId), width - 116, c => textWidth(c.name) + 8, 12, 28)
  const crumb = (c: { name: string, path: string }, last: boolean) => (
    <button type='button' key={c.path} className={'sftp-crumb' + (last ? ' current' : '')} title={c.path} aria-label={c.path} onClick={e => { e.stopPropagation(); go(c.path) }}>{c.name}</button>
  )
  const sep = (k: string) => <span key={k} className='sftp-crumb-sep'>/</span>
  return (
    <div className='sftp-crumbs' ref={box} title={path} tabIndex={0} onClick={onEdit} onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) onEdit() }}>
      <span className='sftp-crumbs-inner'>
        {crumb(shown[0], shown.length === 1)}
        {hidden.length > 0 && (
          <Dropdown trigger={['click']} menu={{ items: hidden.map(c => ({ key: c.path, label: c.path })), onClick: ({ key, domEvent }) => { domEvent.stopPropagation(); go(key) } }}>
            <button type='button' className='sftp-crumb sftp-crumb-more' title={t('showParentFolders')} aria-label={t('showParentFolders')} onClick={e => e.stopPropagation()}>…<DownOutlined /></button>
          </Dropdown>
        )}
        {hidden.length > 0 && sep('s-more')}
        {shown.slice(1).map((c, i) => [i > 0 && sep('s' + i), crumb(c, i === shown.length - 2)])}
      </span>
      <span className='sftp-crumbs-suffix' onClick={e => e.stopPropagation()}>
        {suffix}
        <button type='button' className='sftp-crumbs-edit' title={`${t('editPath')} (Ctrl+L)`} aria-label={t('editPath')} aria-keyshortcuts='Control+L' onClick={onEdit}><EditOutlined /></button>
      </span>
    </div>
  )
}
