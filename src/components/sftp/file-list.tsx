/**
 * One side of the sftp view: address bar + sortable file table.
 * Works on any fs id ("local" or an ssh session id).
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button, Dropdown, Input, Modal, Spin, Tooltip, message, type MenuProps } from 'antd'
import {
  DownOutlined, PlusOutlined,
  ArrowUpOutlined, CloseOutlined, EyeInvisibleOutlined, EyeOutlined, FileFilled, FilterOutlined, FolderFilled,
  HomeOutlined, ReloadOutlined
} from '@ant-design/icons'
import classnames from 'classnames'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { transferEvents } from '../../store/transfers'
import { fileSize, formatTime, modeToString, parentDir, joinPath, dragMime } from './fs-utils'
import FileEditor from './file-editor'
import FileInfo from './file-info'
import FileCompare from './file-compare'
import { AddressBookmarks, LocationHistory, PathCrumbs, historyKey, rememberLocation } from './address-bar'
import type { FileEntry, Tab } from '../../types'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'

export interface Side {
  fsId: string
  type: 'local' | 'remote'
  path: string
}

interface Props {
  side: Side
  tab: Tab
  onPath: (path: string) => void
  /** send selected entries to the other side */
  onTransfer: (entries: FileEntry[]) => void
  /** dropped from the other side */
  onDropFrom: (entries: FileEntry[]) => void
  /** files dropped from the OS (absolute local paths) */
  onOsDrop: (paths: string[]) => void
}

type SortKey = 'name' | 'size' | 'modifyTime'

interface RowEvents {
  dragStart: (e: React.DragEvent, f: FileEntry) => void
  click: (e: React.MouseEvent, f: FileEntry) => void
  open: (f: FileEntry) => void
  contextMenu: (f: FileEntry) => void
}

const Row = memo(function Row ({ f, selected, on }: { f: FileEntry, selected: boolean, on: RowEvents }) {
  return (
    <div
      className={classnames('sftp-item', { selected })}
      draggable
      onDragStart={e => on.dragStart(e, f)}
      onClick={e => on.click(e, f)}
      onDoubleClick={() => on.open(f)}
      onContextMenu={() => on.contextMenu(f)}
    >
      <div className='sftp-col col-name' title={f.name}>
        {f.isDirectory ? <FolderFilled className='file-icon dir' /> : <FileFilled className='file-icon' />}
        <span className={classnames('sftp-name', { 'is-link': f.isSymbolicLink, 'sftp-dir-name': f.isDirectory })}>{f.name}</span>
      </div>
      <div className='sftp-col col-size'>{f.isDirectory ? '' : fileSize(f.size)}</div>
      <div className='sftp-col col-time'>{formatTime(f.modifyTime)}</div>
      <div className='sftp-col col-mode'>{modeToString(f.mode, f.isDirectory)}</div>
    </div>
  )
})

/** .sftp-item height in app.css */
const rowH = 28
/** rows rendered beyond each edge of the viewport */
const overscan = 12

/**
 * Only the rows in view (plus a margin) are in the DOM. A 3000-file folder
 * otherwise took ~400ms to show, ~175ms every time its tab came back into
 * view, and ~25ms per scroll step (content-visibility does not help in
 * WebKitGTK). `before` = height above the first row (the ".." row).
 */
function VirtualRows ({ rows, selected, on, scroller, before }: {
  rows: FileEntry[], selected: Set<string>, on: RowEvents, scroller: React.RefObject<HTMLDivElement | null>, before: number
}) {
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const el = scroller.current!
    // scroll events come once a frame; render the new rows before that frame paints
    const onScroll = () => flushSync(() => setTop(el.scrollTop))
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    el.addEventListener('scroll', onScroll, { passive: true })
    ro.observe(el)
    return () => { el.removeEventListener('scroll', onScroll); ro.disconnect() }
  }, [])
  // hidden (height 0): still fill a window's height, so showing it again needs no second pass
  const view = height || innerHeight
  const first = Math.max(0, Math.floor((top - before) / rowH) - overscan)
  const last = Math.min(rows.length, Math.ceil((top - before + view) / rowH) + overscan)
  // one sizer of constant height; only the window of rows inside it moves
  return (
    <div style={{ height: rows.length * rowH }}>
      <div style={{ transform: `translateY(${first * rowH}px)` }}>
        {rows.slice(first, last).map(f => <Row key={f.name} f={f} selected={selected.has(f.name)} on={on} />)}
      </div>
    </div>
  )
}

export default function FileList ({ side, tab, onPath, onTransfer, onDropFrom, onOsDrop }: Props) {
  const { fsId, path, type } = side
  const tabId = tab.id
  const host = type === 'remote' ? tab.host || '' : ''
  const locKey = historyKey(host, tab.port, tab.username)
  const [list, setList] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [lastClicked, setLastClicked] = useState('')
  const [showHidden, setShowHidden] = useState(useStore.getState().config.showHiddenFilesOnSftpStart)
  const [sort, setSort] = useState<{ key: SortKey, dir: 1 | -1 }>({ key: 'name', dir: 1 })
  const [pathInput, setPathInput] = useState(path)
  const [editing, setEditing] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  // electerm type-to-filter: plain keys typed over the list narrow it
  const [keyword, setKeyword] = useState('')
  const [info, setInfo] = useState<{ file: FileEntry, edit: boolean } | null>(null)
  const [compare, setCompare] = useState<[FileEntry, FileEntry] | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  // breadcrumbs until clicked, then a text field
  const [editingPath, setEditingPath] = useState(false)
  /** the row a context menu was opened on; null = the list background */
  const [ctxFile, setCtxFile] = useState<FileEntry | null>(null)
  const selectedSet = useMemo(() => new Set(selected), [selected])
  // rows get one stable handler object, so a click re-renders only the rows whose selection changed
  const rowEvents = useRef({} as RowEvents).current
  Object.assign(rowEvents, {
    dragStart: (e: React.DragEvent, f: FileEntry) => {
      const entries = selected.includes(f.name) ? selEntries() : [f]
      // paths: for a drop onto a terminal (file-drop.tsx)
      const paths = entries.map(x => joinPath(path, x.name, fsId))
      e.dataTransfer.setData(dragMime, JSON.stringify({ from: type, entries, paths }))
    },
    click: (e: React.MouseEvent, f: FileEntry) => click(e, f),
    open: (f: FileEntry) => open(f),
    contextMenu: (f: FileEntry) => { setCtxFile(f); if (!selected.includes(f.name)) setSelected([f.name]) }
  } satisfies RowEvents)

  async function load (p = path) {
    if (!p) return
    setLoading(true)
    try {
      setList(await api.fs.list(fsId, p))
      setSelected([])
      rememberLocation(locKey, p)
    } catch (e) {
      message.error(String(e))
    }
    setLoading(false)
  }

  useEffect(() => { setPathInput(path); setKeyword(''); load(path) }, [path, fsId])

  // OS drops are routed here by position (see listenFileDrops)
  useEffect(() => {
    const el = panel.current
    const fn = (e: Event) => onOsDrop((e as CustomEvent<string[]>).detail)
    el?.addEventListener('os-drop', fn)
    return () => el?.removeEventListener('os-drop', fn)
  }, [onOsDrop])

  // refresh when a transfer touching this tab finishes
  useEffect(() => {
    const fn = (e: Event) => { if ((e as CustomEvent).detail === tabId) load() }
    transferEvents.addEventListener('done', fn)
    return () => transferEvents.removeEventListener('done', fn)
  }, [path, fsId])

  const rows = useMemo(() => {
    const kw = keyword.toLowerCase()
    const visible = list.filter(f => (showHidden || !f.name.startsWith('.')) && (!kw || f.name.toLowerCase().includes(kw)))
    return [...visible].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      const k = sort.key
      const r = k === 'name' ? a.name.localeCompare(b.name) : a[k] - b[k]
      return r * sort.dir
    })
  }, [list, showHidden, sort, keyword])

  const selEntries = () => rows.filter(r => selected.includes(r.name))
  const hasParent = parentDir(path, fsId) !== path

  function click (e: React.MouseEvent, f: FileEntry) {
    if (e.shiftKey && lastClicked) {
      const names = rows.map(r => r.name)
      const [a, b] = [names.indexOf(lastClicked), names.indexOf(f.name)].sort((x, y) => x - y)
      setSelected(names.slice(a, b + 1))
    } else if (e.ctrlKey || e.metaKey) {
      setSelected(s => s.includes(f.name) ? s.filter(x => x !== f.name) : [...s, f.name])
      setLastClicked(f.name)
    } else {
      setSelected([f.name])
      setLastClicked(f.name)
    }
  }

  function open (f: FileEntry) {
    if (f.isDirectory) onPath(joinPath(path, f.name, fsId))
    else onTransfer([f])
  }

  async function ask (title: string, value = ''): Promise<string | null> {
    let v = value
    return new Promise(resolve => {
      Modal.confirm({
        title,
        icon: null,
        content: <Input autoFocus defaultValue={value} onChange={e => { v = e.target.value }} />,
        onOk: () => resolve(v),
        onCancel: () => resolve(null)
      })
    })
  }

  async function run (fn: () => Promise<unknown>) {
    try {
      await fn()
    } catch (e) {
      message.error(String(e))
    }
    load()
  }

  async function onMenu (key: string, f?: FileEntry) {
    const sel = f && !selected.includes(f.name) ? [f] : selEntries()
    switch (key) {
      case 'enter': return f && open(f)
      case 'transfer': return onTransfer(sel)
      case 'edit': return f && setEditing(joinPath(path, f.name, fsId))
      case 'copyPath': return f && writeText(joinPath(path, f.name, fsId))
      case 'refresh': return load()
      case 'newFolder': {
        const name = await ask(t('newFolder'))
        if (name) run(() => api.fs.mkdir(fsId, joinPath(path, name, fsId)))
        return
      }
      case 'newFile': {
        const name = await ask(t('newFile'))
        if (name) run(() => api.fs.touch(fsId, joinPath(path, name, fsId)))
        return
      }
      case 'rename': {
        if (!f) return
        const name = await ask(t('rename'), f.name)
        if (name && name !== f.name) run(() => api.fs.rename(fsId, joinPath(path, f.name, fsId), joinPath(path, name, fsId)))
        return
      }
      case 'chmod': return f && setInfo({ file: f, edit: true })
      case 'info': return f && setInfo({ file: f, edit: false })
      case 'compare': return sel.length === 2 && setCompare([sel[0], sel[1]])
      case 'del':
        Modal.confirm({
          title: `${t('del')} ${sel.length > 1 ? sel.length + ' items' : sel[0]?.name}?`,
          okButtonProps: { danger: true },
          onOk: () => run(async () => { for (const x of sel) await api.fs.remove(fsId, joinPath(path, x.name, fsId)) })
        })
    }
  }

  function fileMenu (f: FileEntry): MenuProps['items'] {
    return [
      { key: 'enter', label: f.isDirectory ? t('enter') : t(type === 'local' ? 'upload' : 'download') },
      ...(f.isDirectory ? [{ key: 'transfer', label: t(type === 'local' ? 'upload' : 'download') }] : []),
      ...(!f.isDirectory && f.size < 3_000_000 ? [{ key: 'edit', label: t('edit') }] : []),
      { type: 'divider' },
      { key: 'rename', label: t('rename') },
      { key: 'chmod', label: t('editPermission') },
      { key: 'info', label: t('info') },
      ...(canCompare(f) ? [{ key: 'compare', label: t('compare') }] : []),
      { key: 'copyPath', label: t('copy') + ' path' },
      { key: 'del', label: t('del'), danger: true },
      { type: 'divider' },
      ...bgMenu
    ]
  }
  // two files of this list, the clicked one among them
  function canCompare (f: FileEntry) {
    const s = selEntries()
    return s.length === 2 && s.every(x => !x.isDirectory) && s.some(x => x.name === f.name)
  }
  const bgMenu: NonNullable<MenuProps['items']> = [
    { key: 'newFolder', label: t('newFolder') },
    { key: 'newFile', label: t('newFile') },
    { key: 'refresh', label: t('refresh') }
  ]

  const arrow = (key: SortKey) => sort.key === key
    ? <span className='sftp-sort-on' aria-hidden>{sort.dir > 0 ? '↑' : '↓'}</span>
    : <span className='sftp-sort-idle' aria-hidden>↕</span>
  const header = (key: SortKey, label: string, cls: string) => (
    <button type='button' className={classnames('sftp-col sftp-sort pointer', cls)} aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined} onClick={() => setSort(s => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : 1 }))}>
      {/* right-aligned columns put the arrow first so the label lines up with the values */}
      {cls === 'col-size' && arrow(key)}{t(label)}{cls !== 'col-size' && arrow(key)}
    </button>
  )

  return (
    <div
      ref={panel}
      className={classnames('sftp-panel', type, { 'drag-over': dragOver })}
      data-sftp-drop
      tabIndex={0}
      onKeyDown={e => {
        if (e.target instanceof HTMLInputElement) return
        if ((e.ctrlKey || e.metaKey) && e.key === 'l') { e.preventDefault(); setEditingPath(true); return }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing) {
          const k = e.key
          if (k.length === 1 || ((k === 'Backspace' || k === 'Escape') && keyword)) {
            e.preventDefault()
            setKeyword(s => k === 'Escape' ? '' : k === 'Backspace' ? s.slice(0, -1) : s + k)
            return
          }
        }
        // arrow keys move the selection (shift extends it)
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
          e.preventDefault()
          const cur = rows.findIndex(r => r.name === selected[selected.length - 1])
          const next = Math.max(0, Math.min(rows.length - 1, cur < 0 ? 0 : cur + (e.key === 'ArrowDown' ? 1 : -1)))
          const name = rows[next].name
          setSelected(e.shiftKey ? [...selected.filter(n => n !== name), name] : [name])
          // rows are virtual: scroll by arithmetic, not scrollIntoView
          const el = body.current
          if (el) {
            const y = parseFloat(getComputedStyle(el).paddingTop) + (hasParent ? rowH : 0) + next * rowH
            if (y < el.scrollTop) el.scrollTop = y
            else if (y + rowH > el.scrollTop + el.clientHeight) el.scrollTop = y + rowH - el.clientHeight
          }
          return
        }
        if (e.key === 'Delete' && selected.length) onMenu('del')
        if (e.key === 'Enter' && selected.length === 1) open(selEntries()[0])
        if (e.key === 'Backspace') onPath(parentDir(path, fsId))
        if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); setSelected(rows.map(r => r.name)) }
      }}
      onDragOver={e => { if (e.dataTransfer.types.includes(dragMime)) { e.preventDefault(); setDragOver(true) } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => {
        setDragOver(false)
        const raw = e.dataTransfer.getData(dragMime)
        if (!raw) return
        const { from, entries } = JSON.parse(raw)
        if (from !== type) onDropFrom(entries)
      }}
    >
      <div className='sftp-address'>
        <span className='sftp-side-title'>{t(type)}</span>
        <Tooltip title={t('goParent')}><button type='button' className='icon-btn' aria-label={t('goParent')} onClick={() => onPath(parentDir(path, fsId))}><ArrowUpOutlined /></button></Tooltip>
        <Tooltip title={t('goHome')}><button type='button' className='icon-btn' aria-label={t('goHome')} onClick={() => api.fs.home(fsId).then(onPath)}><HomeOutlined /></button></Tooltip>
        <AddressBookmarks host={host} path={path} go={onPath} />
        {editingPath
          ? (
            <Input
              autoFocus
              className='sftp-path-input'
              value={pathInput}
              onChange={e => setPathInput(e.target.value)}
              onFocus={e => e.target.select()}
              onBlur={() => { setEditingPath(false); setPathInput(path) }}
              onKeyDown={e => { if (e.key === 'Escape') (e.target as HTMLInputElement).blur() }}
              onPressEnter={() => { onPath(pathInput); setEditingPath(false) }}
            />
            )
          : (
            <PathCrumbs
              path={path} fsId={fsId} go={onPath} onEdit={() => setEditingPath(true)}
              suffix={<LocationHistory storeKey={locKey} path={path} go={onPath} />}
            />
            )}
        <Tooltip title={t('refresh')}><button type='button' className='icon-btn' aria-label={t('refresh')} onClick={() => load()}><ReloadOutlined /></button></Tooltip>
        <Tooltip title={t(showHidden ? 'hideHiddenFiles' : 'showHiddenFiles')}>
          <button type='button' className='icon-btn icon-btn-labeled' aria-label={t(showHidden ? 'hideHiddenFiles' : 'showHiddenFiles')} aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? <EyeOutlined /> : <EyeInvisibleOutlined />}<span className='icon-btn-label'>{t('hiddenFiles')}</span>
          </button>
        </Tooltip>
        {/* the selection's context menu, reachable without right-click */}
        {selected.length > 0 && (
          <Dropdown menu={{ items: fileMenu(selEntries()[0]), onClick: ({ key }) => onMenu(key, selEntries()[0]) }} trigger={['click']} placement='bottomRight'>
            <Button size='small' className='sftp-new-btn'>{t('actions')} <DownOutlined className='btn-chevron' /></Button>
          </Dropdown>
        )}
        <Dropdown menu={{ items: bgMenu.slice(0, 2), onClick: ({ key }) => onMenu(key) }} trigger={['click']} placement='bottomRight'>
          <Button size='small' className='sftp-new-btn' icon={<PlusOutlined />}>{t('newItem')} <DownOutlined className='btn-chevron' /></Button>
        </Dropdown>
      </div>
      {keyword && (
        <div className='sftp-keyword-bar'>
          <FilterOutlined /> <b className='mg1l'>{keyword}</b>
          <CloseOutlined className='pointer mg1l' onClick={() => setKeyword('')} />
        </div>
      )}
      <div className='sftp-table-head'>
        {header('name', 'name', 'col-name')}
        {header('size', 'size', 'col-size')}
        {header('modifyTime', 'modifyTime', 'col-time')}
        <div className='sftp-col col-mode'>{t('permission')}</div>
      </div>
      {/* one context menu for the whole list (a Dropdown per row made big folders crawl);
          capture resets it to the background menu, a row's own handler then picks that row */}
      <Dropdown
        menu={{
          items: ctxFile ? fileMenu(ctxFile) : bgMenu,
          onClick: ({ key, domEvent }) => { domEvent.stopPropagation(); if (ctxFile) onMenu(key, ctxFile); else onMenu(key) }
        }}
        trigger={['contextMenu']}
      >
        <div ref={body} className='sftp-table-body' onContextMenuCapture={() => setCtxFile(null)} onClick={e => { if (e.target === e.currentTarget) setSelected([]) }}>
          <Spin spinning={loading}>
            {/* ".." row (electerm has one): double-click goes to the parent folder */}
            {hasParent && (
              <div className='sftp-item sftp-item-parent' title={t('goParent')} onDoubleClick={() => onPath(parentDir(path, fsId))} onClick={() => setSelected([])}>
                <div className='sftp-col col-name'><ArrowUpOutlined className='file-icon parent' /><span className='sftp-name sftp-dir-name'>..</span></div>
              </div>
            )}
            {rows.length === 0 && !loading && <div className='pd2 color-dark'>{t('noData')}</div>}
            <VirtualRows rows={rows} selected={selectedSet} on={rowEvents} scroller={body} before={hasParent ? rowH : 0} />
          </Spin>
        </div>
      </Dropdown>
      <div className='sftp-footer color-dark'>
        {selected.length ? `${selected.length} / ` : ''}{rows.length} items
        {selected.length === 1 && selEntries()[0] && !selEntries()[0].isDirectory
          ? <span className='sftp-footer-hint'>{t('fileActionsHint')}</span>
          : selected.length <= 1 && rows.some(r => r.isDirectory) && (
            <span className='sftp-footer-hint'>{(([a, b]) => b === undefined ? a : <>{a}<kbd>Enter</kbd>{b}</>)(t('doubleClickToOpen').split('Enter'))}</span>
          )}
      </div>
      {info && <FileInfo fsId={fsId} dir={path} file={info.file} tab={tab} edit={info.edit} onClose={() => setInfo(null)} onSaved={load} />}
      {compare && <FileCompare fsId={fsId} dir={path} files={compare} onClose={() => setCompare(null)} />}
      {editing && <FileEditor fsId={fsId} path={editing} onClose={() => { setEditing(null); load() }} />}
    </div>
  )
}
