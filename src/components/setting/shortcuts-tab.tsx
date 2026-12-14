/**
 * Shortcut settings (electerm shortcuts/shortcuts.jsx): grouped, searchable,
 * each binding editable; unbound-by-default ones can be cleared.
 */
import { useState, type ReactNode } from 'react'
import { Button, Empty, Input, Select, message } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { useStore } from '../../store'
import { updateConfig } from '../../store/data'
import { t } from '../../common/i18n'
import { alternatives, bindingName, isShortcutTaken, platformKey, shortcutDefs, shortcutValue } from '../../common/shortcuts'
import ShortcutEdit from './shortcut-edit'

const numberRows = ['alt', 'ctrl', 'meta', 'ctrl+alt', 'ctrl+shift', 'shift+alt'].map(m => m + '+1-9')

function save (binding: string, value: string) {
  updateConfig({ shortcuts: { ...useStore.getState().config.shortcuts, [binding]: value } })
}

export default function ShortcutsTab () {
  const shortcuts = useStore(s => s.config.shortcuts)
  const [query, setQuery] = useState('')
  const terms = query.trim().toLowerCase().split(/\s+/)
  const groups = new Map<string, ReactNode[]>()
  for (const d of shortcutDefs) {
    if (d.readonly) continue
    const [scope, action] = d.name.split('_')
    const group = t(scope === 'terminal' ? 'terminal' : 'common')
    const label = t(d.label || action) + (d.name === 'app_switchToTab' ? ' (1–9)' : '')
    const value = shortcutValue(d, shortcuts)
    if (!terms.every(x => [group, label, d.name, value].join(' ').toLowerCase().includes(x))) continue
    const binding = bindingName(d)
    const taken = (combo: string) => isShortcutTaken(combo, { binding })
    const control = d.name === 'app_switchToTab'
      ? (
        <Select
          value={value} popupMatchSelectWidth={false}
          options={numberRows.map(v => ({ value: v, label: v }))}
          onChange={v => alternatives(v).some(taken) ? message.info(t('shortcutAlreadyExists')) : save(binding, v)}
        />
        )
      : <ShortcutEdit value={value} isTaken={taken} clearable={!d[platformKey]} onChange={v => save(binding, v)} />
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(
      <tr key={d.name} data-setting={binding}><td>{label}</td><td>{control}</td></tr>
    )
  }
  function resetAll () {
    const conflict = shortcutDefs.some(d => shortcutValue(d, shortcuts) !== d[platformKey] && isShortcutTaken(d[platformKey], { binding: bindingName(d), shortcuts: {} }))
    if (conflict) return void message.info(t('shortcutAlreadyExists'))
    updateConfig({ shortcuts: {} })
  }
  return (
    <div className='shortcuts-tab'>
      <Input prefix={<SearchOutlined />} className='mg2b' aria-label={t('search')} allowClear placeholder={t('search')} value={query} onChange={e => setQuery(e.target.value)} />
      {[...groups].map(([group, rows]) => (
        <section key={group} className='setting-group'>
          <h3>{group}</h3>
          <table className='shortcut-table'><tbody>{rows}</tbody></table>
        </section>
      ))}
      {!groups.size && <Empty image={<SearchOutlined />} description={t('notFoundContent')} />}
      {!query.trim() && <Button onClick={resetAll}>{t('resetAllToDefault')}</Button>}
    </div>
  )
}
