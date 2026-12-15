/**
 * The view of one terminal session (terminal/session.ts): the element xterm
 * draws into, plus what goes around it (prompts, search bar, context menu,
 * normal-buffer peek, file drops). Remounted (via `key`) to reconnect.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Dropdown, type MenuProps } from 'antd'
import {
  CheckSquareOutlined, CloseCircleOutlined, CloudDownloadOutlined, CloudUploadOutlined, CopyOutlined, PlayCircleFilled, ReloadOutlined, SaveOutlined, SearchOutlined, StopOutlined, SwitcherOutlined
} from '@ant-design/icons'
import '@xterm/xterm/css/xterm.css'
import { t } from '../../common/i18n'
import { shortcutLabel } from '../../common/shortcuts'
import { useStore } from '../../store'
import { currentTheme } from '../../store/data'
import { TerminalSession, type SessionView } from '../../terminal/session'
import { dropFiles } from './file-drop'
import { dragMime } from '../sftp/fs-utils'
import TermBackground from './term-background'
import SearchBar from './search-bar'
import InteractivePrompt from './interactive-prompt'
import type { Tab } from '../../types'

interface Props {
  tab: Tab
  visible: boolean
}

const noView: SessionView = { prompts: [], searchOpen: false, hasSelection: false, normalLines: [], recording: false }
const noSubscribe = () => () => {}

export default function TerminalView ({ tab, visible }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [session, setSession] = useState<TerminalSession | null>(null)
  const view = useSyncExternalStore(session?.subscribe ?? noSubscribe, () => session?.view ?? noView)
  const config = useStore(s => s.config)
  useStore(s => s.terminalThemes) // a custom theme may be edited live: the background follows it

  // one session per mount
  useEffect(() => {
    const s = new TerminalSession(tab, box.current!)
    setSession(s)
    return () => s.dispose()
  }, [])

  useEffect(() => { session?.setVisible(visible) }, [session, visible])

  const items: MenuProps['items'] = [
    { key: 'copy', icon: <CopyOutlined />, label: t('copy'), disabled: !view.hasSelection, extra: shortcutLabel('terminal_copy') },
    { key: 'paste', icon: <SwitcherOutlined />, label: t('paste'), extra: shortcutLabel('terminal_paste') },
    { key: 'pasteSelected', icon: <SwitcherOutlined />, label: t('pasteSelected'), disabled: !view.hasSelection, extra: shortcutLabel('terminal_pasteSelected') },
    { key: 'selectall', icon: <CheckSquareOutlined />, label: t('selectall') },
    { key: 'clear', icon: <ReloadOutlined />, label: t('clear'), extra: shortcutLabel('terminal_clear') },
    { key: 'search', icon: <SearchOutlined />, label: t('search'), extra: shortcutLabel('terminal_search') },
    { key: 'saveLog', icon: <SaveOutlined />, label: t('saveTerminalLogToFile') },
    view.recording
      ? { key: 'stopRecord', icon: <StopOutlined />, label: t('stopRecord') }
      : { key: 'record', icon: <PlayCircleFilled />, label: t('record') },
    ...(tab.type === 'serial'
      ? [
          { type: 'divider' as const },
          { key: 'xmodemSend', icon: <CloudUploadOutlined />, label: 'XMODEM Send' },
          { key: 'xmodemReceive', icon: <CloudDownloadOutlined />, label: 'XMODEM Receive' }
        ]
      : [])
  ]
  function onMenu ({ key }: { key: string }) {
    const s = session
    if (!s) return
    if (key === 'copy') s.copy()
    else if (key === 'paste') s.paste()
    else if (key === 'pasteSelected') s.pasteSelected()
    else if (key === 'selectall') s.selectAll()
    else if (key === 'search') s.openSearch()
    else if (key === 'clear') s.clear()
    else if (key === 'saveLog') s.saveLogAs()
    else if (key === 'record') s.record()
    else if (key === 'stopRecord') s.stopRecord()
    else if (key === 'xmodemSend' || key === 'xmodemReceive') s.transfer.xmodem(key === 'xmodemReceive')
    s.focus()
  }

  // right click: electerm's rightClickBehavior (legacy pasteWhenContextMenu = paste)
  const rightClick = config.pasteWhenContextMenu ? 'paste' : config.rightClickBehavior
  const termBox = (
    <div
      className='term-box'
      ref={box}
      onContextMenu={ev => {
        if (rightClick === 'paste') { ev.preventDefault(); session?.paste() }
      }}
    />
  )
  return (
    <div
      className='term-wrap'
      data-term-id={tab.id}
      style={{ background: currentTheme().themeConfig.background }}
      onDragOver={e => { if (e.dataTransfer.types.includes(dragMime)) e.preventDefault() }}
      onDrop={e => {
        const raw = e.dataTransfer.getData(dragMime)
        if (!raw) return
        const { from, paths } = JSON.parse(raw) as { from: string, paths: string[] }
        dropFiles(tab.id, paths, from === 'local')
      }}
    >
      <TermBackground tab={tab} />
      {view.normalLines.length > 0 && (
        <div className='terminal-normal-buffer'>
          <pre className='terminal-normal-buffer-body'>{view.normalLines.join('\n').trimEnd()}</pre>
          <div className='terminal-normal-buffer-footer'>
            <span>Normal buffer content</span>
            <CloseCircleOutlined className='pointer' onClick={() => session?.closeNormalBuffer()} />
          </div>
        </div>
      )}
      {view.prompts[0] && <InteractivePrompt key={view.prompts[0].id} ev={view.prompts[0]} onReply={r => session?.replyPrompt(view.prompts[0], r)} />}
      {view.searchOpen && session && <SearchBar session={session} onClose={() => session.closeSearch()} />}
      {rightClick === 'context'
        ? <Dropdown menu={{ items, onClick: onMenu }} trigger={['contextMenu']}>{termBox}</Dropdown>
        : termBox}
    </div>
  )
}
