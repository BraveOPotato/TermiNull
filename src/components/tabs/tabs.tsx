/** Tab bar of one layout pane. The top-right pane also hosts window controls. */
import { memo, useEffect, useRef, useState } from 'react'
import { Dropdown, Input, message, type MenuProps } from 'antd'
import { CloseCircleFilled, CloseOutlined, DownOutlined, PlusOutlined, PushpinFilled } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { noColor, paneCount } from '../../common/constants'
import { useStore } from '../../store'
import {
  activate, addTab, cloneToNextLayout, closeOtherTabs, closeTab, closeTabsRight, duplicateTab,
  moveTab, moveTabToBatch, pinTab, reloadAll, reloadTab, tabTitle, updateTab
} from '../../store/tabs'
import { openBookmarkForm } from '../setting/open'
import QuickConnect from './quick-connect'
import LayoutMenu from './layout-menu'
import WindowControl from './window-control'
import type { Tab } from '../../types'

const dragMime = 'application/x-terminull-tab'

/** Black or white text, whichever reads on `color` (#rgb / #rrggbb). */
function contrast (color: string) {
  const h = color.replace('#', '')
  const [r, g, b] = (h.length === 3 ? h.split('').map(c => c + c) : h.match(/../g) || []).map(x => parseInt(x, 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#000' : '#fff'
}

const TabItem = memo(function TabItem ({ tab, active, last }: { tab: Tab, active: boolean, last: boolean }) {
  const [editing, setEditing] = useState(false)
  const [drop, setDrop] = useState<'' | 'before' | 'after'>('')
  const layout = useStore(s => s.layout)
  const { disableTabIndex, switchTabOnHover } = useStore(s => s.config)
  const hasBookmark = useStore(s => s.bookmarks.some(b => b.id === tab.srcId))
  const title = tabTitle(tab)
  // tabs keep a readable min width and the strip scrolls; keep the active one in view
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => { if (active) el.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
  // electerm's stock #0088cc counts as no color: the badge then follows the theme (app.css)
  const color = tab.color && tab.color !== noColor ? tab.color : ''

  const items: MenuProps['items'] = [
    { key: 'close', label: t('close') },
    { key: 'closeOther', label: t('closeOtherTabs') },
    ...(last ? [] : [{ key: 'closeRight', label: t('closeTabRight') }]),
    { key: 'newTab', label: t('newTab') },
    { key: 'duplicate', label: t('duplicate') },
    ...(tab.type === 'ssh' && tab.status === 'success' && tab.enableSsh !== false ? [{ key: 'sameConnection', label: t('newTabOnSameConnection') }] : []),
    { key: 'clone', label: t('cloneToNextLayout') },
    { key: 'rename', label: t('rename') },
    ...(hasBookmark ? [{ key: 'edit', label: t('edit') + ' ' + t('bookmarks') }] : []),
    { key: 'pin', label: t(tab.isPinned ? 'unpin' : 'pin') },
    { key: 'reload', label: t('reload') },
    { key: 'reloadAll', label: t('reloadAll') },
    ...(paneCount(layout) > 1
      ? [{
          key: 'move',
          label: t('moveToPane'),
          children: Array.from({ length: paneCount(layout) }, (_, i) => ({ key: 'move-' + i, label: String(i + 1), disabled: i === tab.batch }))
        }]
      : [])
  ]
  function onMenu ({ key }: { key: string }) {
    if (key === 'close') closeTab(tab.id)
    else if (key === 'closeOther') closeOtherTabs(tab.id)
    else if (key === 'closeRight') closeTabsRight(tab.id)
    else if (key === 'duplicate') duplicateTab(tab.id)
    else if (key === 'sameConnection') duplicateTab(tab.id, true)
    else if (key === 'newTab') addTab(undefined, tab.batch)
    else if (key === 'clone') cloneToNextLayout(tab.id)
    else if (key === 'edit') openBookmarkForm(tab.srcId)
    else if (key === 'pin') pinTab(tab.id, !tab.isPinned)
    else if (key === 'reload') reloadTab(tab.id)
    else if (key === 'reloadAll') reloadAll()
    else if (key === 'rename') setEditing(true)
    else if (key.startsWith('move-')) moveTabToBatch(tab.id, Number(key.slice(5)))
  }

  return (
    <Dropdown menu={{ items, onClick: onMenu }} trigger={['contextMenu']}>
      <div
        ref={el}
        className={classnames('tab', `tab-${tab.status}`, { active, ['drop-' + drop]: drop })}
        draggable={!editing}
        onDragStart={e => e.dataTransfer.setData(dragMime, tab.id)}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes(dragMime)) return
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          setDrop(e.clientX < r.left + r.width / 2 ? 'before' : 'after')
        }}
        onDragLeave={() => setDrop('')}
        onDrop={e => {
          const id = e.dataTransfer.getData(dragMime)
          setDrop('')
          if (id) moveTab(id, tab.id, drop === 'after')
        }}
        onClick={() => activate(tab.id)}
        onMouseEnter={switchTabOnHover ? () => activate(tab.id) : undefined}
        onDoubleClick={() => setEditing(true)}
        onAuxClick={e => { if (e.button === 1) closeTab(tab.id) }}
        title={`${title}\n${t(tab.status === 'error' ? 'disconnected' : tab.status === 'success' ? 'connected' : 'connecting')}`}
        aria-label={`${title}, ${t(tab.status === 'error' ? 'disconnected' : tab.status === 'success' ? 'connected' : 'connecting')}`}
        role='tab' aria-selected={active} tabIndex={active ? 0 : -1}
        onKeyDown={e => {
          if (e.target !== e.currentTarget || editing) return
          // arrow keys walk the tab strip (roving tabindex), Delete closes
          const sib = (e.key === 'ArrowRight' ? e.currentTarget.nextElementSibling : e.key === 'ArrowLeft' ? e.currentTarget.previousElementSibling : null) as HTMLElement | null
          if (sib?.classList.contains('tab')) { e.preventDefault(); sib.focus(); sib.click() }
          if (e.key === 'Delete') closeTab(tab.id)
        }}
      >
        {tab.status === 'error' ? <CloseCircleFilled className='tab-status-error' aria-hidden /> : <span className='tab-status' />}
        {editing
          ? (
            <Input
              size='small'
              autoFocus
              defaultValue={tab.title || ''}
              onBlur={e => {
                if (!e.target.value && !tab.host) return message.warning(t('titleEmptyWarn'))
                updateTab(tab.id, { title: e.target.value })
                setEditing(false)
              }}
              onPressEnter={e => (e.target as HTMLInputElement).blur()}
            />
            )
          : (
            <span className='tab-title'>
              {!disableTabIndex && <span className={classnames('tab-count', { 'tab-count-colored': color })} style={color ? { background: color, color: contrast(color) } : undefined}>{tab.tabCount}</span>}
              {tab.isPinned && <PushpinFilled className='tab-pin' />}
              {/* bookmark name stays readable; the endpoint after it truncates first */}
              {tab.title && title.startsWith(tab.title + ' - ')
                ? <span className='tab-title-text tab-title-split'><span className='tab-title-main'>{tab.title}</span><span className='tab-title-sub'>{title.slice(tab.title.length).replace(/^ - [^@\s]+@/, ' - ')}</span></span>
                : <span className='tab-title-text'>{title}</span>}
            </span>
            )}
        <button type='button' className='tab-close' title={t('close')} aria-label={`${t('close')} ${title}`} onClick={e => { e.stopPropagation(); closeTab(tab.id) }}><CloseOutlined /></button>
      </div>
    </Dropdown>
  )
})

export default function Tabs ({ batch, tabs, activeId, showWindowControl }: {
  batch: number
  tabs: Tab[]
  activeId: string
  showWindowControl: boolean
}) {
  const useSystemTitleBar = useStore(s => s.config.useSystemTitleBar)
  // a tab chooser appears once the strip overflows and scrolls
  const inner = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => {
    const el = inner.current!
    const check = () => setOverflow(el.scrollWidth > el.clientWidth + 1)
    const ob = new ResizeObserver(check)
    ob.observe(el)
    for (const c of el.children) ob.observe(c)
    check()
    return () => ob.disconnect()
  }, [tabs.length])
  const addItems: MenuProps['items'] = [
    { key: 'local', label: t('newTab') },
    { key: 'bookmark', label: t('newBookmark') }
  ]
  return (
    <div
      className='tabs' data-tauri-drag-region
      // dropping a tab on the bar's empty part moves it to this pane
      onDragOver={e => { if (e.dataTransfer.types.includes(dragMime)) e.preventDefault() }}
      onDrop={e => {
        const id = e.dataTransfer.getData(dragMime)
        if (id && !(e.target as HTMLElement).closest('.tab')) moveTabToBatch(id, batch)
      }}
    >
      <div className='tabs-inner' role='tablist' data-tauri-drag-region ref={inner}>
        {[...tabs.filter(x => x.isPinned), ...tabs.filter(x => !x.isPinned)].map((tab, i) => (
          <TabItem key={tab.id} tab={tab} active={tab.id === activeId} last={i === tabs.length - 1} />
        ))}
      </div>
      {/* every pane's strip keeps its "+", so an empty pane still reads as a pane */}
      {<Dropdown menu={{ items: addItems, onClick: ({ key }) => key === 'local' ? addTab(undefined, batch) : openBookmarkForm() }}>
        <button type='button' className='tabs-add-btn pointer' title={t('newTabInPane')} aria-label={t('newTabInPane')} onClick={() => addTab(undefined, batch)}>
          <PlusOutlined />
        </button>
      </Dropdown>}
      {overflow && (
        <Dropdown trigger={['click']} menu={{ items: tabs.map(x => ({ key: x.id, label: <span className={`tab-all-item tab-${x.status}`}><span className='tab-status' /> {x.title || tabTitle(x)}{x.title && tabTitle(x) !== x.title && <span className='tab-all-sub'>{tabTitle(x).slice(x.title.length + 3)}</span>}</span> })), selectedKeys: [activeId], onClick: ({ key }) => activate(key) }}>
          <button type='button' className='tabs-add-btn tabs-all-btn pointer' title={t('allTabs')} aria-label={t('allTabs')}><DownOutlined /></button>
        </Dropdown>
      )}
      <div className='tabs-spacer' data-tauri-drag-region />
      {showWindowControl && (
        <div className='tabs-extra'>
          <QuickConnect />
          <LayoutMenu />
        </div>
      )}
      {showWindowControl && !useSystemTitleBar && <WindowControl />}
    </div>
  )
}
