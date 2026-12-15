/** Terminal themes: built-in, user and ~300 bundled iTerm themes. */
import { useEffect, useMemo, useState } from 'react'
import { Button, ColorPicker, Form, Input, Space, Tag, Tooltip, message } from 'antd'
import { CheckCircleFilled } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { builtinThemes, convertTheme, isColorDark, itermThemes, loadItermThemes, themeConfigKeys, themeToText, uiThemeConfigKeys } from '../../common/themes'
import { useStore } from '../../store'
import { addItem, delTheme, editItem, findTheme, setTheme } from '../../store/data'
import ListEditor, { EditorActions } from './list-editor'
import type { TerminalTheme } from '../../types'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'

function Swatches ({ th }: { th: TerminalTheme }) {
  const c = th.themeConfig
  return (
    <span className='theme-swatch' style={{ background: c.background }}>
      {['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'].map(k => <i key={k} style={{ background: c[k] }} />)}
    </span>
  )
}

function ColorField ({ value, onChange }: { value?: string, onChange?: (v: string) => void }) {
  return (
    <Space.Compact className='theme-color-field'>
      <ColorPicker size='small' value={value} onChangeComplete={c => onChange?.(c.toHexString())} />
      <Input size='small' value={value} onChange={e => onChange?.(e.target.value)} className='color-input' />
    </Space.Compact>
  )
}

/** selectionBackground / main-dark -> Selection background / Main dark */
const humanize = (k: string) => k.replace(/-/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, c => c.toUpperCase())

const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

/** A fake terminal painted with the colors being edited. */
function Preview ({ form }: { form: ReturnType<typeof Form.useForm>[0] }) {
  const v = (Form.useWatch(x => x, { form, preserve: true }) || {}) as Record<string, string>
  const c = (k: string) => v['t.' + k]
  // same size and face as real terminals, so readability can be judged here
  const { fontSize, fontFamily } = useStore(s => s.config)
  return (
    <div className='theme-preview' style={{ background: c('background'), color: c('foreground'), fontSize, fontFamily }}>
      <div><span style={{ color: c('green') }}>user@server</span>:<span style={{ color: c('blue') }}>~/project</span>$ git status</div>
      <div>On branch <span style={{ color: c('cyan') }}>main</span></div>
      <div><span style={{ color: c('red') }}>modified: app.ts</span>  <span style={{ color: c('yellow') }}>warn: 2</span>  <span style={{ color: c('magenta') }}>v1.4.2</span></div>
      <div><span style={{ color: c('green') }}>user@server</span>:<span style={{ color: c('blue') }}>~/project</span>$ ls -la</div>
      <div>
        <span style={{ color: c('blue'), fontWeight: 600 }}>src</span>{'  '}
        <span style={{ color: c('green'), fontWeight: 600 }}>build.sh</span>{'  '}
        <span style={{ color: c('cyan') }}>link</span>{'  '}
        <span style={{ background: c('selectionBackground') }}>selected</span>
      </div>
      <div className='theme-preview-colors'>
        <span className='theme-preview-colors-label' style={{ color: c('foreground') }}>{t('normalColors')}</span>
        {ansi.map(k => <i key={k} style={{ background: c(k) }} title={k} />)}
        <span className='theme-preview-colors-label' style={{ color: c('foreground') }}>{t('brightColors')}</span>
        {ansi.map(k => <i key={'b' + k} style={{ background: c('bright' + k[0].toUpperCase() + k.slice(1)) }} title={'bright ' + k} />)}
      </div>
      <div><span style={{ color: c('green') }}>user@server</span>:<span style={{ color: c('blue') }}>~/project</span>$ <span className='theme-preview-cursor' style={{ background: c('cursor') }} /></div>
    </div>
  )
}

/** A miniature app window painted with the UI colors being edited. */
function UiPreview ({ form }: { form: ReturnType<typeof Form.useForm>[0] }) {
  const v = (Form.useWatch(x => x, { form, preserve: true }) || {}) as Record<string, string>
  const u = (k: string) => v['u.' + k]
  const primaryText = isColorDark(u('primary')) === isColorDark(u('main')) ? u('text-light') : u('main')
  return (
    <div className='ui-preview' style={{ background: u('main'), color: u('text') }} aria-hidden>
      <div className='ui-preview-rail' style={{ background: u('main-dark') }}>
        <i style={{ background: u('text-light') }} /><i style={{ background: u('text-dark') }} /><i style={{ background: u('text-dark') }} />
      </div>
      <div className='ui-preview-body'>
        <div className='ui-preview-tabs' style={{ background: u('main-dark') }}>
          <span style={{ background: u('main'), color: u('text-light'), boxShadow: `inset 0 2px 0 ${u('primary')}` }}>
            <b style={{ background: u('success') }} />server
          </span>
          <span style={{ color: u('text-dark') }}><b style={{ background: u('error') }} />backup</span>
        </div>
        <div className='ui-preview-row' style={{ background: u('main-light'), color: u('text-light') }}>prod-web-01</div>
        <div className='ui-preview-row'>staging-db <span style={{ color: u('text-dark') }}>10.0.0.4</span></div>
        <div className='ui-preview-row' style={{ color: u('text-disabled') }}>offline-box</div>
        <div className='ui-preview-foot'>
          <span className='ui-preview-btn' style={{ background: u('primary'), color: primaryText }}>Connect</span>
          {(['info', 'success', 'warn', 'error'] as const).map(k => <span key={k} className='ui-preview-tag' style={{ color: u(k), borderColor: u(k) }}>{k}</span>)}
        </div>
      </div>
    </div>
  )
}

function ThemeForm ({ theme, onSaved }: { theme?: TerminalTheme, onSaved: (id: string) => void }) {
  const [form] = Form.useForm()
  const [text, setText] = useState('')
  // saving is the main action only once something was edited
  const [dirty, setDirty] = useState(false)
  useEffect(() => setDirty(false), [theme?.id])
  const current = useStore(s => s.config.theme)
  const readonly = !!theme?.readonly

  useEffect(() => {
    // a new theme starts from the one in use, so it matches the app's light / dark mode
    const base = theme || { ...(findTheme(current) || builtinThemes[0]), name: 'new theme' }
    form.setFieldsValue({ name: base.name, ...prefix(base.themeConfig, 't.'), ...prefix(base.uiThemeConfig, 'u.') })
    setText('')
  }, [theme?.id])

  const prefix = (o: Record<string, string>, p: string) => Object.fromEntries(Object.entries(o).map(([k, v]) => [p + k, v]))
  const collect = (v: Record<string, string>, p: string) => Object.fromEntries(
    Object.entries(v).filter(([k]) => k.startsWith(p)).map(([k, x]) => [k.slice(p.length), x])
  )

  async function save () {
    const v = form.getFieldsValue(true)
    const data = { name: v.name, themeConfig: collect(v, 't.'), uiThemeConfig: collect(v, 'u.') }
    if (theme && !readonly) {
      await editItem('terminalThemes', theme.id, data)
      onSaved(theme.id)
    } else {
      const id = uid()
      await addItem('terminalThemes', { ...data, id })
      onSaved(id)
    }
    message.success(t('saved'))
  }

  function importText () {
    const th = convertTheme(text)
    form.setFieldsValue({ name: th.name, ...prefix(th.themeConfig, 't.'), ...prefix(th.uiThemeConfig, 'u.') })
  }

  return (
    <div className='theme-form'>
      <EditorActions>
        <Button type='text' onClick={() => { writeText(themeToText({ ...form.getFieldsValue(true), themeConfig: collect(form.getFieldsValue(true), 't.'), uiThemeConfig: collect(form.getFieldsValue(true), 'u.') })); message.success(t('copied')) }}>{t('export')}</Button>
        {theme && !readonly && <Button danger onClick={() => { delTheme(theme.id); onSaved('') }}>{t('del')}</Button>}
        {theme && (theme.id === current
          ? <Tag className='theme-current-tag' icon={<CheckCircleFilled />}>{t('current')}</Tag>
          : <Button type={dirty ? 'default' : 'primary'} onClick={() => setTheme(theme.id)}>{t('apply')}</Button>)}
        <Button type={dirty || !theme ? 'primary' : 'default'} onClick={save}>{readonly || !theme ? t('saveAsNew') : t('save')}</Button>
      </EditorActions>
      <Form form={form} labelAlign='start' colon={false} labelWrap labelCol={{ flex: '176px' }} wrapperCol={{ flex: '1' }} disabled={false} onValuesChange={() => setDirty(true)}>
        <Form.Item name='name' label={t('themeName')}><Input className='theme-name-input' /></Form.Item>
        <details className='theme-preview-wrap' open>
          <summary>{t('preview')}</summary>
          <div className='theme-previews'>
            <figure><figcaption>{t('terminal')}</figcaption><Preview form={form} /></figure>
            <figure><figcaption>UI</figcaption><UiPreview form={form} /></figure>
          </div>
        </details>
        <div className='theme-cols'>
          <div>
            <h4>{t('terminal')}</h4>
            {themeConfigKeys.map(k => <Form.Item key={k} name={'t.' + k} label={<span title={k}>{humanize(k)}</span>}><ColorField /></Form.Item>)}
          </div>
          <div>
            <h4>UI</h4>
            {uiThemeConfigKeys.map(k => <Form.Item key={k} name={'u.' + k} label={<span title={k}>{humanize(k)}</span>}><ColorField /></Form.Item>)}
            <h4 className='mg2t'>{t('import')}</h4>
            <Input.TextArea rows={6} value={text} onChange={e => setText(e.target.value)} placeholder={'themeName=x\nmain=#000\nterminal:background=#000'} />
            <Button className='mg1t' disabled={!text} onClick={importText}>{t('import')}</Button>
          </div>
        </div>
      </Form>
    </div>
  )
}

export default function ThemeTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const user = useStore(s => s.terminalThemes)
  const current = useStore(s => s.config.theme)
  const [iterm, setIterm] = useState(itermThemes)
  useEffect(() => { loadItermThemes().then(setIterm) }, [])
  const items = useMemo(() => [...builtinThemes, ...user, ...iterm], [user, iterm])
  return (
    <ListEditor
      items={items}
      selectedId={itemId}
      onSelect={onSelect}
      newLabel={t('newTheme')}
      renderItem={th => (
        <span className='theme-item'>
          <Swatches th={th} />
          <span className='elli flex-1'>{th.name}</span>
          {th.id === current && <Tooltip title={t('appliedTheme')}><CheckCircleFilled className='theme-current-mark' aria-label={t('appliedTheme')} /></Tooltip>}
        </span>
      )}
    >
      <ThemeForm theme={findTheme(itemId)} onSaved={onSelect} />
    </ListEditor>
  )
}
