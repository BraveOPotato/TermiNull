/**
 * The session toolbar's "more" menu (electerm session-menu-settings.jsx):
 * line wrap plus per-session overrides of terminal key settings.
 */
import { Button, Checkbox, Radio } from 'antd'
import { UndoOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { updateTab } from '../../store/tabs'
import type { Tab } from '../../types'

type Name = keyof NonNullable<Tab['terminalOverrides']>

const backspace = [
  { value: '^?', label: 'DEL (0x7F / ^?)' },
  { value: '^H', label: 'BS (0x08 / ^H)' }
]
const shiftEnter = [
  { value: '\\n', label: 'LF' },
  { value: '\\r', label: 'CR' },
  { value: '\\r\\n', label: 'CRLF' }
]

/** extra: session toggles (follow path, keepalive, broadcast) — the toolbar hides them in narrow panes */
export default function SessionMenu ({ tab, extra }: { tab: Tab, extra?: React.ReactNode }) {
  const config = useStore(s => s.config)
  const overrides = tab.terminalOverrides || {}

  /** the global value clears the override */
  function change (name: Name, value: string | boolean | undefined) {
    const next = { ...overrides, [name]: value === config[name] ? undefined : value }
    updateTab(tab.id, { terminalOverrides: next })
  }

  function toggle (name: Name, label: string) {
    return (
      <div className='session-setting'>
        <Checkbox checked={!!(overrides[name] ?? config[name])} onChange={e => change(name, e.target.checked)}>
          {label}
        </Checkbox>
      </div>
    )
  }

  function sequence (name: Name, label: string, options: { value: string, label: string }[]) {
    const global = config[name] as string
    const opts = options.some(o => o.value === global) ? options : [...options, { value: global, label: global }]
    return (
      <div className='session-setting'>
        <div className='session-setting-row'>
          <span>{label}</span>
          {overrides[name] !== undefined && (
            <Button type='text' size='small' icon={<UndoOutlined />} title={`${t('reset')} (${label})`} onClick={() => change(name, undefined)} />
          )}
        </div>
        <Radio.Group
          vertical={name === 'backspaceMode'}
          value={overrides[name] ?? global}
          onChange={e => change(name, e.target.value)}
          options={opts.map(o => ({ value: o.value, label: o.value === global ? `${o.label} (${t('default')})` : o.label }))}
        />
      </div>
    )
  }

  return (
    <div className='session-menu-settings'>
      {extra}
      <div className='session-setting'>
        <Checkbox checked={!!tab.wrapDisabled} onChange={e => updateTab(tab.id, { wrapDisabled: e.target.checked })}>
          {t('disableWrap')}
        </Checkbox>
      </div>
      {toggle('disableKeywordHighlight', `${t('turnOff')} ${t('keywordsHighlight')}`)}
      {toggle('showCmdSuggestions', t('showCmdSuggestions'))}
      {toggle('mouseEventsRequireAlt', t('mouseEventsRequireAlt'))}
      {sequence('backspaceMode', t('terminalBackSpaceMode'), backspace)}
      {sequence('shiftEnterMode', 'Shift+Enter', shiftEnter)}
    </div>
  )
}
