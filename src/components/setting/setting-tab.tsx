/**
 * App settings, as data (electerm's setting-common / setting-terminal groups).
 * The control is inferred from the default value's type unless a row says
 * otherwise. Every change is saved immediately, like electerm.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { AutoComplete, Button, Form, Input, InputNumber, Popconfirm, Segmented, Select, Space, Switch, message } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { ActionsSlot, EditorActions } from './list-editor'
import * as api from '../../api'
import classnames from 'classnames'
import { languages, t } from '../../common/i18n'
import { isMac, terminalTypes } from '../../common/constants'
import defaultSetting from '../../common/default-setting'
import { useStore } from '../../store'
import { allThemes, updateConfig } from '../../store/data'
import ShortcutsTab from './shortcuts-tab'
import PasswordsTab from './passwords-tab'
import SettingSync from './setting-sync'
import ShortcutEdit from './shortcut-edit'
import { fromAccelerator, toAccelerator } from '../../common/key-combo'
import { isShortcutTaken } from '../../common/shortcuts'
import { tabTitle } from '../../store/tabs'
import TermBgConfig from './term-bg-config'
import Keywords from './keywords'
import SettingsJson from './settings-json'
import type { Config } from '../../types'
import { dropOptions } from '../terminal/file-drop'
import { DeepLinkControl, InstallCommand, LoginPassword } from './system-integration'

type Key = keyof Config & string
type Opt = { label: string, value: string | number }
interface Row {
  key: Key
  label?: string
  options?: () => Opt[]
  min?: number
  max?: number
  step?: number
  placeholder?: string
  multiline?: boolean
  /** free text with suggestions */
  suggest?: () => Opt[]
  hidden?: (c: Config) => boolean
  /** help text under the control */
  extra?: string
  /** a custom editor instead of the inferred control */
  render?: (value: never) => ReactNode
}
type R = Key | Row
interface Group { title: string, rows: R[] }

const opt = (xs: (string | number)[]) => () => xs.map(x => ({ label: t(String(x)), value: x }))

function shell (key: Key, platform: string): Row[] {
  return [{ key, label: platform }, { key: (key + 'Args') as Key, label: `${platform} ${t('settingsArguments')}` }]
}

const common: Group[] = [
  {
    title: 'settingsAppearance',
    rows: [
      { key: 'theme', label: 'applicationTheme', extra: 'Applies to the UI and the terminal.', options: () => allThemes().map(x => ({ label: x.name, value: x.id })) },
      { key: 'language', options: () => languages.map(l => ({ label: l.name, value: l.id })) },
      { key: 'leftSideBarIcons', options: opt(['newBookmark', 'bookmarks', 'quickConnect', 'terminalThemes', 'setting']) },
      { key: 'zoom', min: 0.5, max: 8, step: 0.1 },
      { key: 'opacity', min: 0.1, max: 1, step: 0.05, extra: 'Restart the app the first time you set opacity below 1.' },
      'useSystemTitleBar', 'screenReaderMode'
    ]
  },
  {
    title: 'settingsStartup',
    rows: [
      'restoreSessionOnStart',
      {
        key: 'onStartSessions',
        label: 'onStartBookmarks',
        hidden: c => c.restoreSessionOnStart,
        render: (v: string[] | string) => <StartSessions value={v} />
      },
      { key: 'initDefaultTabOnStart', hidden: c => c.restoreSessionOnStart },
      'checkUpdateOnStart', { key: 'allowMultiInstance', extra: 'Takes effect after a restart.' }, 'confirmBeforeExit'
    ]
  },
  {
    title: 'sessions',
    rows: [
      { key: 'quickConnectTemplate', placeholder: 'myUser@', extra: 'Prefills the SSH address in Quick Connect. Leave blank to start with an empty address.' },
      { key: 'enableGlobalProxy', label: `${t('global')} ${t('proxy')}` },
      { key: 'proxy', placeholder: 'socks5://127.0.0.1:1080' },
      { key: 'sshReadyTimeout', label: 'timeoutDesc', min: 100, step: 200 },
      { key: 'keepaliveInterval', label: t('keepaliveIntervalDesc') + ' (ms)', min: 0, step: 1000 },
      'keyword2FA', 'showHiddenFilesOnSftpStart', 'autoRefreshWhenSwitchToSftp'
    ]
  },
  {
    title: `${t('layout')} · ${t('keyboardShortcuts')}`,
    rows: [{ key: 'hotkey', label: 'hotkeyDesc', render: (v: string) => <HotkeySetting value={v} /> }, 'switchTabOnHover', 'doubleClickToOpenBookmark', 'disableTabIndex', 'onlyShowTitleInTab', 'autoDistributeTabsWhenLayoutChange']
  },
  {
    title: 'command',
    rows: [...shell('execWindows', 'Windows'), ...shell('execMac', 'macOS'), ...shell('execLinux', 'Linux')]
  },
  { title: 'settingsPrivacy', rows: ['hideIP', 'disableConnectionHistory', 'disableTransferHistory', { key: 'loginPassword', render: () => <LoginPassword /> }] },
  { title: 'advanced', rows: [{ key: 'customCss', multiline: true }, { key: 'debug', label: t('troubleShoot') + ' (DEBUG)' },
      { key: 'disableDeveloperTool', extra: 'Takes effect after a restart.' },
      { key: 'registerDeepLink', render: () => <DeepLinkControl /> },
      { key: 'installCommand', label: `${t('command')} · electerm (PATH)`, render: () => <InstallCommand /> }
    ]
  }
]

const terminal: Group[] = [
  {
    title: 'settingsAppearance',
    rows: [
      { key: 'fontFamily', render: (v: string) => <FontSelect value={v} /> },
      { key: 'fontSize', min: 5 },
      { key: 'cursorStyle', options: opt(['block', 'underline', 'bar']) },
      'cursorBlink'
    ]
  },
  {
    title: 'settingsKeyboardAndMouse',
    rows: [
      { key: 'rightClickBehavior', options: opt(['context', 'paste', 'passthrough']) },
      { key: 'dragDropBehavior', options: () => [{ label: t('ask'), value: 'ask' }, ...dropOptions()] },
      'rightClickSelectsWord', 'mouseEventsRequireAlt', 'disableShortcutBar', 'copyWhenSelect', 'disableConfirmForLargeClipboardContent', 'ctrlOrMetaOpenTerminalLink',
      { key: 'backspaceMode', label: 'terminalBackSpaceMode', options: () => ['^?', '^H'].map(x => ({ label: x, value: x })) },
      { key: 'shiftEnterMode', label: 'Shift+Enter', placeholder: t('examples') + ' · \\n (↵)' },
      'terminalWordSeparator'
    ]
  },
  {
    title: 'sessions',
    rows: [
      { key: 'terminalType', label: 'defaultTerminalType', suggest: () => terminalTypes.map(x => ({ label: x, value: x })) },
      { key: 'startDirectoryLocal', label: `${t('startDirectory')} (${t('local')})` },
      'showCmdSuggestions', 'restoreTerminalSessionOnReload', { key: 'remoteMonitorBarEnabled', label: 'monitorBar' }, 'sftpPathFollowSsh', 'sshSftpSplitView', 'autoReconnectTerminal',
      { key: 'scrollback', label: 'scrollBackDesc', min: 1000, step: 200 },
      'scrollOnEraseInDisplay',
      { key: 'rendererType', options: () => [{ label: 'webGL', value: 'canvas' }, { label: 'dom', value: 'dom' }] },
      { key: 'terminalBackgroundImagePath', label: 'terminalBackgroundImage', render: () => <TermBgSetting /> }
    ]
  },
  {
    title: 'keywordsHighlight',
    rows: [{ key: 'keywords', label: 'keyword', render: (v: Config['keywords']) => <Keywords value={v || []} /> }]
  },
  {
    title: 'settingsSessionLogs',
    rows: ['saveTerminalLogToFile', 'addTimeStampToTermLog', { key: 'sessionLogPath', label: 'terminalLogPath' }]
  }
]

const pages: Record<string, Group[]> = { common, terminal }
const row = (r: R): Row => typeof r === 'string' ? { key: r } : r

function Field ({ r, value }: { r: Row, value: unknown }) {
  const save = (v: unknown) => updateConfig({ [r.key]: v } as Partial<Config>)
  const def = (defaultSetting as Record<string, unknown>)[r.key]
  const id = 'setting-' + r.key
  if (r.render) return r.render(value as never)
  if (typeof def === 'boolean') return <Switch id={id} checked={!!value} onChange={save} />
  if (typeof def === 'number') {
    return <InputNumber id={id} value={value as number} min={r.min} max={r.max} step={r.step} onChange={v => v !== null && save(v)} />
  }
  if (r.options || Array.isArray(def)) {
    const mode = Array.isArray(def) ? (r.options ? 'multiple' : 'tags') : undefined
    return (
      <Select
        id={id} className='width-100' mode={mode} value={value} options={r.options?.()}
        onChange={save} showSearch optionFilterProp='label' popupMatchSelectWidth={false}
      />
    )
  }
  if (r.suggest) return <AutoComplete id={id} className='width-100' value={value as string} options={r.suggest()} onChange={save} />
  const C = r.multiline ? Input.TextArea : Input
  return <C id={id} value={value as string} rows={r.multiline ? 4 : undefined} placeholder={r.placeholder} onChange={e => save(e.target.value)} />
}

/** global show/hide hotkey, saved in accelerator spelling (Control+2) */
function HotkeySetting ({ value }: { value: string }) {
  async function save (combo: string) {
    const accel = combo && toAccelerator(combo, isMac)
    if (combo && !accel) return void message.error(t('hotkeyNotOk'))
    if (!(await api.setHotkey(accel))) return void message.error(t('hotkeyNotOk'))
    updateConfig({ hotkey: accel })
  }
  return <ShortcutEdit clearable value={fromAccelerator(value, isMac)} isTaken={c => isShortcutTaken(c, { binding: 'hotkey' })} onChange={save} />
}

/** bookmarks to open on start, or (a string) one workspace — electerm's start-session-select */
function StartSessions ({ value }: { value: string[] | string }) {
  const bookmarks = useStore(s => s.bookmarks)
  const workspaces = useStore(s => s.workspaces)
  const [tab, setTab] = useState(typeof value === 'string' && value ? 'workspaces' : 'bookmarks')
  const save = (v: string[] | string) => updateConfig({ onStartSessions: v })
  return (
    <Space.Compact className='width-100'>
      <Select
        className='start-sessions-kind' style={{ width: 140, flex: 'none' }} value={tab}
        options={[{ label: t('bookmarks'), value: 'bookmarks' }, { label: t('workspaces'), value: 'workspaces' }]}
        onChange={k => { setTab(k); save(k === 'bookmarks' ? [] : '') }}
      />
      {tab === 'bookmarks'
        ? <Select id='setting-onStartSessions' mode='multiple' style={{ flex: 1, minWidth: 0 }} placeholder={t('chooseBookmarks')} value={Array.isArray(value) ? value : []} onChange={save} showSearch optionFilterProp='label' options={bookmarks.map(b => ({ label: tabTitle(b), value: b.id }))} />
        : <Select style={{ flex: 1, minWidth: 0 }} allowClear placeholder={t('chooseWorkspace')} value={typeof value === 'string' && value ? value : undefined} onChange={v => save(v || '')} options={workspaces.map(w => ({ label: w.name, value: w.id }))} />}
    </Space.Compact>
  )
}

function TermBgSetting () {
  const config = useStore(s => s.config)
  return <TermBgConfig isGlobal value={config} onChange={p => p && updateConfig(p)} />
}

/** installed fonts, several allowed (the CSS font-family list) */
let fontCache: Promise<string[]> | null = null
function FontSelect ({ value }: { value: string }) {
  const [fonts, setFonts] = useState<string[]>([])
  useEffect(() => { (fontCache ||= api.fontFamilies().catch(() => [])).then(setFonts) }, [])
  return (
    <Select
      id='setting-fontFamily' mode='tags' className='width-100' placeholder={t('fontFamily')}
      value={(value || '').split(/, */).filter(Boolean)}
      onChange={(v: string[]) => updateConfig({ fontFamily: v.join(', ') })}
      options={fonts.map(f => ({ value: f, label: <span style={{ fontFamily: f }}>{f}</span> }))}
    />
  )
}

function Page ({ groups, config }: { groups: Group[], config: Config }) {
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const body = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const label = (r: Row) => t(r.label || r.key)
  const match = (r: Row) => !q || label(r).toLowerCase().includes(q) || r.key.toLowerCase().includes(q)
  const sections = groups.map((g, index) => ({
    title: g.title,
    index,
    rows: g.rows.map(row).filter(r => !r.hidden?.(config) && match(r))
  })).filter(g => g.rows.length)
  function reset () {
    const keys = groups.flatMap(g => g.rows.map(x => row(x).key))
    updateConfig(Object.fromEntries(keys.map(k => [k, (defaultSetting as Record<string, unknown>)[k]])) as Partial<Config>)
  }
  return (
    <>
      <EditorActions><div className='setting-search'>
        {mode === 'form' && <Input prefix={<SearchOutlined />} aria-label={t('searchSettings')} placeholder={t('searchSettings')} allowClear value={query} onChange={e => setQuery(e.target.value)} />}
        {mode === 'form' && !q && (
          <Select
            aria-label={t('settingsJumpToSection')} placeholder={t('settingsJumpToSection')} value={null} popupMatchSelectWidth={false}
            options={groups.map((g, i) => ({ value: i, label: t(g.title) }))}
            onChange={i => body.current?.querySelector(`#setting-section-${i}`)?.scrollIntoView()}
          />
        )}
        <Segmented
          value={mode} onChange={v => setMode(v as 'form' | 'json')}
          options={[{ value: 'form', label: t('settingsForm') }, { value: 'json', label: 'JSON' }]}
        />
      </div></EditorActions>
      {mode === 'json'
        ? <SettingsJson fields={groups.flatMap(g => g.rows.map(row))} config={config} />
        : (
          <Form labelWrap colon={false} labelAlign='start' labelCol={{ flex: '240px' }} wrapperCol={{ flex: '1' }} className='setting-form'>
            <div ref={body}>
              {sections.map(g => (
                <section key={g.title} id={'setting-section-' + g.index} className='setting-group'>
                  <h3>{t(g.title)}</h3>
                  {g.rows.map(r => (
                    <Form.Item key={r.key} label={label(r)} htmlFor={'setting-' + r.key} extra={r.extra}>
                      <Field r={r} value={config[r.key]} />
                    </Form.Item>
                  ))}
                </section>
              ))}
              {q && !sections.length && (
                <div className='item-list-empty' role='status'><SearchOutlined />{t('notFoundContent')}</div>
              )}
              {!q && (
                <div className='setting-reset'>
                  <Popconfirm title={t('resetSettingsConfirm')} okText={t('reset')} okButtonProps={{ danger: true }} onConfirm={reset}><Button danger>{t('resetPageDefaults')}</Button></Popconfirm>
                  <span className='setting-reset-hint'>{t('resetPageDefaultsHint')}</span>
                </div>
              )}
            </div>
          </Form>
          )}
    </>
  )
}

export default function SettingTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const config = useStore(s => s.config)
  const key = itemId || 'common'
  // the page's search / jump / view switch render in the sticky title row
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const items = ['common', 'settingSync', 'terminal', 'shortcuts', 'password']
  return (
    <div className='setting-row'>
      <div className='setting-col-left setting-col-left-narrow'>
        <div className='item-list'>
          {items.map(k => (
            <button key={k} type='button' className={classnames('item-list-unit', { active: k === key })} aria-pressed={k === key} onClick={() => onSelect(k)}>{t(k)}</button>
          ))}
        </div>
      </div>
      <div className='setting-col-right setting-preferences'>
        <div className='form-head'>
          <h3 className='setting-pane-title'>{t(key)}</h3>
          <div className='form-head-actions' ref={setSlot} />
        </div>
        <ActionsSlot.Provider value={slot}>
          {key === 'shortcuts'
            ? <ShortcutsTab />
            : key === 'password'
              ? <PasswordsTab />
              : key === 'settingSync' ? <SettingSync /> : <Page key={key} groups={pages[key]} config={config} />}
        </ActionsSlot.Provider>
      </div>
    </div>
  )
}
