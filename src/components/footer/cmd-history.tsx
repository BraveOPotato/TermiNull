/** Footer popover of the commands the shells ran (electerm footer/cmd-history.jsx). */
import { useState } from 'react'
import { Button, Dropdown, Empty, Input, Popover, Switch } from 'antd'
import {
  CodeOutlined, CopyOutlined, DeleteOutlined, FieldTimeOutlined, MoreOutlined, PlusOutlined, UnorderedListOutlined,
  VerticalAlignBottomOutlined, VerticalLeftOutlined
} from '@ant-design/icons'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { useStore } from '../../store'
import { addItem } from '../../store/data'
import { addCmdHistory, clearCmdHistory, deleteCmdHistory, runCmdFromHistory, runInTerminals } from '../../store/commands'
import MultiTabRun from './multi-tab-run'
import { dock, toggleRightPanel } from '../../store/right-panel'

const sortKey = 'terminull-cmd-history-sort-by-frequency'

/** the list; `inline` = docked in the right panel, else the footer popover (`close` hides it) */
export function CmdHistoryContent ({ inline = false, close = () => {} }: { inline?: boolean, close?: () => void }) {
  const history = useStore(s => s.terminalCommandHistory)
  const setOpen = (v: false) => { if (!v) close() }
  const [keyword, setKeyword] = useState('')
  const [multiTabCmd, setMultiTabCmd] = useState('')
  const [byFreq, setByFreq] = useState(() => localStorage.getItem(sortKey) === 'true')

  const k = keyword.toLowerCase()
  const list = history.slice().reverse().filter(x => x.cmd.toLowerCase().includes(k))
  if (byFreq) list.sort((a, b) => b.count - a.count)

  function onMenu (key: string, cmd: string) {
    if (key === 'delete') deleteCmdHistory(cmd)
    else if (key === 'quickCommand') addItem('quickCommands', { id: uid(), name: cmd, commands: [{ id: uid(), command: cmd, delay: 100 }] })
    else if (key === 'multiTab') {
      setOpen(false)
      setMultiTabCmd(cmd)
    }
  }
  const menu = [
    { key: 'delete', icon: <DeleteOutlined />, label: t('del'), danger: true },
    { key: 'quickCommand', icon: <PlusOutlined />, label: t('addQuickCommands') },
    { key: 'multiTab', icon: <CodeOutlined />, label: t('runInAllTerminals') }
  ]

  const content = (
    <div className={'cmd-history-content' + (inline ? ' cmd-history-inline' : '')}>
      <div className='cmd-history-search'>
        <Input autoFocus={!inline} allowClear placeholder={t('search')} value={keyword} onChange={e => setKeyword(e.target.value)} />
        {inline
          ? <VerticalAlignBottomOutlined className='pointer' title={t('moveToFooter')} onClick={() => dock('cmdHistory', false)} />
          : <VerticalLeftOutlined className='pointer' title={t('moveToRightPanel')} onClick={() => { close(); dock('cmdHistory', true) }} />}
      </div>
      {history.length > 0 && (
        <div className='cmd-history-header'>
          <span><Switch size='small' checked={byFreq} onChange={v => { setByFreq(v); localStorage.setItem(sortKey, String(v)) }} /> {t('sortByFrequency')}</span>
          <UnorderedListOutlined className='pointer' title={t('clear')} onClick={clearCmdHistory} />
        </div>
      )}
      <div className='cmd-history-list'>
        {list.length
          ? list.map(x => (
            <div key={x.id} className='cmd-history-item pointer' onClick={() => { setOpen(false); runCmdFromHistory(x.cmd) }}>
              <span className='cmd-history-item-text' title={x.cmd}>{x.cmd}</span>
              <span className='cmd-history-item-count'>{x.count}</span>
              <Button type='text' size='small' icon={<CopyOutlined />} onClick={e => { e.stopPropagation(); writeText(x.cmd) }} />
              <span onClick={e => e.stopPropagation()}>
                <Dropdown menu={{ items: menu, onClick: ({ key }) => onMenu(key, x.cmd) }} trigger={['click']}>
                  <Button type='text' size='small' icon={<MoreOutlined />} />
                </Dropdown>
              </span>
            </div>
          ))
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      </div>
    </div>
  )
  return (
    <>
      {content}
      {multiTabCmd && (
        <MultiTabRun
          preview={multiTabCmd} onClose={() => setMultiTabCmd('')}
          onRun={ids => { runInTerminals(multiTabCmd, ids); addCmdHistory(multiTabCmd) }}
        />
      )}
    </>
  )
}

export default function CmdHistory () {
  const [open, setOpen] = useState(false)
  const docked = useStore(s => s.cmdHistoryInRightPanel)
  const active = useStore(s => s.rightPanelVisible && s.rightPanelTab === 'cmdHistory')
  const trigger = <Button size='small' type='text' className={'cmd-history-trigger' + (docked && active ? ' active' : '')} icon={<FieldTimeOutlined />} />
  if (docked) return <span onClick={() => toggleRightPanel('cmdHistory')}>{trigger}</span>
  return (
    <Popover content={<CmdHistoryContent close={() => setOpen(false)} />} trigger='click' placement='topLeft' open={open} onOpenChange={setOpen}>
      {trigger}
    </Popover>
  )
}
