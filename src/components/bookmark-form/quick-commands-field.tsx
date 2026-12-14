/** Bookmark form field: quick commands that only show for this bookmark (electerm bookmark-form/common/quick-commands.jsx). */
import { useState } from 'react'
import { Button, Modal, Space } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { bookmarkCommandLabel } from '../../store/quick-commands'
import QuickCommandForm from '../quick-commands/form'
import type { QuickCommand } from '../../types'

type Item = Omit<QuickCommand, 'id'>

function summary (item: Item) {
  const steps = item.commands || []
  if (steps.length > 1) return `${t('steps')} (${steps.length})`
  return steps[0]?.command || steps[0]?.key || steps[0]?.text || item.command
}

export default function QuickCommandsField ({ value, onChange }: { value?: Item[], onChange?: (v: Item[]) => void }) {
  const list = value || []
  const [editing, setEditing] = useState<number | null>(null)
  const cur = editing === null ? undefined : list[editing]
  return (
    <>
      {list.map((item, i) => {
        const name = bookmarkCommandLabel(item, i)
        return (
          <div className='pd1b' key={i}>
            <Space wrap>
              <Button icon={<EditOutlined />} aria-label={`${t('edit')} ${name}`} onClick={() => setEditing(i)}>{name}</Button>
              <span>{summary(item)}</span>
              <Button type='text' danger aria-label={`${t('del')} ${name}`} icon={<DeleteOutlined />} onClick={() => onChange?.(list.filter((_, j) => j !== i))} />
            </Space>
          </div>
        )
      })}
      <Button type='dashed' block icon={<PlusOutlined />} onClick={() => setEditing(list.length)}>{t('newQuickCommand')}</Button>
      {editing !== null && (
        <Modal open width={800} footer={null} onCancel={() => setEditing(null)} title={cur ? bookmarkCommandLabel(cur, editing) : t('newQuickCommand')}>
          <QuickCommandForm
            formData={cur || {}} requireCommand
            onSave={v => {
              if (cur) {
                const next = { ...cur, ...v }
                delete next.command
                onChange?.(list.map((x, j) => j === editing ? next : x))
              } else onChange?.([...list, v])
              setEditing(null)
            }}
          />
        </Modal>
      )}
    </>
  )
}
