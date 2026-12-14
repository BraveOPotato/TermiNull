/**
 * Far-left icon bar + the slide-out bookmarks / history panel.
 * Icons and order follow electerm's `leftSideBarIcons` config.
 */
import { useRef, useState } from 'react'
import { Badge, Popover, Tooltip } from 'antd'
import {
  BgColorsOutlined, BookOutlined, HistoryOutlined, PlusCircleOutlined,
  SettingOutlined, SwapOutlined, LinkOutlined
} from '@ant-design/icons'
import classnames from 'classnames'
import terminullLogo from '../../assets/terminull-tn-monogram.svg'
import { t } from '../../common/i18n'
import { get, set, useStore } from '../../store'
import { closeSetting, openSetting } from '../setting/open'
import type { SettingTab } from '../../store'
import { QuickConnectInput } from '../tabs/quick-connect'
import BookmarkPanel from './bookmark-panel'
import HistoryPanel from './history-panel'
import TransferList from './transfer-list'
import About from './about'
import KeepAlive from '../common/keep-alive'

function Icon ({ title, active, onClick, children }: { title: string, active?: boolean, onClick?: () => void, children: React.ReactNode }) {
  return (
    <Tooltip title={title} placement='right'>
      <button type='button' className={classnames('control-icon-wrap', { active })} aria-label={title} aria-pressed={active} onClick={onClick}>{children}</button>
    </Tooltip>
  )
}

// over the settings modal, a panel icon leaves settings for the terminals with that panel open
const togglePanel = (p: 'bookmarks' | 'history') => {
  const { setting, openedSideBar } = get()
  if (setting.open) set({ setting: { ...setting, open: false }, openedSideBar: p })
  else set({ openedSideBar: openedSideBar === p ? '' : p })
}
// clicking the icon of the settings tab already on screen closes the modal
const toggleSetting = (tab: SettingTab) => {
  const { open, tab: cur } = get().setting
  if (open && cur === tab) closeSetting()
  else openSetting(tab)
}

export default function Sidebar ({ width, minWidth, maxWidth, onResize }: {
  width: number
  minWidth: number
  maxWidth: number
  onResize: (width: number, commit?: boolean) => void
}) {
  const opened = useStore(s => s.openedSideBar)
  const pinned = useStore(s => s.sideBarPinned)
  const setting = useStore(s => s.setting)
  const icons = useStore(s => s.config.leftSideBarIcons) as string[]
  const running = useStore(s => s.transfers.filter(x => x.status === 'running' || x.status === 'pending').length)
  const hasTransfers = useStore(s => s.transfers.length > 0 || s.transferHistory.length > 0)
  const transferOpen = useStore(s => s.transferListOpen)

  const [quickConnectVisible, setQuickConnectVisible] = useState(false)
  const drag = useRef<{ pointerId: number, startX: number, startWidth: number, lastWidth: number | null } | null>(null)

  function startResize (e: React.PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startWidth: width, lastWidth: null }
  }

  function moveResize (e: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || e.pointerId !== start.pointerId || (start.lastWidth === null && e.clientX === start.startX)) return
    start.lastWidth = start.startWidth + e.clientX - start.startX
    onResize(start.lastWidth)
  }

  function finishResize (e: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || e.pointerId !== start.pointerId) return
    drag.current = null
    if (start.lastWidth !== null) onResize(start.lastWidth, true)
  }

  // Panels stay open until their icon or close control is clicked.
  const registry: Record<string, React.ReactNode> = {
    newBookmark: (
      <Icon key='newBookmark' title={t('newBookmark')} active={setting.open && setting.tab === 'bookmarks'} onClick={() => toggleSetting('bookmarks')}>
        <PlusCircleOutlined className='font20 control-icon' />
      </Icon>
    ),
    bookmarks: (
      <Icon key='bookmarks' title={t('bookmarks')} active={opened === 'bookmarks'} onClick={() => togglePanel('bookmarks')}>
        <BookOutlined className='font20 control-icon' />
      </Icon>
    ),
    quickConnect: (
      <Popover key='quickConnect' trigger='click' placement='right' afterOpenChange={setQuickConnectVisible} content={<QuickConnectInput active={quickConnectVisible} />}>
        <button type='button' className='control-icon-wrap' title={t('quickConnect')} aria-label={t('quickConnect')}><LinkOutlined className='font20 control-icon' /></button>
      </Popover>
    ),
    terminalThemes: (
      <Icon key='terminalThemes' title={t('terminalThemes')} active={setting.open && setting.tab === 'terminalThemes'} onClick={() => toggleSetting('terminalThemes')}>
        <BgColorsOutlined className='font20 control-icon' />
      </Icon>
    ),
    setting: (
      <Icon key='setting' title={t('setting')} active={setting.open && setting.tab === 'setting'} onClick={() => toggleSetting('setting')}>
        <SettingOutlined className='font20 control-icon' />
      </Icon>
    )
  }

  return (
    <div className={classnames('sidebar', { pinned: pinned && opened })}>
      <div className='sidebar-bar'>
        {icons.map(id => registry[id])}
        <Icon title={t('history')} active={opened === 'history'} onClick={() => togglePanel('history')}>
          <HistoryOutlined className='font20 control-icon' />
        </Icon>
        {hasTransfers && (
          <Icon title={t('transfer')} active={transferOpen} onClick={() => set({ transferListOpen: !transferOpen })}>
            <Badge count={running} size='small' offset={[4, -2]}>
              <SwapOutlined className='font20 control-icon' />
            </Badge>
          </Icon>
        )}
        <div className='sidebar-bottom'>
          <About>
            <button type='button' className='control-icon-wrap' aria-label={t('about')} title={t('about')}>
              <img className='sidebar-app-logo' src={terminullLogo} width={24} height={24} alt='' draggable={false} />
            </button>
          </About>
        </div>
      </div>
      {/* kept mounted: reopening a panel only reveals it */}
      <KeepAlive show={!!opened} offscreen className='sidebar-panel'>
        <KeepAlive show={opened === 'bookmarks'} className='sidebar-panel-slot'><BookmarkPanel /></KeepAlive>
        <KeepAlive show={opened === 'history'} className='sidebar-panel-slot'><HistoryPanel /></KeepAlive>
        {opened && (
          <div
            className='sidebar-panel-drag' role='separator' tabIndex={0}
            aria-label={t('resizeSidebar')} aria-orientation='vertical'
            aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width}
            onPointerDown={startResize} onPointerMove={moveResize} onLostPointerCapture={finishResize}
            onKeyDown={e => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              onResize(width + (e.key === 'ArrowLeft' ? -16 : 16), true)
            }}
          />
        )}
      </KeepAlive>
      {transferOpen && <TransferList />}
    </div>
  )
}
