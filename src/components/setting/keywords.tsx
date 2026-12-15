/**
 * Keyword highlight rules editor (electerm keywords-form + keywords-transport):
 * colour + regex rows, presets, JSON import/export. Saved only while every
 * pattern compiles.
 */
import { useState } from 'react'
import { Button, Dropdown, Input, Select, Space, message } from 'antd'
import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons'
import { open, save } from '@tauri-apps/plugin-dialog'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { type Keyword, keywordPresets, mergeKeywordPreset } from '../../common/keyword-presets'
import { keywordColors, validPattern } from '../../terminal/highlight'
import { currentTheme, updateConfig } from '../../store/data'

export default function Keywords ({ value }: { value: Keyword[] }) {
  // a draft only while some regex doesn't compile; otherwise the saved config
  const [draft, setDraft] = useState<Keyword[] | null>(null)
  const rows = draft ?? value
  const theme = currentTheme().themeConfig
  const change = (next: Keyword[]) => {
    const ok = next.every(k => validPattern(k.keyword))
    setDraft(ok ? null : next)
    if (ok) updateConfig({ keywords: next })
  }
  const edit = (i: number, k: Partial<Keyword>) => change(rows.map((r, j) => j === i ? { ...r, ...k } : r))
  const colors = keywordColors.map(c => ({
    value: c,
    label: <span className='color-picker-choose iblock' title={c} style={{ backgroundColor: theme[c] }} />
  }))

  async function importFile () {
    const path = await open({ multiple: false, filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (typeof path !== 'string') return
    try {
      const data = JSON.parse(await api.fs.readText('local', path))
      if (!Array.isArray(data)) throw new Error('not an array')
      change(data)
    } catch (e) {
      message.error(String(e))
    }
  }
  async function exportFile () {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    const path = await save({ defaultPath: `terminull-keywords-highlight-${stamp}.json` })
    if (path) await api.fs.writeText('local', path, JSON.stringify(rows, null, 2))
  }

  return (
    <div className='settings-keywords'>
      <Space className='mg1b'>
        <Button onClick={importFile}>{t('importFromFile')}</Button>
        <Button onClick={exportFile}>{t('export')}</Button>
        <Dropdown
          trigger={['click']}
          menu={{
            items: keywordPresets.map(p => ({ key: p.name, label: <span title={p.description}>{p.name}</span> })),
            onClick: ({ key }) => change(mergeKeywordPreset(rows, keywordPresets.find(p => p.name === key)!))
          }}
        >
          <Button className='keyword-presets-icon'>{t('presets')}</Button>
        </Dropdown>
      </Space>
      {rows.map((k, i) => (
        <div key={i} className='settings-keyword'>
          <Select aria-label={t('color')} value={k.color} options={colors} onChange={color => edit(i, { color })} />
          <Input
            aria-label={t('keyword')} value={k.keyword} status={validPattern(k.keyword) ? undefined : 'error'}
            onChange={e => edit(i, { keyword: e.target.value })}
          />
          <Button aria-label={t('del')} icon={<MinusCircleOutlined />} onClick={() => change(rows.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button className='mg1t' type='dashed' icon={<PlusOutlined />} onClick={() => change([...rows, { color: 'red', keyword: '' }])}>
        {t('keyword')}
      </Button>
    </div>
  )
}
