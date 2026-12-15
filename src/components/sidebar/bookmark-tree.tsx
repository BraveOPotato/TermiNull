/**
 * Bookmark groups + bookmarks as a searchable, draggable tree. Used by the
 * sidebar panel (click = connect) and by the settings modal (click = edit).
 */
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Dropdown, Input, Modal, Tree, type InputRef, type MenuProps, type TreeDataNode, type TreeProps } from 'antd'
import {
  SearchOutlined, FolderOutlined, FolderOpenOutlined
} from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { moveBookmarkGroup } from '../../common/move-bookmark-group'
import { get, useStore } from '../../store'
import {
  addBookmarkGroup, delBookmark, delBookmarkGroup, editItem, groupOfBookmark, replaceItems, resolveBookmark, rootGroups, saveBookmark
} from '../../store/data'
import { addTab, tabTitle } from '../../store/tabs'
import { openBookmarkForm, openFolderSettings } from '../setting/open'
import { BrandIcon } from '../common/brand-icon'
import { folderDefaults } from '../../common/inherit'
import type { Bookmark, BookmarkGroup } from '../../types'

const groupKey = (id: string) => 'g:' + id
/** the color the folder hands its bookmarks (its parents' included), or its own (default's stock blue is not shown) */
const groupColor = (g: BookmarkGroup, inh: Partial<Bookmark>) => inh.color || (g.color !== '#0088cc' ? g.color : undefined)

function promptText (title: string, value = ''): Promise<string | null> {
  let v = value
  return new Promise(resolve => {
    Modal.confirm({
      title,
      icon: null,
      // the OK button would otherwise take focus from the input
      autoFocusButton: null,
      content: <Input autoFocus defaultValue={value} onChange={e => { v = e.target.value }} />,
      onOk: () => resolve(v.trim() || null),
      onCancel: () => resolve(null)
    })
  })
}

const defaultPorts: Record<string, number> = { ssh: 22, telnet: 23, ftp: 21 }
const hostPort = (b: Bookmark) => b.port && b.port !== defaultPorts[b.type || 'ssh'] ? `${b.host}:${b.port}` : b.host

export function BookmarkTitle ({ b: own }: { b: Bookmark }) {
  // title and color may come from the bookmark's folder
  const b = resolveBookmark(own)
  return (
    <span className='tree-item-title' title={[tabTitle(b), b.host || b.path].filter(Boolean).join('\n')}>
      {b.icon ? <BrandIcon name={b.icon} /> : b.color && <span className='bookmark-color' style={{ background: b.color }} />}
      <span className='tree-item-name'>{b.title || tabTitle(b)}</span>
      {b.title && (b.host || b.path) && <span className='tree-item-host'>{b.type === 'serial' ? b.path : hostPort(b)}</span>}
    </span>
  )
}

export default function BookmarkTree ({ onClickBookmark, onClickGroup, selectedId, isOpen, focusSearch }: {
  onClickBookmark: (b: Bookmark) => void
  /** besides expanding it (settings: open the folder's settings) */
  onClickGroup?: (g: BookmarkGroup) => void
  selectedId?: string
  isOpen: boolean
  focusSearch?: boolean
}) {
  const bookmarks = useStore(s => s.bookmarks)
  const groups = useStore(s => s.bookmarkGroups)
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState<React.Key[]>([])
  const searchRef = useRef<InputRef>(null)
  // Both explorers stay mounted while hidden, so reset the tree when it opens.
  useLayoutEffect(() => {
    if (isOpen) {
      setQ('')
      setExpanded(keys => keys.length ? [] : keys)
    }
  }, [isOpen])
  useEffect(() => {
    if (isOpen && focusSearch) searchRef.current?.focus({ cursor: 'end', preventScroll: true })
  }, [isOpen, focusSearch])
  // the input echoes at once; the tree catches up in an interruptible render
  const keyword = useDeferredValue(q.trim().toLowerCase())
  /** node key the context menu is for */
  const [ctxKey, setCtxKey] = useState('')

  const treeData = useMemo(() => {
    const bMap = new Map(bookmarks.map(b => [b.id, b]))
    const gMap = new Map(groups.map(g => [g.id, g]))
    const match = (own: Bookmark) => {
      const b = resolveBookmark(own)
      return !keyword || [b.title, b.host, b.username, b.description, b.path]
        .some(x => x?.toLowerCase().includes(keyword))
    }
    const build = (g: BookmarkGroup): TreeDataNode | null => {
      const subs = (g.bookmarkGroupIds || []).map(id => gMap.get(id)).filter(Boolean).map(x => build(x!)).filter(Boolean) as TreeDataNode[]
      const items = g.bookmarkIds.map(id => bMap.get(id)).filter((b): b is Bookmark => !!b && match(b))
      if (keyword && !subs.length && !items.length) return null
      const inh = folderDefaults(groups, g.id)
      return {
        key: groupKey(g.id),
        title: <span className='tree-group-title'>{groupColor(g, inh) && <span className='bookmark-color' style={{ background: groupColor(g, inh) }} />}{g.title}<span className='tree-group-count'>{items.length + subs.length}</span></span>,
        icon: ({ expanded }: { expanded?: boolean }) => inh.icon ? <BrandIcon name={inh.icon} /> : expanded ? <FolderOpenOutlined /> : <FolderOutlined />,
        children: [...subs, ...items.map(b => ({ key: b.id, title: <BookmarkTitle b={b} />, isLeaf: true }))]
      }
    }
    return rootGroups(groups).map(build).filter(Boolean) as TreeDataNode[]
  }, [bookmarks, groups, keyword])

  async function groupMenu (key: string, gid: string) {
    const g = get().bookmarkGroups.find(x => x.id === gid)!
    if (key === 'addSub') {
      const title = await promptText(t('newBookmarkGroup'))
      if (title) addBookmarkGroup(title, gid)
    } else if (key === 'rename') {
      const title = await promptText(t('rename'), g.title)
      if (title) editItem('bookmarkGroups', gid, { title })
    } else if (key === 'del') {
      Modal.confirm({ title: `${t('del')} ${g.title}?`, onOk: () => delBookmarkGroup(gid) })
    } else if (key === 'newBookmark') {
      openBookmarkForm('', gid)
    } else if (key === 'folderSettings') {
      openFolderSettings(gid)
    } else if (key === 'openAll') {
      // depth-first through subfolders; `seen` guards against cyclic folder data
      const { bookmarks: bms, bookmarkGroups } = get()
      const seen = new Set<string>()
      const open = (id: string) => {
        const f = bookmarkGroups.find(x => x.id === id)
        if (!f || seen.has(id)) return
        seen.add(id)
        f.bookmarkIds.forEach(bid => { const b = bms.find(x => x.id === bid); if (b) addTab(b) })
        f.bookmarkGroupIds?.forEach(open)
      }
      open(gid)
    }
  }

  function bookmarkMenu (key: string, b: Bookmark) {
    if (key === 'open') addTab(b)
    else if (key === 'edit') openBookmarkForm(b.id)
    else if (key === 'duplicate') saveBookmark({ ...b, id: uid(), title: (b.title || tabTitle(b)) + ' copy' }, groupOfBookmark(b.id)?.id)
    else if (key === 'del') Modal.confirm({ title: `${t('del')} ${tabTitle(b)}?`, onOk: () => delBookmark(b.id) })
  }

  // one context menu for the whole tree (a Dropdown per node made search and
  // expand re-render hundreds of popups); the right-clicked node picks its items
  const ctxGroup = ctxKey.startsWith('g:')
  const ctxItems: MenuProps['items'] = ctxGroup
    ? [
        { key: 'openAll', label: t('open') + ' all' },
        { key: 'newBookmark', label: t('newBookmark') },
        { key: 'addSub', label: t('newBookmarkGroup') },
        { key: 'folderSettings', label: t('folderSettings') },
        { key: 'rename', label: t('rename') },
        ...(ctxKey !== groupKey('default') ? [{ key: 'del', label: t('del'), danger: true }] : [])
      ]
    : [
        { key: 'open', label: t('connect') },
        { key: 'edit', label: t('edit') },
        { key: 'duplicate', label: t('duplicate') },
        { key: 'del', label: t('del'), danger: true }
      ]
  const onCtxMenu: MenuProps['onClick'] = ({ key: k, domEvent }) => {
    domEvent.stopPropagation()
    if (ctxGroup) groupMenu(k, ctxKey.slice(2))
    else {
      const b = get().bookmarks.find(x => x.id === ctxKey)
      if (b) bookmarkMenu(k, b)
    }
  }
  const titleRender = (node: TreeDataNode) => <span data-ctx={String(node.key)}>{node.title as React.ReactNode}</span>

  const allowDrop: TreeProps['allowDrop'] = ({ dragNode, dropNode, dropPosition }) => {
    const dragKey = String(dragNode.key)
    if (!dragKey.startsWith('g:')) return true
    const target = String(dropNode.key)
    return target.startsWith('g:') && !!moveBookmarkGroup(get().bookmarkGroups, dragKey.slice(2), target.slice(2), dropPosition)
  }

  // Folder bodies nest; gaps move folders beside their target.
  const onDrop: TreeProps['onDrop'] = async info => {
    const dragId = String(info.dragNode.key)
    const target = String(info.node.key)
    const position = info.dropPosition - Number(info.node.pos.split('-').pop())
    if (dragId.startsWith('g:')) {
      if (!target.startsWith('g:')) return
      const next = moveBookmarkGroup(get().bookmarkGroups, dragId.slice(2), target.slice(2), info.dropToGap ? position : 0)
      if (!next) return
      await replaceItems('bookmarkGroups', next)
      if (!info.dropToGap) setExpanded(keys => keys.includes(target) ? keys : [...keys, target])
      return
    }
    const from = groupOfBookmark(dragId)
    let toGroupId: string
    let index: number
    if (target.startsWith('g:')) {
      toGroupId = target.slice(2)
      index = 0
    } else {
      toGroupId = groupOfBookmark(target)!.id
      const ids = get().bookmarkGroups.find(g => g.id === toGroupId)!.bookmarkIds.filter(x => x !== dragId)
        index = ids.indexOf(target) + (position > 0 ? 1 : 0)
    }
    if (from) await editItem('bookmarkGroups', from.id, { bookmarkIds: from.bookmarkIds.filter(x => x !== dragId) })
    const to = get().bookmarkGroups.find(g => g.id === toGroupId)!
    const ids = to.bookmarkIds.filter(x => x !== dragId)
    ids.splice(index, 0, dragId)
    await editItem('bookmarkGroups', to.id, { bookmarkIds: ids })
  }

  const dbl = useStore(s => s.config.doubleClickToOpenBookmark)
  const pick = (key: string) => {
    const b = get().bookmarks.find(x => x.id === key)
    if (b) onClickBookmark(b)
  }

  return (
    <div className='bookmark-tree'>
      <Input ref={searchRef} className='panel-search' prefix={<SearchOutlined />} allowClear aria-label={t('search')} placeholder={t('search')} value={q} onChange={e => setQ(e.target.value)} />
      <Dropdown menu={{ items: ctxItems, onClick: onCtxMenu }} trigger={['contextMenu']}>
        <div
          className='bookmark-tree-body'
          onContextMenuCapture={e => {
            const key = (e.target as HTMLElement).closest('[data-ctx]')?.getAttribute('data-ctx')
            // empty space: no menu
            if (!key) { e.preventDefault(); e.stopPropagation(); return }
            setCtxKey(key)
          }}
        >
          <Tree
            blockNode
            showIcon
            draggable={{ icon: false }}
            allowDrop={allowDrop}
            treeData={treeData}
            // Include nested folders so matches are visible at every depth.
            expandedKeys={keyword ? groups.map(g => groupKey(g.id)) : expanded}
            onExpand={keys => { if (!keyword) setExpanded(keys) }}
            selectedKeys={selectedId ? [selectedId] : []}
            titleRender={titleRender}
            onDrop={onDrop}
            onSelect={(_, { node }) => {
              const key = String(node.key)
              if (key.startsWith('g:')) {
                const g = groups.find(x => groupKey(x.id) === key)
                if (g) onClickGroup?.(g)
                if (!keyword) setExpanded(keys => keys.includes(key) ? keys.filter(x => x !== key) : [...keys, key])
              } else if (!dbl) pick(key)
            }}
            onDoubleClick={(_, node) => { if (dbl) pick(String(node.key)) }}
          />
        </div>
      </Dropdown>
    </div>
  )
}

export { promptText }
