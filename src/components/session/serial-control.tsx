/**
 * Serial toolbar panel (electerm session/serial-control.jsx): DTR / RTS /
 * break, CTS / DSR / DCD leds, view of received data (ascii / hex / dec / bin,
 * frame bytes) and raw byte send.
 */
import { useEffect, useState } from 'react'
import { Button, Checkbox, Divider, Input, Popover, Radio, Select, Space, Tooltip } from 'antd'
import { SlidersOutlined, ThunderboltOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import * as api from '../../api'
import { parseSerialInput } from '../../common/serial-input'
import { useStore } from '../../store'

const formats = (['ascii', 'hex', 'dec', 'bin'] as const).map(v => ({ value: v, label: v.toUpperCase() }))
type Format = typeof formats[number]['value']
const placeholders: Record<Format, string> = { hex: '1B 41 0D', dec: '27 65 13', bin: '00011011 01000001', ascii: 'text, \\r \\n \\xHH' }
const lineNames = { dtr: 'DTR (data terminal ready)', rts: 'RTS (request to send)', cts: 'CTS (clear to send)', dsr: 'DSR (data set ready)', dcd: 'DCD (carrier detect)' }
const hexByte = (b: number | null | undefined) => typeof b === 'number' ? b.toString(16).toUpperCase().padStart(2, '0') : ''

/** frame start / stop byte: a switch and a value; the value stays when off */
function FrameByte ({ label, value, onChange }: { label: string, value: number | null | undefined, onChange: (b: number | null) => void }) {
  const on = typeof value === 'number'
  const [text, setText] = useState(hexByte(value))
  const [error, setError] = useState('')
  useEffect(() => { if (typeof value === 'number') setText(hexByte(value)) }, [value])
  function parse (s: string) {
    try {
      if (!s.trim()) return null
      const b = parseSerialInput(s, 'hex')
      if (b.length !== 1) throw new Error('one byte, e.g. 10 or 0xFF')
      setError('')
      return b[0]
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const apply = () => {
    const b = parse(text)
    if (on && typeof b === 'number' && b !== value) onChange(b)
  }
  return (
    <div className='pd1t'>
      <Space size='small'>
        <Checkbox
          checked={on} onChange={e => {
            if (!e.target.checked) { setError(''); return onChange(null) }
            const b = parse(text)
            if (typeof b === 'number') onChange(b)
            else if (b === null) setError('enter a byte first, e.g. 10')
          }}
        >{label}
        </Checkbox>
        <Input size='small' value={text} status={error ? 'error' : ''} placeholder='10' style={{ width: 72 }} onChange={e => setText(e.target.value)} onPressEnter={apply} onBlur={apply} />
      </Space>
      {error && <div className='color-red font12'>{error}</div>}
    </div>
  )
}

export default function SerialControl ({ tabId }: { tabId: string }) {
  const [st, setSt] = useState<Partial<api.SerialState>>({})
  const [format, setFormat] = useState<Format>('hex')
  const [text, setText] = useState('')
  const [inputError, setInputError] = useState('')
  const [open, setOpen] = useState(false)
  const [brk, setBrk] = useState(false)
  const active = useStore(s => s.activeTabIds[s.currentBatch] === tabId && s.tabs.find(x => x.id === tabId)?.status === 'success')

  const send = (cmd: api.SerialCmd) => api.sessionSerial(tabId, cmd).then(s => setSt(prev => JSON.stringify(prev) === JSON.stringify(s) ? prev : s), e => setSt(p => ({ ...p, error: String(e) })))

  // modem status lines have no change event: poll while the tab is shown
  useEffect(() => {
    if (!active) return
    send({ cmd: 'get' })
    const timer = setInterval(() => { if (document.visibilityState === 'visible') send({ cmd: 'get' }) }, 300)
    return () => clearInterval(timer)
  }, [active, tabId]) // eslint-disable-line react-hooks/exhaustive-deps

  const mode = st.mode || 'ascii'
  const framed = typeof st.start === 'number' || typeof st.stop === 'number'
  const lit = (on: boolean | undefined, cls?: string) => classnames(cls, { 'color-success': on })

  function sendBytes () {
    try {
      const data = parseSerialInput(text, format)
      setInputError('')
      api.sessionWriteBinary(tabId, String.fromCharCode(...data))
    } catch (e) {
      setInputError((e as Error).message)
    }
  }

  function onBreak () {
    send({ cmd: 'set', brk: true })
    setBrk(true)
    setTimeout(() => setBrk(false), 300)
  }

  const line = (name: 'dtr' | 'rts') => (
    <Tooltip title={lineNames[name]}>
      <Button size='small' type={st[name] ? 'primary' : 'default'} onClick={() => send({ cmd: 'set', [name]: !st[name] })}>{name.toUpperCase()}</Button>
    </Tooltip>
  )

  const panel = (
    <Space direction='vertical' size='small' style={{ width: 300 }} className='serial-control'>
      <Space size='small' wrap>
        {line('dtr')}
        {line('rts')}
        <Button size='small' icon={<ThunderboltOutlined />} onClick={onBreak}>Break</Button>
      </Space>
      <div className='font12'>
        {(['cts', 'dsr', 'dcd'] as const).map(n => (
          <Tooltip key={n} title={`${lineNames[n]}: ${st[n] ? 'asserted' : 'idle'}`}>
            <span className={lit(st[n], 'mg2r serial-led serial-led-' + n)}>● {n.toUpperCase()}</span>
          </Tooltip>
        ))}
      </div>
      <Divider style={{ margin: '4px 0' }} />
      <div className='font12'>Received data as</div>
      <Radio.Group size='small' optionType='button' value={mode} options={formats} onChange={e => send({ cmd: 'view', mode: e.target.value })} />
      <Checkbox checked={st.ascii !== false} disabled={mode === 'ascii'} onChange={e => send({ cmd: 'view', ascii: e.target.checked })}>ASCII column</Checkbox>
      <FrameByte label='Frame start' value={st.start} onChange={start => send({ cmd: 'view', start })} />
      <FrameByte label='Frame stop' value={st.stop} onChange={stop => send({ cmd: 'view', stop })} />
      <div className='font12 color-dark'>Frame bytes start a new line and redraw what was received.</div>
      <Divider style={{ margin: '4px 0' }} />
      <Space.Compact block>
        <Select size='small' value={format} options={formats} onChange={setFormat} popupMatchSelectWidth={false} style={{ width: 78 }} />
        <Input size='small' value={text} status={inputError ? 'error' : ''} placeholder={placeholders[format]} onChange={e => setText(e.target.value)} onPressEnter={sendBytes} />
        <Button size='small' onClick={sendBytes}>Send</Button>
      </Space.Compact>
      {inputError && <div className='color-red font12'>{inputError}</div>}
      {st.error && <div className='color-red font12'>{st.error}</div>}
    </Space>
  )

  return (
    <Popover content={panel} trigger='click' placement='bottomLeft' open={open} onOpenChange={setOpen}>
      <Tooltip title={open ? undefined : 'Serial: DTR / RTS / break, view of received data, send bytes'}>
        <SlidersOutlined className={lit(mode !== 'ascii' || framed || brk, 'sess-icon pointer serial-control-icon')} />
      </Tooltip>
    </Popover>
  )
}
