import { useState } from 'react'
import { Button, Empty, Input, Modal, Popconfirm, Popover, Radio, Select, Tabs, message } from 'antd'
import { AppstoreOutlined, DeleteOutlined, LayoutOutlined, SaveOutlined } from '@ant-design/icons'
import { layouts, type LayoutName } from '../../common/constants'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { setLayout } from '../../store/tabs'
import { deleteWorkspace, loadWorkspace, saveWorkspace } from '../../store/workspace'

/** Tiny preview of a layout's grid. */
function LayoutIcon ({ name }: { name: LayoutName }) {
  const areas = [...new Set(layouts[name].grid.replace(/[" ]/g, ''))]
  return (
    <span className='layout-icon' style={{ gridTemplateAreas: layouts[name].grid }}>
      {areas.map(a => <span key={a} style={{ gridArea: a }} />)}
    </span>
  )
}

function LayoutList ({ done }: { done: () => void }) {
  const layout = useStore(s => s.layout)
  return (
    <div className='layout-list'>
      {(Object.keys(layouts) as LayoutName[]).map(k => (
        <div key={k} className={'layout-item pointer' + (k === layout ? ' active' : '')} onClick={() => { setLayout(k); done() }}>
          <span className='layout-item-label'><LayoutIcon name={k} />{t(layouts[k].desc)}</span>
        </div>
      ))}
    </div>
  )
}

function WorkspaceList ({ done }: { done: () => void }) {
  const workspaces = useStore(s => s.workspaces)
  return (
    <div className='workspace-menu-content'>
      <Button type='primary' size='small' block icon={<SaveOutlined />} className='mg1b' onClick={() => { set({ workspaceSaveOpen: true }); done() }}>{t('save')}</Button>
      {!workspaces.length
        ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No items' />
        : workspaces.map(w => (
          <div key={w.id} className='workspace-item pointer' onClick={() => { loadWorkspace(w.id); done() }}>
            <span className='workspace-name'>{w.name}</span>
            <Popconfirm title={t('del') + '?'} onConfirm={ev => { ev?.stopPropagation(); deleteWorkspace(w.id) }} onCancel={ev => ev?.stopPropagation()}>
              <DeleteOutlined className='workspace-delete-icon' onClick={ev => ev.stopPropagation()} />
            </Popconfirm>
          </div>
        ))}
    </div>
  )
}

export default function LayoutMenu () {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('layout')
  const done = () => setOpen(false)
  const content = (
    <div className='layout-workspace-dropdown'>
      <Tabs
        size='small' activeKey={tab} onChange={setTab}
        items={[
          { key: 'layout', label: <span><LayoutOutlined /> {t('layout')}</span> },
          { key: 'workspaces', label: <span><AppstoreOutlined /> {t('workspaces')}</span> }
        ]}
      />
      {tab === 'layout' ? <LayoutList done={done} /> : <WorkspaceList done={done} />}
    </div>
  )
  return (
    <Popover trigger='click' open={open} onOpenChange={setOpen} content={content} placement='bottomRight'>
      <button type='button' className='tabs-extra-icon' title={t('layoutAndWorkspaces')} aria-label={t('layoutAndWorkspaces')}><AppstoreOutlined /></button>
    </Popover>
  )
}

export function WorkspaceSaveModal () {
  const open = useStore(s => s.workspaceSaveOpen)
  const workspaces = useStore(s => s.workspaces)
  const [mode, setMode] = useState<'new' | 'overwrite'>('new')
  const [name, setName] = useState('')
  const [id, setId] = useState<string>()
  const close = () => { set({ workspaceSaveOpen: false }); setName(''); setId(undefined); setMode('new') }
  function save () {
    if (mode === 'new' && !name.trim()) return void message.error(t('name') + '?')
    if (mode === 'overwrite' && !id) return void message.error(t('workspaces') + '?')
    saveWorkspace(mode === 'new' ? name.trim() : workspaces.find(w => w.id === id)!.name, mode === 'new' ? undefined : id)
    message.success(t('saved'))
    close()
  }
  return (
    <Modal title={t('save') + ' · ' + t('workspaces')} open={open} onCancel={close} onOk={save} width={400} destroyOnHidden>
      <Radio.Group value={mode} onChange={e => setMode(e.target.value)} className='pd1b'>
        <Radio value='new'>{t('saveAsNew')}</Radio>
        <Radio value='overwrite' disabled={!workspaces.length}>{t('overwrite')}</Radio>
      </Radio.Group>
      {mode === 'new'
        ? <Input autoFocus placeholder={t('name')} value={name} onChange={e => setName(e.target.value)} />
        : <Select className='width-100' placeholder={t('workspaces')} value={id} onChange={setId} options={workspaces.map(w => ({ label: w.name, value: w.id }))} />}
    </Modal>
  )
}
