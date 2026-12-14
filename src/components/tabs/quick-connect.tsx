/** `user@host:port` -> new ssh/telnet tab. */
import { useEffect, useId, useRef, useState } from 'react'
import type { InputRef } from 'antd'
import { Button, Input, Popover, Select, Space } from 'antd'
import { LinkOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { parseQuickConnect } from '../../common/quick-connect'
import { openQuickConnectEvent } from '../../common/shortcuts'
import { useStore } from '../../store'
import { addTab } from '../../store/tabs'

/** one example per scheme parseQuickConnect accepts */
const formats = [
  ['Telnet', 'telnet://10.0.0.5:23'],
  ['FTP', 'ftp://user@10.0.0.5:21'],
  ['Serial', 'serial:///dev/ttyUSB0'],
  ['Web', 'https://example.com']
]

export function QuickConnectInput ({ active, onDone }: { active: boolean, onDone?: () => void }) {
  const input = useRef<InputRef>(null)
  const inputId = useId()
  const formatId = useId()
  const template = useStore(s => s.config.quickConnectTemplate)
  const [draft, setDraft] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  // protocol picker: fills in that protocol's address template
  const [proto, setProto] = useState('SSH')
  const example = formats.find(f => f[0] === proto)?.[1]
  const address = draft ?? (proto === 'SSH' && typeof template === 'string' ? template.trim() : '')
  // Focus after the opening animation, including when cached content reopens.
  useEffect(() => { if (active) input.current?.focus({ cursor: 'end' }) }, [active])
  const scheme = (x: string) => /^[a-z]+:\/\//i.exec(x)?.[0].toLowerCase()
  const go = () => {
    // a bare address uses the protocol picked in the selector
    const value = address.trim()
    const pre = !scheme(value) && example ? scheme(example)! : ''
    const b = parseQuickConnect(pre + value)
    if (!b) { input.current?.focus(); return setBad(true) }
    addTab({ ...b, enableSftp: true, useSshAgent: true })
    setDraft(null)
    onDone?.()
  }
  return (
    <div className='quick-connect-box'>
      <div className='quick-connect-title'>{t('quickConnect')}</div>
      <label className='quick-connect-label' htmlFor={inputId}>{t('address')}</label>
      <Space.Compact className='quick-connect-row'>
        <Select
          aria-label={t('protocol')} value={proto} popupMatchSelectWidth={false} className='quick-connect-proto'
          options={[{ value: 'SSH', label: 'SSH' }, ...formats.map(([k]) => ({ value: k, label: k }))]}
          onChange={p => {
            setProto(p); setBad(false)
            const x = formats.find(f => f[0] === p)?.[1]
              setDraft(x ? x.replace(/[^/]*$/, '') : null)
              setTimeout(() => input.current?.focus({ cursor: 'end' }))
          }}
        />
        <Input
          id={inputId}
          ref={input}
          className='quick-connect-input'
          value={address}
          placeholder={example || 'user@host'}
          aria-describedby={formatId}
          status={bad ? 'error' : undefined}
          onChange={e => {
            const x = e.target.value
            setDraft(x); setBad(false)
            // a typed/pasted scheme moves the selector with it
            const s = scheme(x)
            if (s) setProto(s === 'ssh://' ? 'SSH' : formats.find(f => scheme(f[1]) === s || (f[0] === 'Web' && s === 'http://'))?.[0] || proto)
          }}
          onPressEnter={go}
        />
        <Button type='primary' onClick={go}>{t('connect')}</Button>
      </Space.Compact>
      {bad && <div className='quick-connect-error'>{t('quickConnectInvalid')}</div>}
      <div className='quick-connect-help'>
        <div id={formatId}>{proto === 'SSH' ? t('quickConnectFormat') : t('example')}: <code>{example || 'user@host:port'}</code>{!example && <> · {t('portOptional')}</>}</div>
      </div>

    </div>
  )
}

export default function QuickConnect () {
  const [open, setOpen] = useState(false)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(openQuickConnectEvent, show)
    return () => window.removeEventListener(openQuickConnectEvent, show)
  }, [])
  return (
    <Popover open={open} onOpenChange={setOpen} afterOpenChange={setVisible} trigger='click' placement='bottom' content={<QuickConnectInput active={visible} onDone={() => setOpen(false)} />}>
      <button type='button' className='tabs-extra-icon tabs-extra-labeled' title={t('quickConnect')}><LinkOutlined /><span className='tabs-extra-label'>{t('quickConnect')}</span></button>
    </Popover>
  )
}
