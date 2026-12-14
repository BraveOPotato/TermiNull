/**
 * Split layout. Pane chrome (tab bars) and sessions are siblings on one CSS
 * grid; a session is placed in its pane via `grid-area`. Sessions are keyed by
 * tab id in one flat list, so moving a tab to another pane never remounts
 * (and never disconnects) its terminal.
 */
import { memo, useRef, useState } from 'react'
import { Button, Dropdown } from 'antd'
import { BookOutlined, CodeOutlined, DownOutlined, PlusOutlined, SwapOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { layoutAreas, layouts, paneCount } from '../../common/constants'
import { t } from '../../common/i18n'
import { get, set, useStore } from '../../store'
import { addTab, moveTabToBatch, tabTitle } from '../../store/tabs'
import TabsView from '../tabs/tabs'
import SessionView from '../session/session'
import { dividers, moveEdge } from './dividers'

// updateTab keeps every other tab object as is, so a cwd / status change on
// one tab re-renders only that tab's session and its own pane's strip
const Session = memo(SessionView)
type TabsProps = React.ComponentProps<typeof TabsView>
const Tabs = memo(TabsView, (a: TabsProps, b: TabsProps) =>
  a.batch === b.batch && a.activeId === b.activeId && a.showWindowControl === b.showWindowControl &&
  a.tabs.length === b.tabs.length && a.tabs.every((x, i) => x === b.tabs[i]))
/** every click in a pane lands here; skip the store write when it is already focused */
const focusBatch = (batch: number) => { if (get().currentBatch !== batch) set({ currentBatch: batch }) }

export default function Layout () {
  const layout = useStore(s => s.layout)
  const tabs = useStore(s => s.tabs)
  const activeTabIds = useStore(s => s.activeTabIds)
  const currentBatch = useStore(s => s.currentBatch)
  const n = paneCount(layout)
  // the pane whose tab bar reaches the window's top-right corner
  const firstRow = layouts[layout].grid.split('"')[1].split(' ')
  const topRight = layoutAreas.indexOf(firstRow[firstRow.length - 1])
  const grid = layouts[layout].grid.split('"').filter(s => s.trim()).map(r => r.trim().split(' '))
  // track sizes per layout, kept while switching back and forth in this session
  const [sizes, setSizes] = useState<Record<string, { cols: number[], rows: number[] }>>({})
  const cols = sizes[layout]?.cols || grid[0].map(() => 1)
  const rows = sizes[layout]?.rows || grid.map(() => 1)
  const box = useRef<HTMLDivElement>(null)
  const setEdge = (axis: 'col' | 'row', i: number, pct: number) => setSizes(s => ({
    ...s,
    [layout]: axis === 'col' ? { cols: moveEdge(cols, i, pct), rows } : { cols, rows: moveEdge(rows, i, pct) }
  }))
  function drag (axis: 'col' | 'row', i: number, ev: React.MouseEvent) {
    ev.preventDefault()
    const r = box.current!.getBoundingClientRect()
    const move = (e: MouseEvent) => setEdge(axis, i, axis === 'col' ? (e.clientX - r.left) / r.width * 100 : (e.clientY - r.top) / r.height * 100)
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div
      className='layout' ref={box}
      style={{ gridTemplateAreas: layouts[layout].grid, gridTemplateColumns: cols.map(x => x + 'fr').join(' '), gridTemplateRows: rows.map(x => x + 'fr').join(' ') }}
    >
      {dividers(grid, cols, rows).map(d => (
        <div
          key={d.axis + d.i}
          className={'layout-divider layout-divider-' + d.axis}
          role='separator' tabIndex={0} aria-label={t('resizePanes')}
          aria-orientation={d.axis === 'col' ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(d.at)}
          style={d.axis === 'col'
            ? { left: `${d.at}%`, top: `${d.from}%`, height: `${d.to - d.from}%` }
            : { top: `${d.at}%`, left: `${d.from}%`, width: `${d.to - d.from}%` }}
          onMouseDown={e => drag(d.axis, d.i, e)}
          onDoubleClick={() => setSizes(s => ({ ...s, [layout]: { cols: grid[0].map(() => 1), rows: grid.map(() => 1) } }))}
          onKeyDown={e => {
            const k: Record<string, number> = d.axis === 'col' ? { ArrowLeft: -2, ArrowRight: 2 } : { ArrowUp: -2, ArrowDown: 2 }
            const delta = k[e.key]
            if (delta) { e.preventDefault(); setEdge(d.axis, d.i, d.at + delta) }
          }}
        />
      ))}
      {Array.from({ length: n }, (_, batch) => {
        const own = tabs.filter(x => x.batch === batch)
        return (
          <div
            key={batch}
            className={classnames('layout-pane', { current: batch === currentBatch && n > 1 })}
            style={{ gridArea: layoutAreas[batch] }}
            onMouseDownCapture={() => focusBatch(batch)}
          >
            <Tabs batch={batch} tabs={own} activeId={activeTabIds[batch]} showWindowControl={batch === topRight} />
            {!own.length && (
              <div className='no-session'>
                <CodeOutlined className='no-session-icon' />
                <div className='no-session-title'>{t('noTabsInPane')}</div>
                <div className='no-session-actions'>
                  <Button type='primary' size='large' icon={<PlusOutlined />} onClick={() => addTab(undefined, batch)}>{t('newTerminal')}</Button>
                  <div className='no-session-secondary'>
                  {/* picking a bookmark then opens it in this pane */}
                  <Button icon={<BookOutlined />} onClick={() => set({ openedSideBar: 'bookmarks', currentBatch: batch })}>{t('openBookmarkHere')}</Button>
                  {tabs.length > 0 && (
                    <Dropdown trigger={['click']} menu={{ items: tabs.map(x => ({ key: x.id, label: `${x.tabCount}. ${tabTitle(x)}` })), onClick: ({ key }) => moveTabToBatch(key, batch) }}>
                      <Button icon={<SwapOutlined />}>{t('moveTabHere')} <DownOutlined className='btn-chevron' /></Button>
                    </Dropdown>
                  )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )
      })}
      {tabs.map(tab => {
        const visible = activeTabIds[tab.batch] === tab.id
        return (
          <div
            key={tab.id}
            className={classnames('layout-session', { hide: !visible, dim: n > 1 && tab.batch !== currentBatch })}
            style={{ gridArea: layoutAreas[tab.batch] }}
            onMouseDownCapture={() => focusBatch(tab.batch)}
          >
            <Session tab={tab} visible={visible} />
          </div>
        )
      })}
    </div>
  )
}
