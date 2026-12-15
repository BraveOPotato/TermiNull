/**
 * Controlled trigger list editor (electerm trigger-editor.jsx): toggle, edit
 * in a modal, duplicate, delete, presets and raw JSON. Used by the bookmark
 * form and the footer session modal.
 */
import { useState } from 'react'
import { Button, Dropdown, Empty, Form, Input, Modal, Popconfirm, Switch, Tag, Tooltip, message } from 'antd'
import { CodeOutlined, CopyOutlined, DeleteOutlined, EditOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { actionSummary, emptyTrigger, fromPreset, matchSummary, normalizeTrigger, triggerPresets, validateTriggers, type Trigger } from '../../terminal/triggers'
import TriggerForm, { toTrigger } from './form'

export function TriggerRow ({ trigger, checked, onToggle, extra }: {
  trigger: Trigger
  checked: boolean
  onToggle: (on: boolean) => void
  extra?: React.ReactNode
}) {
  const summary = `${matchSummary(trigger)} → ${actionSummary(trigger)}`
  return (
    <div className='trigger-item'>
      <div className='flex-gap trigger-item-head'>
        <Switch size='small' checked={checked} onChange={onToggle} />
        <b className='elli' title={trigger.name}>{trigger.name || 'Unnamed'}</b>
        {extra}
      </div>
      <div className='mg1t small muted elli' title={summary}>{summary}</div>
    </div>
  )
}

export default function TriggerEditor ({ value, onChange }: { value?: Trigger[], onChange?: (v: Trigger[]) => void }) {
  const list = Array.isArray(value) ? value : []
  const [editing, setEditing] = useState<Trigger | null>(null)
  const [json, setJson] = useState<string | null>(null)
  const [form] = Form.useForm()
  const emit = (next: Trigger[]) => onChange?.(next)

  async function saveEdit () {
    const v = await form.validateFields().catch(() => null)
    if (!v || !editing) return
    const next = toTrigger(editing, v)
    const errors = validateTriggers([next])
    if (errors.length) return message.error(errors[0])
    emit(list.some(x => x.id === next.id) ? list.map(x => x.id === next.id ? next : x) : [...list, next])
    setEditing(null)
  }

  function applyJson () {
    let parsed
    try {
      parsed = JSON.parse(json || '')
    } catch (e) {
      return message.error('Invalid JSON: ' + (e as Error).message)
    }
    if (!Array.isArray(parsed)) return message.error('JSON must be an array')
    const next = parsed.map(x => ({ ...x, id: x?.id || uid() }))
    const errors = validateTriggers(next)
    if (errors.length) return message.error(errors[0])
    emit(next.map(normalizeTrigger))
    setJson(null)
    message.success('OK')
  }

  return (
    <div className='trigger-editor'>
      <div className='pd1b flex-gap'>
        <Button size='small' type='primary' icon={<PlusOutlined />} onClick={() => setEditing(emptyTrigger(uid()))}>{t('new')}</Button>
        <Dropdown
          trigger={['click']}
          menu={{
            items: triggerPresets.map((p, i) => ({ key: String(i), label: p.name })),
            onClick: ({ key }) => emit([...list, fromPreset(triggerPresets[Number(key)], uid())])
          }}
        >
          <Button size='small' icon={<ThunderboltOutlined />}>{t('presets')}</Button>
        </Dropdown>
        <Button size='small' icon={<CodeOutlined />} onClick={() => setJson(JSON.stringify(list, null, 2))}>JSON</Button>
      </div>
      {!list.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No triggers yet — add one or pick a preset' />}
      {list.map(x => (
        <TriggerRow
          key={x.id} trigger={x} checked={x.enabled !== false}
          onToggle={on => emit(list.map(y => y.id === x.id ? { ...y, enabled: on } : y))}
          extra={
            <>
              <Tag>{x.mode || 'cooldown'}</Tag>
              <Tooltip title={t('edit')}><EditOutlined className='pointer' onClick={() => setEditing(structuredClone(x))} /></Tooltip>
              <Tooltip title={t('duplicate')}>
                <CopyOutlined className='pointer' onClick={() => emit([...list, { ...structuredClone(x), id: uid(), name: (x.name || '') + ' (copy)' }])} />
              </Tooltip>
              <Popconfirm title={t('del')} onConfirm={() => emit(list.filter(y => y.id !== x.id))}>
                <DeleteOutlined className='pointer' />
              </Popconfirm>
            </>
          }
        />
      ))}
      <Modal
        open={!!editing} width={640} destroyOnHidden onCancel={() => setEditing(null)} onOk={saveEdit}
        title={(editing?.name ? t('edit') : t('new')) + ' ' + t('triggers')}
      >
        {editing && <TriggerForm form={form} initial={editing} />}
      </Modal>
      <Modal open={json !== null} title='JSON' width={640} destroyOnHidden onCancel={() => setJson(null)} onOk={applyJson}>
        <Input.TextArea rows={14} value={json || ''} onChange={e => setJson(e.target.value)} spellCheck={false} className='font-mono' />
        <div className='mg1t small muted'>JSON array of trigger rules. Invalid regex or missing match will be rejected.</div>
      </Modal>
    </div>
  )
}
