/**
 * A tab's content: the session toolbar (electerm session-control.jsx) over
 * the terminal and the lazily-mounted file manager, either tabbed or side by
 * side (ssh/sftp split view). Both stay mounted once created, and the element
 * tree is the same in both modes, so toggling never reconnects.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, Popover, Tooltip } from 'antd'
import {
  ApartmentOutlined, CloseOutlined, DisconnectOutlined, EditOutlined, FullscreenOutlined, LogoutOutlined, MoreOutlined, AimOutlined, ReloadOutlined, SearchOutlined
} from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { closeTab, reloadTab, updateTab } from '../../store/tabs'
import TerminalView from '../terminal/terminal'
import { sessions } from '../../terminal/session'
import { unescapeText } from '../../terminal/keys'
import Sftp from '../sftp/sftp'
import WebSession from '../web/web-session'
import { HeartbeatIcon, SplitViewIcon } from '../common/icons'
import SessionMenu from './session-menu'
import { openBookmarkForm } from '../setting/open'
import TunnelControl from './tunnel-control'
import SerialControl from './serial-control'
import type { Pane, Tab } from '../../types'

/** Below this the split view falls back to tabs (electerm's minWithForSplit / minHeightForSplit). */
const minW = 640
const minH = 400

function useSize (ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const ob = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ob.observe(ref.current!)
    return () => ob.disconnect()
  }, [ref])
  return size
}

/** serial: send the close sequence (default ctrl+a k y, kills a GNU screen window), wait, close. */
async function exitGracefully (tab: Tab) {
  sessions.get(tab.id)?.input(unescapeText(tab.closeSequence || '\\x01ky'))
  const delay = Number(tab.closeSequenceDelay)
  await new Promise(resolve => setTimeout(resolve, Number.isFinite(delay) && delay >= 0 ? delay : 500))
  closeTab(tab.id)
}

export default function Session ({ tab, visible }: { tab: Tab, visible: boolean }) {
  if (tab.type === 'web') {
    return <div className={classnames('session-wrap', { hide: !visible })}><WebSession key={tab.reloadCount} tab={tab} /></div>
  }
  return <ConnSession tab={tab} visible={visible} />
}

function ConnSession ({ tab, visible }: { tab: Tab, visible: boolean }) {
  const body = useRef<HTMLDivElement>(null)
  const { w, h } = useSize(body)
  const splitDefault = useStore(s => s.config.sshSftpSplitView)
  const follow = useStore(s => tab.sftpPathFollowSsh ?? s.config.sftpPathFollowSsh)
  const [sftpMounted, setSftpMounted] = useState(false)
  const [splitPct, setSplitPct] = useState(50)
  const [menuOpen, setMenuOpen] = useState(false)
  const hasBookmark = useStore(s => !!tab.srcId && s.bookmarks.some(b => b.id === tab.srcId))

  const isSsh = tab.type === 'ssh'
  // ftp: a file manager only
  const filesOnly = tab.type === 'ftp'
  const sshLike = isSsh || tab.type === 'local'
  const hasFiles = filesOnly || tab.type === 'local' || (isSsh && tab.enableSftp !== false)
  const canSplit = hasFiles && !filesOnly && (w > minW || h > minH)
  const split = canSplit && (tab.sshSftpSplitView ?? splitDefault)
  const dir = w / h > minW / minH ? 'lr' : 'tb'
  const pane = filesOnly ? 'fileManager' : hasFiles ? tab.pane : 'terminal'
  if ((pane === 'fileManager' || split) && !sftpMounted) setSftpMounted(true)
  const termShown = split || pane === 'terminal'
  // remote file views need a live connection
  const offline = tab.status === 'error' && tab.type !== 'local'

  const panes: [Pane, string][] = filesOnly
    ? [['fileManager', 'ftp']]
    : [
        ['terminal', isSsh ? 'ssh' : tab.type === 'local' ? 'terminal' : tab.type],
        ...(hasFiles ? [['fileManager', isSsh ? 'sftp' : 'fileManager'] as [Pane, string]] : [])
      ]

  function dragSplit (ev: React.MouseEvent) {
    const r = body.current!.getBoundingClientRect()
    const move = (e: MouseEvent) => {
      const pct = dir === 'lr' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height
      setSplitPct(Math.min(85, Math.max(15, pct * 100)))
    }
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    ev.preventDefault()
  }

  // icon toggles; while on, a toggle also shows its short name so the state can't be missed
  const toggle = (title: string, active: boolean, icon: React.ReactNode, onClick: () => void, cls: string, label?: string) => (
    <Tooltip title={t(title)}>
      <span className={classnames('sess-icon pointer', cls, { active, 'sess-icon-labeled': label && active })} role='button' tabIndex={0} aria-pressed={active} aria-label={t(title)} onClick={onClick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}>{icon}{label && active && <span className='sess-icon-label'>{t(label)}</span>}</span>
    </Tooltip>
  )
  const basis = (first: boolean) => split ? { flexBasis: `${first ? splitPct : 100 - splitPct}%` } : undefined

  return (
    <div className={classnames('session-wrap', { hide: !visible })}>
      <div className='session-control'>
        <div className='session-control-left'>
          <div className='term-sftp-tabs' role='tablist'>
            {/* split view shows both panes; picking one returns to tabbed view */}
            {panes.map(([p, label]) => (
              <button
                type='button' role='tab' aria-selected={!split && pane === p} key={p}
                className={classnames('type-tab', { active: !split && pane === p, unavailable: offline && p === 'fileManager' && !filesOnly })}
                aria-disabled={offline && p === 'fileManager' && !filesOnly}
                title={offline && p === 'fileManager' && !filesOnly ? t('availableAfterReconnect') : undefined}
                onClick={() => { if (offline && p === 'fileManager' && !filesOnly) return; updateTab(tab.id, { pane: p, ...(split ? { sshSftpSplitView: false } : {}) }) }}
              >
                <span className='type-tab-txt'>{t(label)}<span className='type-tab-line' /></span>
              </button>
            ))}
          </div>
          {hasFiles && !filesOnly && toggle(offline ? 'availableAfterReconnect' : 'sftpPathFollowSsh', follow, <AimOutlined />, () => { if (!offline) updateTab(tab.id, { sftpPathFollowSsh: !follow }) }, 'sftp-follow-ssh-icon' + (offline ? ' unavailable' : ''), 'followPathShort')}
          {canSplit && toggle(offline ? 'availableAfterReconnect' : 'splitTermFiles', split, <SplitViewIcon />, () => { if (!offline) updateTab(tab.id, { sshSftpSplitView: !split }) }, 'split-view-toggle' + (offline ? ' unavailable' : ''), 'terminalPlusFiles')}
          {sshLike && !!tab.keepaliveEnabled && toggle(offline ? 'availableAfterReconnect' : 'keepalive', !!tab.keepaliveEnabled, <HeartbeatIcon />, () => { if (!offline) updateTab(tab.id, { keepaliveEnabled: !tab.keepaliveEnabled }) }, 'keepalive-icon' + (offline ? ' unavailable' : ''), 'keepaliveShort')}
          {sshLike && !!tab.broadcastInput && toggle(offline ? 'availableAfterReconnect' : 'broadcastInput', !!tab.broadcastInput, <ApartmentOutlined />, () => { if (!offline) updateTab(tab.id, { broadcastInput: !tab.broadcastInput }) }, 'broadcast-icon' + (offline ? ' unavailable' : ''), 'broadcastShort')}
          {termShown && (
            <Popover content={<SessionMenu tab={tab} extra={<>
              {/* labeled here rather than as a bare icon next to the file list's refresh */}
              <Button className='session-restart' size='small' icon={<ReloadOutlined />} onClick={() => { setMenuOpen(false); reloadTab(tab.id) }}>{t('restartSession')}</Button>
              {hasFiles && !filesOnly && <div className='session-setting'><Checkbox checked={follow} onChange={() => updateTab(tab.id, { sftpPathFollowSsh: !follow })}>{t('sftpPathFollowSsh')}</Checkbox></div>}
              {sshLike && <div className='session-setting'><Checkbox checked={!!tab.keepaliveEnabled} onChange={() => updateTab(tab.id, { keepaliveEnabled: !tab.keepaliveEnabled })}>{t('keepalive')}</Checkbox></div>}
              {sshLike && <div className='session-setting session-setting-last-toggle'><Checkbox checked={!!tab.broadcastInput} onChange={() => updateTab(tab.id, { broadcastInput: !tab.broadcastInput })}>{t('broadcastInput')}</Checkbox></div>}
            </>} />} trigger='click' placement='bottomLeft' open={visible && menuOpen} onOpenChange={setMenuOpen}>
              <button type='button' className='sess-icon pointer session-more-toggle' title={t('sessionOptions')} aria-label={t('sessionOptions')}><MoreOutlined /></button>
            </Popover>
          )}
          {tab.type === 'serial' && tab.status === 'success' && <SerialControl key={tab.reloadCount} tabId={tab.id} />}
          {tab.type === 'serial' && toggle('exitGracefully', false, <LogoutOutlined />, () => exitGracefully(tab), 'exit-gracefully-icon')}
          {isSsh && tab.status === 'success' && <TunnelControl key={tab.reloadCount} tabId={tab.id} />}
        </div>
        <div className='session-icons'>
          {termShown && tab.status !== 'error' && (
            <Tooltip title={t('search')}>
              <button type='button' className='sess-icon sess-btn' aria-label={t('search')} onClick={() => sessions.get(tab.id)?.openSearch()}><SearchOutlined /></button>
            </Tooltip>
          )}
          <Tooltip title={t('fullscreen')}>
            <button type='button' className='sess-icon sess-btn' aria-label={t('fullscreen')} onClick={() => set({ fullscreen: true })}><FullscreenOutlined /></button>
          </Tooltip>
        </div>
      </div>
      {tab.status === 'error' && tab.type !== 'local' && (
        <div className={classnames('session-error-bar', { 'session-error-card': tab.neverConnected })} role='alert'>
          <DisconnectOutlined className='session-error-icon' />
          <span className='session-error-text' title={tab.error}>
            <span className='session-error-title'>
              <b>{(tab.error || t('disconnected')).replace(/\s*\(os error \d+\)$/, '')}</b>
              {tab.host && <span className='session-error-target'>{(tab.username ? tab.username + '@' : '') + tab.host + (tab.port ? ':' + tab.port : '')}</span>}
            </span>
            <span className='session-error-hint'>
              {/refused|timed? ?out|resolve|unreachable|no route/i.test(tab.error || '') && t('checkHostPort') + ' '}
              {/* show the key as a key cap; falls back to plain text when a locale words it differently */}
              {(([a, b]) => b === undefined ? a : <>{a}<kbd>Enter</kbd>{b}</>)(t('pressEnterToReconnect').split('Enter'))}.
            </span>
          </span>
          <span className='session-error-actions'>
          <Button size='small' type='primary' icon={<ReloadOutlined />} onClick={() => reloadTab(tab.id)}>{t('reconnect')}</Button>
          {hasBookmark && <Button size='small' icon={<EditOutlined />} onClick={() => openBookmarkForm(tab.srcId)}>{t('editConnection')}</Button>}
          <Button size='small' icon={<CloseOutlined />} onClick={() => closeTab(tab.id)}>{t('closeTab')}</Button>
          </span>
        </div>
      )}
      <div className={classnames('session-body', split && 'split split-' + dir)} ref={body}>
        <div className={classnames('session-pane', { hide: !termShown })} style={basis(true)}>
          {!filesOnly && <TerminalView key={tab.reloadCount} tab={tab} visible={visible && termShown} />}
        </div>
        {split && (
          <div
            className='split-handle' role='separator' tabIndex={0} aria-label={t('resizePanes')}
            aria-orientation={dir === 'lr' ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(splitPct)} aria-valuemin={15} aria-valuemax={85}
            onMouseDown={dragSplit}
            onKeyDown={e => {
              const d = { ArrowLeft: -5, ArrowUp: -5, ArrowRight: 5, ArrowDown: 5 }[e.key]
              if (d) { e.preventDefault(); setSplitPct(p => Math.min(85, Math.max(15, p + d))) }
            }}
          />
        )}
        {sftpMounted && (
          <div className={classnames('session-pane', { hide: !split && pane !== 'fileManager' })} style={basis(false)}>
            <Sftp key={tab.reloadCount} tab={tab} />
          </div>
        )}
      </div>
    </div>
  )
}
