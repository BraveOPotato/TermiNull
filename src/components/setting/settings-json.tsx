/**
 * The settings page as JSON (electerm settings-json.jsx / settings-patch.js).
 * Every valid edit is saved at once; only changed keys are written, each
 * checked against its default's type and the row's options and bounds.
 */
import { useState } from 'react'
import { Input } from 'antd'
import defaultSetting from '../../common/default-setting'
import { updateConfig } from '../../store/data'
import type { Config } from '../../types'

export interface JsonField { key: string, options?: () => { value: unknown }[], min?: number, max?: number }

const kind = (v: unknown) => Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v

export function parsePatch (text: string, fields: JsonField[], current: Record<string, unknown>) {
  const next = JSON.parse(text)
  if (!next || kind(next) !== 'object') throw new Error('JSON must be an object')
  const byKey = new Map(fields.map(f => [f.key, f]))
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(next)) {
    const f = byKey.get(key)
    if (!f) throw new Error(`Unknown setting: ${key}`)
    if (JSON.stringify(value) === JSON.stringify(current[key])) continue
    const def = (defaultSetting as Record<string, unknown>)[key]
    if (def !== undefined && kind(value) !== kind(def)) throw new Error(`${key}: must be ${kind(def)}`)
    if (typeof value === 'number' && ((f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max))) {
      throw new Error(`${key}: must be between ${f.min ?? '-∞'} and ${f.max ?? '∞'}`)
    }
    const allowed = f.options?.().map(o => o.value)
    if (allowed && (Array.isArray(value) ? value : [value]).some(v => !allowed.includes(v as never))) {
      throw new Error(`${key}: not one of ${allowed.map(x => JSON.stringify(x)).join(', ')}`)
    }
    patch[key] = value
  }
  return patch
}

export default function SettingsJson ({ fields, config }: { fields: JsonField[], config: Config }) {
  const values = Object.fromEntries(fields.map(f => [f.key, (config as Record<string, unknown>)[f.key] ?? (defaultSetting as Record<string, unknown>)[f.key] ?? '']))
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  function change (text: string) {
    setDraft(text)
    try {
      const patch = parsePatch(text, fields, values)
      setError('')
      if (Object.keys(patch).length) updateConfig(patch as Partial<Config>)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className='settings-json'>
      <Input.TextArea
        aria-label='JSON' spellCheck={false} status={error ? 'error' : undefined} autoSize={{ minRows: 20 }}
        value={draft ?? JSON.stringify(values, null, 2)} onChange={e => change(e.target.value)} onBlur={() => !error && setDraft(null)}
      />
      {error && <div className='settings-error color-red' role='alert'>{error}</div>}
    </div>
  )
}
