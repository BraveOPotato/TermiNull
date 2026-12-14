/**
 * Footer batch input (electerm footer/batch-input.jsx): click to expand, type,
 * Enter sends the line to every selected terminal.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Input, Popover } from 'antd'
import { CheckCircleOutlined, CodeOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { tabTitle } from '../../store/tabs'
import { batchInput, selectBatchTabs, toggleBatchTab, validBatchTabIds } from '../../store/commands'

/** pick target terminals; shared with the "run in terminals" modal */
export function TabSelectList () {
  const tabs = useStore(s => s.tabs)
  const activeId = useStore(s => s.activeTabIds[s.currentBatch])
  useStore(s => s.batchInputSelectedTabIds)
  const selected = validBatchTabIds()
  const sorted = [...tabs].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId))
  return (
    <div className='pd1x alignright batch-tab-list'>
      <div className='pd1t pd2b font12'>
        <span className='mg1r pointer' onClick={() => selectBatchTabs(tabs.map(x => x.id))}>All</span>
        <span className='pointer' onClick={() => selectBatchTabs([])}>None</span>
      </div>
      {sorted.map(tab => {
        const on = selected.includes(tab.id)
        return (
          <Button key={tab.id} className='mg1r mg1b batch-tab-item' type={on ? 'primary' : 'default'} onClick={() => toggleBatchTab(tab.id)} title={tabTitle(tab)}>
            {tab.id === activeId && <b>*</b>} {on && <CheckCircleOutlined />} <span className='batch-tab-title'>{tab.tabCount}. {tabTitle(tab)}</span>
          </Button>
        )
      })}
    </div>
  )
}

function TabSelect () {
  useStore(s => s.batchInputSelectedTabIds)
  const selected = validBatchTabIds()
  return (
    <Popover content={<TabSelectList />} trigger='click'>
      <span className='pointer iblock pd1x'>({selected.length}) <CodeOutlined /></span>
    </Popover>
  )
}

export default function BatchInput () {
  const [open, setOpen] = useState(false)
  const [cmd, setCmd] = useState('')
  const outer = useRef<HTMLSpanElement>(null)

  // collapse on clicks outside (the tab popover renders in a portal: inside)
  useEffect(() => {
    if (!open) return
    const onDoc = (ev: MouseEvent) => {
      const el = ev.target as HTMLElement
      if (outer.current?.contains(el) || el.closest?.('.ant-popover')) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  function submit (ev: React.KeyboardEvent) {
    if (ev.shiftKey) return
    ev.preventDefault()
    if (!cmd.trim()) return
    batchInput(cmd)
    setCmd('')
    setOpen(false)
  }

  return (
    <span className={classnames('batch-input-outer', { 'bi-show': open })} ref={outer}>
      {open
        ? (
          <span className='bi-full'>
            <Input.TextArea
              autoFocus size='small' allowClear autoSize={{ minRows: 2, maxRows: 6 }} placeholder={t('batchInput')}
              value={cmd} onChange={e => setCmd(e.target.value)} onPressEnter={submit}
            />
            <TabSelect />
          </span>
          )
        : (
          <Input
            size='small' readOnly variant='borderless' placeholder={t('batchInput')} className='batch-input-holder'
            onClick={() => { selectBatchTabs(validBatchTabIds()); setOpen(true) }}
          />
          )}
    </span>
  )
}
