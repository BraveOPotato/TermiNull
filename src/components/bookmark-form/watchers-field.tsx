/** Bookmark form field: monitor watchers (electerm bookmark-form/common/watchers.jsx). */
import { useState } from 'react'
import { Button, Empty, Input, InputNumber, Popconfirm, Space, Switch } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { DEFAULT_INTERVAL, clampInterval, normalizeWatchers, parseCommand, watcherName, type Watcher } from '../remote-monitor/watchers'

function WatcherForm ({ initial, onSave, onCancel }: { initial: Partial<Watcher>, onSave: (w: Watcher) => void, onCancel: () => void }) {
  const [name, setName] = useState(initial.name || '')
  const [command, setCommand] = useState(initial.command || '')
  const [interval, setInterval] = useState<number | null>(null) // null: follow `watch -n`
  const parsed = parseCommand(command)
  const value = interval ?? parsed.interval ?? initial.interval ?? DEFAULT_INTERVAL
  const save = () => onSave({
    id: initial.id || uid(),
    enabled: initial.enabled !== false,
    name: watcherName(name, parsed.command),
    command: parsed.command,
    interval: clampInterval(value)
  })
  return (
    <div className='watcher-form'>
      <Space wrap className='mg1b'>
        <Input size='small' addonBefore={t('name')} placeholder='e.g. GPU 0' value={name} onChange={e => setName(e.target.value)} />
        <InputNumber size='small' addonBefore='Interval (s)' min={1} max={3600} value={value} onChange={v => setInterval(clampInterval(v))} />
      </Space>
      <Input.TextArea
        autoSize={{ minRows: 2, maxRows: 6 }} spellCheck={false} placeholder='nvidia-smi -i 0'
        value={command} onChange={e => setCommand(e.target.value)} aria-label={t('command')}
      />
      {command.trim() && parsed.command !== command.trim() && (
        <div className='font12 pd1t'>Runs as: <code>{parsed.command}</code>{parsed.interval ? `, every ${parsed.interval}s` : ''}</div>
      )}
      <div className='font12 color-dark pd1t pd1b'>
        The command runs over the session's command channel, which has no terminal: <code>watch</code> and{' '}
        <code>while true; do ...; sleep N; done</code> are unwrapped automatically and the interval above drives the refresh.
      </div>
      <Space>
        <Button size='small' onClick={onCancel}>{t('cancel')}</Button>
        <Button size='small' type='primary' disabled={!command.trim()} onClick={save}>{t('save')}</Button>
      </Space>
    </div>
  )
}

export default function WatchersField ({ value, onChange }: { value?: Watcher[], onChange?: (v: Watcher[]) => void }) {
  const list = normalizeWatchers(value)
  const [editing, setEditing] = useState<Partial<Watcher> | null>(null)
  const emit = (v: Watcher[]) => onChange?.(v)
  return (
    <div className='watcher-editor'>
      {!list.length && !editing && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No watchers' />}
      {list.map(w => (
        <div className='pd1b' key={w.id}>
          <Space wrap>
            <Switch size='small' checked={w.enabled} onChange={enabled => emit(list.map(x => x.id === w.id ? { ...x, enabled } : x))} />
            <b>{w.name}</b>
            <code>{w.command}</code>
            <span className='color-dark'>{w.interval}s</span>
            <Button type='text' size='small' icon={<EditOutlined />} title={t('edit')} onClick={() => setEditing(w)} />
            <Popconfirm title={`${t('delete')} ${w.name}?`} onConfirm={() => emit(list.filter(x => x.id !== w.id))}>
              <Button type='text' size='small' danger icon={<DeleteOutlined />} title={t('delete')} />
            </Popconfirm>
          </Space>
        </div>
      ))}
      {editing
        ? (
          <WatcherForm
            key={editing.id || 'new'} initial={editing} onCancel={() => setEditing(null)}
            onSave={w => { emit(list.some(x => x.id === w.id) ? list.map(x => x.id === w.id ? w : x) : [...list, w]); setEditing(null) }}
          />
          )
        : <Button type='dashed' block icon={<PlusOutlined />} onClick={() => setEditing({})}>{t('new')} watcher</Button>}
    </div>
  )
}
