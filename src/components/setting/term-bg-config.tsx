/**
 * Terminal background editor (electerm terminal-bg-config.jsx + text-bg-modal.jsx).
 * Global: edits config directly. Bookmark: a form value (`terminalBackground`),
 * dropped when no image path is set so the global one shows through.
 */
import { useState } from 'react'
import { AutoComplete, Button, ColorPicker, Input, InputNumber, Modal, Space } from 'antd'
import { open } from '@tauri-apps/plugin-dialog'
import { t } from '../../common/i18n'
import defaultSetting from '../../common/default-setting'
import { noBg, textBg } from '../terminal/term-background'
import type { TermBg } from '../../types'

type V = Partial<TermBg>

const filters: [keyof TermBg, string, number, number, number][] = [
  ['terminalBackgroundFilterOpacity', 'opacity', 0, 1, 0.05],
  ['terminalBackgroundFilterBlur', 'blur', 0, 50, 0.5],
  ['terminalBackgroundFilterBrightness', 'brightness', 0, 10, 0.1],
  ['terminalBackgroundFilterGrayscale', 'grayscale', 0, 1, 0.05],
  ['terminalBackgroundFilterContrast', 'contrast', 0, 10, 0.1]
]

export default function TermBgConfig ({ value, onChange, isGlobal }: {
  value?: V, onChange?: (patch: V | undefined) => void, isGlobal?: boolean
}) {
  const v: V = value || {}
  const [textOpen, setTextOpen] = useState(false)
  const path = v.terminalBackgroundImagePath || ''
  const set = (patch: V) => onChange?.(isGlobal ? patch : clean({ ...v, ...patch }))
  const get = <K extends keyof TermBg>(k: K) => (v[k] ?? defaultSetting[k]) as TermBg[K]

  const preview = (v.terminalBackgroundText || '').replace(/\s+/g, ' ').trim()
  const options = [
    { value: '', label: t('default') },
    { value: noBg, label: t('noTerminalBg') },
    { value: textBg, label: path === textBg && preview ? `📝 "${preview.length > 25 ? preview.slice(0, 25) + '...' : preview}"` : `📝 ${t('editWithTextEditor')}` },
    ...isGlobal ? [{ value: 'index', label: t('tabNumber') }, { value: 'randomShape', label: `🎨 ${t('randomShape')}` }] : []
  ]
  async function pick () {
    const file = await open({ multiple: false, filters: [{ name: 'image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] }] })
    if (typeof file === 'string') set({ terminalBackgroundImagePath: file })
  }
  const userImage = !['', noBg, textBg, 'index'].includes(path)

  return (
    <div className='term-bg-config'>
      <AutoComplete
        id={isGlobal ? 'setting-terminalBackgroundImagePath' : undefined}
        className='width-100' value={path} options={options}
        onChange={(x: string) => x !== textBg && set({ terminalBackgroundImagePath: x })}
        onSelect={(x: string) => { if (x === textBg) { set({ terminalBackgroundImagePath: textBg }); setTextOpen(true) } }}
      >
        <Input
          placeholder='https://example.com/image.png · /path/to/image.png'
          suffix={<span className='pointer' onClick={pick}>{t('chooseFile')}</span>}
        />
      </AutoComplete>
      {userImage && (
        <div className='term-bg-filters'>
          {path !== 'randomShape' && (
            <Button
              type={get('terminalBackgroundCoverMode') ? 'primary' : 'default'}
              onClick={() => set({ terminalBackgroundCoverMode: !get('terminalBackgroundCoverMode') })}
            >{t('coverMode')}
            </Button>
          )}
          {filters.map(([k, label, min, max, step]) => (
            <label key={k} className='background-filter'>
              <span>{t(label)}</span>
              <InputNumber
                value={get(k) as number} min={min} max={max} step={step}
                onChange={n => n !== null && set({ [k]: n })}
              />
            </label>
          ))}
        </div>
      )}
      {path === textBg && <Button type='link' className='pd0' onClick={() => setTextOpen(true)}>{t('editWithTextEditor')}</Button>}
      {textOpen && (
        <Modal title={t('editWithTextEditor')} open footer={null} width={500} onCancel={() => setTextOpen(false)}>
          <Space orientation='vertical' size='middle' className='width-100'>
            <div>
              <div>{t('fullContent')}</div>
              <Input.TextArea
                id='background-text' rows={4} maxLength={500} value={v.terminalBackgroundText}
                onChange={e => set({ terminalBackgroundText: e.target.value })}
              />
            </div>
            <div>
              <div>{t('fontSize')}</div>
              <InputNumber
                className='width-100' min={12} max={200} value={get('terminalBackgroundTextSize')}
                onChange={n => n !== null && set({ terminalBackgroundTextSize: n })}
              />
            </div>
            <div>
              <div>{t('color')}</div>
              <ColorPicker
                showText value={get('terminalBackgroundTextColor')}
                onChange={c => set({ terminalBackgroundTextColor: c.toHexString() })}
              />
            </div>
            <div>
              <div>{t('fontFamily')}</div>
              <Input
                value={get('terminalBackgroundTextFontFamily')}
                onChange={e => set({ terminalBackgroundTextFontFamily: e.target.value })}
              />
            </div>
          </Space>
        </Modal>
      )}
    </div>
  )
}

/** A bookmark keeps its background only while it names an image path. */
function clean (v: V): V | undefined {
  return v.terminalBackgroundImagePath ? v : undefined
}
