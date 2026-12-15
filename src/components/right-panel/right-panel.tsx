/**
 * Right side panel (electerm side-panel-r): an overlay above the footer, or,
 * pinned, a dock the main area makes room for. Holds the terminal info.
 */
import { Activity, useEffect, useRef } from 'react'
import { BarChartOutlined, CloseOutlined, HistoryOutlined, PushpinOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { tabTitle } from '../../store/tabs'
import TerminalInfo, { activeTab } from '../remote-monitor/terminal-info'
import { CmdHistoryContent } from '../footer/cmd-history'
import { Panel as QuickCommandsPanel } from '../quick-commands/quick-commands'

const noop = () => {}

function Title () {
  const which = useStore(s => s.rightPanelTab)
  const tab = useStore(activeTab)
  if (which === 'cmdHistory') return <><HistoryOutlined className='mg1r' />{t('cmdHistory')}</>
  if (which === 'quickCommands') return <><ThunderboltOutlined className='mg1r' />{t('quickCommands')}</>
  return (
    <span className='right-panel-heading'>
      <span><BarChartOutlined className='mg1r' />{t('sessionInfo')}</span>
      {tab && <span className='right-panel-subtitle'>{tabTitle(tab)}</span>}
    </span>
  )
}

function Content () {
  const which = useStore(s => s.rightPanelTab)
  if (which === 'cmdHistory') return <CmdHistoryContent inline />
  if (which === 'quickCommands') return <QuickCommandsPanel inline pinned setPinned={noop} close={noop} />
  return <TerminalInfo />
}

export default function RightPanel () {
  const visible = useStore(s => s.rightPanelVisible)
  const pinned = useStore(s => s.rightPanelPinned)
  const width = useStore(s => s.rightPanelWidth)
  const ref = useRef<HTMLDivElement>(null)

  // Esc closes it, but not from the terminal: vim & co need their Esc
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.key !== 'Escape' || el?.closest?.('.term-wrap, .ant-modal-wrap')) return
      set({ rightPanelVisible: false })
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [visible])

  function drag (e: React.MouseEvent) {
    e.preventDefault()
    const x0 = e.clientX
    let w = width
    const move = (ev: MouseEvent) => {
      w = Math.min(1000, Math.max(300, width + x0 - ev.clientX))
      ref.current!.style.width = w + 'px'
      ref.current!.closest<HTMLElement>('.app')?.style.setProperty('--right-panel-width', w + 'px')
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      localStorage.setItem('right-sidebar-width', String(w))
      set({ rightPanelWidth: w })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  function togglePin () {
    localStorage.setItem('right-panel-pinned', String(!pinned))
    set({ rightPanelPinned: !pinned })
  }

  // hidden = pre-rendered at idle priority and kept, with effects (monitor polling) off:
  // opening only reveals it instead of mounting the whole panel
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <div ref={ref} className={'right-side-panel' + (pinned ? ' right-side-panel-pinned' : '')} style={{ width }}>
        <div className='right-side-panel-drag' onMouseDown={drag} />
        <div className='right-panel-title'>
          <span className='right-panel-title-text'><Title /></span>
          <PushpinOutlined className={'right-side-panel-controls' + (pinned ? ' pinned' : '')} role='button' tabIndex={0} title={t('pin')} onClick={togglePin} />
          <CloseOutlined className='right-side-panel-controls' role='button' tabIndex={0} title={t('close')} onClick={() => set({ rightPanelVisible: false })} />
        </div>
        <div className='right-side-panel-content'>
          <Content />
        </div>
      </div>
    </Activity>
  )
}
