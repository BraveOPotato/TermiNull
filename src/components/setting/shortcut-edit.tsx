/**
 * Shortcut capture (electerm shortcut-editor.jsx): click, press a combo with a
 * modifier, confirm with Enter or ✓; Esc or a click outside cancels.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Input, Space, message } from 'antd'
import { CheckOutlined, CloseOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { eventCombo } from '../../common/shortcuts'

export default function ShortcutEdit ({ value, onChange, isTaken, clearable }: {
  value?: string
  onChange?: (v: string) => void
  isTaken: (combo: string) => boolean
  clearable?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const draftRef = useRef('')
  draftRef.current = draft

  useEffect(() => {
    if (!editing) return
    const confirm = (combo: string) => { if (combo) { onChange?.(combo); setEditing(false) } }
    const onKey = (e: KeyboardEvent | WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.type === 'keydown' && (e as KeyboardEvent).repeat) return
      const combo = eventCombo(e)
      if (!combo) {
        const code = (e as KeyboardEvent).code
        if (code === 'Escape') return setEditing(false)
        if (code === 'Enter' || code === 'NumpadEnter') return confirm(draftRef.current)
        setDraft('')
        return void message.info(`${t('required')} · Ctrl / Shift / Alt / Meta`)
      }
      if (isTaken(combo)) { setDraft(''); return void message.info(t('shortcutAlreadyExists')) }
      setDraft(combo)
    }
    const onClick = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setEditing(false) }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('wheel', onKey, { capture: true, passive: false })
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('wheel', onKey, true)
      document.removeEventListener('click', onClick, true)
    }
  }, [editing])

  if (!editing) {
    return (
      <Space.Compact>
        <Button className='edit-shortcut-button' aria-label={t('setShortcut')} onClick={() => { setDraft(''); setEditing(true) }}>
          {value ? value.split('+').map((k, i) => <kbd key={i}>{k}</kbd>) : <span className='edit-shortcut-empty'>{t('clickToRecord')}</span>}
        </Button>
        {clearable && value ? <Button icon={<CloseOutlined />} title={t('del')} aria-label={t('del')} onClick={() => onChange?.('')} /> : null}
      </Space.Compact>
    )
  }
  return (
    <div ref={box}>
      <Input
        className='shortcut-input' readOnly autoFocus value={draft} placeholder={t('settingShortcuts')}
        suffix={draft && (
          <>
            <CheckOutlined className='pointer' onClick={() => { onChange?.(draft); setEditing(false) }} />
            <CloseOutlined className='pointer mg1l' onClick={() => setEditing(false)} />
          </>
        )}
      />
    </div>
  )
}
