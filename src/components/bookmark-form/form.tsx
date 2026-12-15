/** Renders a bookmark form from config.ts, for any connection type. */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AutoComplete, Button, Checkbox, ColorPicker, Dropdown, Form, Input, InputNumber, Modal, Radio, Select, Space, Segmented, Switch, Tabs, TreeSelect, message
} from 'antd'
import type { InputRef } from 'antd'
import { DownOutlined, LockOutlined, MinusCircleOutlined, PlusOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { defaultBookmarkGroupId } from '../../common/constants'
import { uid } from '../../common/uid'
import { get, useStore } from '../../store'
import { bookmarksUnder, groupOfBookmark, rootGroups, saveBookmark, saveFolder } from '../../store/data'
import { applyInherited, cleanDefaults, folderDefaults, isUnset, parentDefaults, same, stripInherited } from '../../common/inherit'
import { addTab } from '../../store/tabs'
import { forms, defaults, type Field } from './config'
import TriggerEditor from '../triggers/editor'
import TermBgConfig from '../setting/term-bg-config'
import QuickCommandsField from './quick-commands-field'
import WatchersField from './watchers-field'
import { BrandIconSelect } from '../common/brand-icon'
import GenerateKeyModal from './generate-key'
import { closeSetting } from '../setting/open'
import type { Bookmark, BookmarkGroup, ConnectionType } from '../../types'

const types: ConnectionType[] = ['ssh', 'telnet', 'serial', 'local', 'ftp', 'web']

export function GroupSelect (props: { value?: string, onChange?: (v: string) => void }) {
  const groups = useStore(s => s.bookmarkGroups)
  const data = useMemo(() => {
    const map = new Map(groups.map(g => [g.id, g]))
    const node = (g: BookmarkGroup): object => ({
      value: g.id,
      title: g.title,
      children: (g.bookmarkGroupIds || []).map(id => map.get(id)).filter(Boolean).map(x => node(x!))
    })
    return rootGroups(groups).map(node)
  }, [groups])
  return <TreeSelect style={{ width: '100%' }} aria-label={t('bookmarkGroup')} {...props} treeData={data} />
}

function SerialPath (props: { value?: string, onChange?: (v: string) => void }) {
  const [ports, setPorts] = useState<{ value: string }[]>([])
  const load = () => api.serialList().then(l => setPorts(l.map(p => ({ value: p.path, label: p.manufacturer ? `${p.path} (${p.manufacturer})` : p.path }))))
  useEffect(() => { load() }, [])
  return <AutoComplete {...props} options={ports} onFocus={load} placeholder='/dev/ttyUSB0' />
}

function PrivateKey (props: { id?: string, value?: string, onChange?: (v: string) => void }) {
  const form = Form.useFormInstance()
  const [gen, setGen] = useState(false)
  // a saved key stays hidden until the user asks to see or replace it
  const [reveal, setReveal] = useState(!props.value)
  // the key comment is the label on the far side: the connection it was made for
  const comment = () => {
    const { username, host } = form.getFieldsValue(['username', 'host'])
    return username && host ? `${username}@${host}` : ''
  }
  async function pick () {
    const home = useStore.getState().appInfo.home
    const file = await openDialog({ defaultPath: home + '/.ssh', multiple: false })
    if (typeof file !== 'string') return
    try {
      props.onChange?.(await api.fs.readText('local', file))
    } catch (e) { message.error(String(e)) }
  }
  // content wins over the key file when both are set (save reads every store value,
  // mounted or not), so the switch decides which one is kept: picking "key file" stashes the content until switched back
  const [source, setSource] = useState<'content' | 'file'>(() => !props.value && form.getFieldValue('privateKeyPath') ? 'file' : 'content')
  const stash = useRef('')
  // the key just removed, so it can be put back until the bookmark is saved
  const removed = useRef('')
  function pickSource (v: 'content' | 'file') {
    setSource(v)
    if (v === 'file' && props.value) { stash.current = props.value; props.onChange?.('') }
    if (v === 'content' && !props.value && stash.current) props.onChange?.(stash.current)
  }
  return (
    <div className='key-sources'>
      <Segmented
        value={source} onChange={v => pickSource(v as 'content' | 'file')}
        options={[{ value: 'content', label: t('keyContent') }, { value: 'file', label: t('keyFile') }]}
      />
      {source === 'content'
        ? (
          <div className='key-source'>
            {props.value && !reveal
              ? (
                <div className='private-key-stored'>
                  <LockOutlined /><span className='flex-1'>{t('keyStored')}</span>
                  <Button size='small' onClick={() => setReveal(true)}>{t('show')}</Button>
                  <Dropdown trigger={['click']} placement='bottomRight' menu={{
                    items: [{ key: 'import', label: t('importFromFile') }, { key: 'gen', label: t('generate') }, { type: 'divider' }, { key: 'rm', danger: true, label: t('removeStoredKey') }],
                    onClick: ({ key }) => {
                      if (key === 'import') return pick()
                      if (key === 'gen') return setGen(true)
                      removed.current = props.value || ''; props.onChange?.(''); setReveal(true)
                    }
                  }}>
                    <Button size='small'>{t('keyActions')} <DownOutlined className='btn-chevron' /></Button>
                  </Dropdown>
                </div>
                )
              : <Input.TextArea id={props.id} value={props.value} onChange={e => props.onChange?.(e.target.value)} rows={4} placeholder='-----BEGIN OPENSSH PRIVATE KEY-----' spellCheck={false} className='font-mono' />}
            {!props.value && removed.current && (
              <div className='key-removed-note'>
                {t('keyRemovedNote')}
                <Button size='small' type='link' onClick={() => { props.onChange?.(removed.current); removed.current = ''; setReveal(false) }}>{t('undo')}</Button>
              </div>
            )}
            {/* once a key is stored these live in its Key actions menu */}
            {(!props.value || reveal) && <Space className='mg1t'>
              <Button onClick={pick}>{t('importFromFile')}</Button>
              <Button onClick={() => setGen(true)}>{t('generate')}</Button>
            </Space>}
          </div>
          )
        : (
          <div className='key-source'>
            <Form.Item name='privateKeyPath' noStyle><FilePath placeholder='~/.ssh/id_ed25519' /></Form.Item>
            {stash.current && <div className='key-source-note'>{t('keySourceSwitchNote')}</div>}
          </div>
          )}
      {gen && (
        <GenerateKeyModal
          open comment={comment()} onClose={() => setGen(false)}
          onGenerated={(r, passphrase) => {
            // content wins over path when both are set, so clear the pasted key
            props.onChange?.('')
            form.setFieldsValue({ privateKeyPath: r.privateKeyPath, ...(passphrase ? { passphrase } : {}) })
          }}
        />
      )}
    </div>
  )
}

/** Text input with a "pick file" button that fills in the path. */
function FilePath (props: { id?: string, value?: string, onChange?: (v: string) => void, placeholder?: string }) {
  async function pick () {
    const file = await openDialog({ defaultPath: useStore.getState().appInfo.home + '/.ssh', multiple: false })
    if (typeof file === 'string') props.onChange?.(file)
  }
  return (
    <Space.Compact className='width-100'>
      <Input id={props.id} value={props.value} placeholder={props.placeholder} onChange={e => props.onChange?.(e.target.value)} />
      <Button onClick={pick}>{t('selectFilePath')}</Button>
    </Space.Compact>
  )
}

/** Proxy URL, suggesting proxies other bookmarks already use. */
function ProxyInput (props: { value?: string, onChange?: (v: string) => void, placeholder?: string }) {
  const bookmarks = useStore(s => s.bookmarks)
  const options = useMemo(() => [...new Set(bookmarks.map(b => b.proxy).filter(Boolean))].map(value => ({ value: value! })), [bookmarks])
  return <AutoComplete {...props} options={options} allowClear />
}

let algorithms: Promise<Record<string, string[]>> | undefined
/** Ordered algorithm preference list; empty = library defaults. */
function Algorithms (props: { name: string, value?: string[], onChange?: (v: string[]) => void }) {
  const [opts, setOpts] = useState<string[]>([])
  useEffect(() => {
    algorithms ||= api.sshAlgorithms()
    algorithms.then(a => setOpts(a[props.name] || []))
  }, [props.name])
  return (
    <Select
      mode='tags'
      value={props.value}
      onChange={props.onChange}
      options={opts.map(value => ({ value }))}
      placeholder={t('default')}
      allowClear
    />
  )
}

type Column = [field: string, label: string, kind: 'input' | 'number' | 'password' | 'textarea' | 'select', options?: { label: string, value: string }[]]

/** Form.List editor for arrays of small objects. */
function ListField ({ name, columns, blank }: { name: string, columns: Column[], blank: object }) {
  const control = (kind: Column[2], options?: Column[3]) => {
    switch (kind) {
      case 'number': return <InputNumber />
      case 'password': return <Input.Password />
      case 'textarea': return <Input.TextArea rows={1} />
      case 'select': return <Select options={options} popupMatchSelectWidth={false} />
      default: return <Input />
    }
  }
  return (
    <Form.List name={name}>
      {(fields, { add, remove }) => (
        <>
          {fields.map(({ key, name: i }) => (
            <Space key={key} align='baseline' wrap className='list-field-row'>
              {columns.map(([field, label, kind, options]) => (
                <Form.Item key={field} name={[i, field]} label={t(label)}>
                  {control(kind, options)}
                </Form.Item>
              ))}
              <MinusCircleOutlined onClick={() => remove(i)} />
            </Space>
          ))}
          <Button type='dashed' onClick={() => add({ ...blank })} icon={<PlusOutlined />}>{t('add')}</Button>
        </>
      )}
    </Form.List>
  )
}

export const blankTunnel = { sshTunnel: 'forwardLocalToRemote', sshTunnelLocalHost: '127.0.0.1', sshTunnelLocalPort: 12200, sshTunnelRemoteHost: '127.0.0.1', sshTunnelRemotePort: 12300 }
export const tunnelKinds = [
  { value: 'forwardLocalToRemote', label: 'L: local → remote' },
  { value: 'forwardRemoteToLocal', label: 'R: remote → local' },
  { value: 'dynamicForward', label: 'D: socks (local)' },
  { value: 'remoteDynamicForward', label: 'R: socks (remote)' }
]

/** short values don't need the full form width */
const shortFields = ['title', 'category', 'icon', 'username', 'authType', 'password', 'passphrase', 'encode', 'envLang', 'term', 'profile', 'baudRate', 'dataBits', 'stopBits', 'parity']

function renderInput (f: Field, profiles: { id: string, name: string }[]) {
  const opts = f.options?.map(o => typeof o === 'object' ? o : { label: t(String(o)), value: o })
  switch (f.type) {
    case 'password': return <Input.Password />
    case 'number': return <InputNumber className='width-100' placeholder={f.placeholder} />
    case 'textarea': return <Input.TextArea autoSize={{ minRows: 3, maxRows: 8 }} placeholder={f.placeholder} />
    case 'switch': return <Switch />
    case 'select': return <Select options={opts} showSearch />
    case 'autocomplete': return <AutoComplete options={f.options?.map(o => ({ value: String(o) }))} placeholder={f.placeholder} />
    case 'privateKey': return <PrivateKey />
    case 'filePath': return <FilePath placeholder={f.placeholder} />
    case 'proxy': return <ProxyInput placeholder={f.placeholder} />
    case 'algorithms': return <Algorithms name={f.name} />
    case 'color': return <ColorPicker allowClear showText={c => c.cleared ? t('none') : c.toHexString()} presets={[{ label: '', colors: ['#0088cc', '#06D6A0', '#FFD166', '#EF476F', '#E55934', '#9b59b6'] }]} />
    case 'icon': return <BrandIconSelect />
    case 'group': return <GroupSelect />
    case 'profile': return <Select options={profiles.map(p => ({ label: p.name, value: p.id }))} />
    case 'serialPath': return <SerialPath />
    case 'hops': return <ListField name={f.name} blank={{ port: 22 }} columns={[['host', 'host', 'input'], ['port', 'port', 'number'], ['username', 'username', 'input'], ['password', 'password', 'password'], ['privateKey', 'privateKey', 'textarea'], ['privateKeyPath', 'privateKeyPath', 'input'], ['passphrase', 'passphrase', 'password']]} />
    case 'tunnels': return <ListField name={f.name} blank={blankTunnel} columns={[['sshTunnel', 'sshTunnel', 'select', tunnelKinds], ['sshTunnelLocalHost', 'local host', 'input'], ['sshTunnelLocalPort', 'local port', 'number'], ['sshTunnelRemoteHost', 'remote host', 'input'], ['sshTunnelRemotePort', 'remote port', 'number'], ['name', 'name', 'input']]} />
    case 'triggers': return <TriggerEditor />
    case 'quickCommands': return <QuickCommandsField />
    case 'watchers': return <WatchersField />
    case 'terminalBackground': return <TermBgConfig />
    case 'scripts': return <ListField name={f.name} blank={{ delay: 500 }} columns={[['script', 'script', 'input'], ['delay', 'delay', 'number']]} />
    default: return <Input placeholder={f.placeholder} />
  }
}

const toHex = (c: unknown): string | undefined => typeof c === 'string' ? c : (c as { toHexString?: () => string } | undefined)?.toHexString?.()

/**
 * `bookmark`: edit it (none = a new one, in folder `groupId`).
 * `group`: edit that folder's defaults instead, the values its bookmarks inherit.
 */
export default function BookmarkForm ({ bookmark, group, groupId, onSaved, title }: {
  bookmark?: Bookmark, group?: BookmarkGroup, groupId?: string, onSaved: (id: string) => void, title: string
}) {
  const [form] = Form.useForm()
  // the panel never unmounts, so focus host each time a new-bookmark form is shown
  const visible = useStore(s => s.setting.open && s.setting.tab === 'bookmarks')
  const hostRef = useRef<InputRef>(null)
  useEffect(() => {
    if (!visible || bookmark || group) return
    const id = setTimeout(() => hostRef.current?.focus(), 120)
    return () => clearTimeout(id)
  }, [visible, bookmark?.id, group?.id, groupId])
  const profiles = useStore(s => s.profiles)
  const groups = useStore(s => s.bookmarkGroups)
  const [type, setType] = useState<ConnectionType>(bookmark?.type || 'ssh')
  const values = Form.useWatch([], form) as Partial<Bookmark> | undefined
  const category = Form.useWatch('category', { form, preserve: true }) as string | undefined
  const inherit = Form.useWatch('inherit', { form, preserve: true }) !== false
  // what the chosen folder hands down; a folder's own form shows what its parents hand it
  const inherited = useMemo(() => group ? parentDefaults(groups, group.id) : folderDefaults(groups, category), [groups, category, group])
  const shownInherited = useRef<Partial<Bookmark>>({})

  useEffect(() => {
    form.resetFields()
    if (group) {
      setType(group.defaults?.type || 'ssh')
      form.setFieldsValue({ ...applyInherited(group.defaults || {}, parentDefaults(get().bookmarkGroups, group.id)), folderTitle: group.title })
      return
    }
    const cat = (bookmark && groupOfBookmark(bookmark.id)?.id) || groupId || defaultBookmarkGroupId
    const inh = folderDefaults(get().bookmarkGroups, cat)
    const ty = bookmark?.type || get().bookmarkGroups.find(g => g.id === cat)?.defaults?.type || 'ssh'
    setType(ty)
    shownInherited.current = inh
    form.setFieldsValue({ ...defaults[ty], ...applyInherited(bookmark || {}, inh), category: cat, inherit: bookmark?.inherit !== false })
  }, [bookmark?.id, group?.id, groupId])

  function switchType (ty: ConnectionType) {
    setType(ty)
    form.setFieldsValue(group ? form.getFieldsValue() : { ...defaults[ty], ...form.getFieldsValue() })
  }

  // moved to another folder: fields still showing the old folder's value follow the new one
  function onValuesChange (changed: { category?: string }) {
    if (group || !('category' in changed) || !inherit) return
    const prev = shownInherited.current as Record<string, unknown>
    const next = folderDefaults(get().bookmarkGroups, changed.category) as Record<string, unknown>
    const cur = { ...form.getFieldsValue(true), color: toHex(form.getFieldValue('color')) }
    const patch: Record<string, unknown> = {}
    for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      if (isUnset(cur[k]) || same(cur[k], prev[k])) patch[k] = k in next ? next[k] : (defaults[type] as Record<string, unknown>)[k]
    }
    form.setFieldsValue(patch)
    shownInherited.current = next
  }

  /** the field shows its folder's value (and saving keeps it linked) */
  const fromFolder = (name: string) => inherit && name in inherited &&
    same(name === 'color' ? toHex(values?.color) : (values as Record<string, unknown> | undefined)?.[name], (inherited as Record<string, unknown>)[name])
  const label = (f: Field) => fromFolder(f.name)
    ? <>{t(f.label)}<span className='inherited-tag' title={t('inheritedFromFolder')}>{t('fromFolder')}</span></>
    : t(f.label)

  async function submit (mode: 'save' | 'saveAndConnect' | 'connect' | 'applyToAll') {
    // buttons stay enabled; a missing required field is pointed at instead
    try { await form.validateFields() } catch (e) {
      const f = (e as { errorFields?: { name: (string | number)[] }[] }).errorFields?.[0]
      if (f) form.scrollToField(f.name, { focus: true, block: 'center' })
      return
    }
    // all values, including tabs never opened (validateFields only returns mounted ones)
    const v = form.getFieldsValue(true)
    const { category, color, folderTitle, ...rest } = v
    if (group) {
      const save = async (all: boolean) => {
        await saveFolder(group.id, { title: folderTitle?.trim() || group.title, defaults: cleanDefaults(stripInherited({ ...rest, color: toHex(color), type }, parentDefaults(get().bookmarkGroups, group.id))) }, all)
        message.success(t('saved'))
        onSaved('g:' + group.id)
      }
      if (mode !== 'applyToAll') return save(false)
      return Modal.confirm({
        title: t('saveAndApplyToAll'),
        content: t('applyToAllConfirm').replace('{n}', String(bookmarksUnder(group.id).length)),
        onOk: () => save(true)
      })
    }
    const b: Bookmark = {
      ...bookmark,
      ...rest,
      color: toHex(color),
      type,
      id: bookmark?.id || uid()
    }
    if (mode !== 'connect') {
      await saveBookmark(stripInherited(b, folderDefaults(get().bookmarkGroups, category)), category)
      message.success(t('saved'))
      onSaved(b.id)
    }
    if (mode !== 'save') {
      addTab(b)
      closeSetting()
    }
  }

  const rules = (f: Field) => f.required && !group ? [{ required: true, message: t(f.label) + ' required' }] : undefined
  const tabs = forms[type].map(tab => {
    const shown = tab.fields.filter(f => (!f.when || f.when(values || {})) && !(group && f.type === 'group'))
    // host and port share one row: "host [ port ]"
    const port = shown.find(f => f.name === 'port')
    const pairPort = port && shown.some(f => f.name === 'host')
    return {
    key: tab.key,
    label: t(tab.label),
    children: shown.filter(f => !(pairPort && f === port)).map(f => (
      pairPort && f.name === 'host'
        ? (
          <Form.Item key='host' label={label(f)} htmlFor='host' required={!group}>
            <div className='host-port-row'>
              <Form.Item name='host' noStyle rules={rules(f)}><Input ref={hostRef} placeholder={f.placeholder} /></Form.Item>
              <label className='host-port-label' htmlFor='port'>{t('port')}{fromFolder('port') && <span className='inherited-tag' title={t('inheritedFromFolder')}>{t('fromFolder')}</span>}</label>
              <Form.Item name='port' noStyle rules={rules(port!)}><InputNumber className='host-port-input' min={1} max={65535} /></Form.Item>
            </div>
          </Form.Item>
          )
        : ['hops', 'tunnels', 'scripts'].includes(f.type)
        ? <Form.Item key={f.name} label={label(f)}>{renderInput(f, profiles)}</Form.Item>
        : (
          [f.name === 'title' && shown[0] !== f && <h4 key='details-heading' className='form-section-title'>{t('bookmarkDetails')}</h4>,
          <Form.Item
            key={f.name}
            name={f.name}
            label={label(f)}
            className={classnames({ 'short-field': shortFields.includes(f.name), 'form-section-start': f.name === 'title' && shown[0] !== f })}
            rules={rules(f)}
            extra={f.extra}
            valuePropName={f.type === 'switch' ? 'checked' : 'value'}
          >
            {renderInput(f, profiles)}
          </Form.Item>]
          )
    ))
    }
  })

  return (
    <div className='bookmark-form'>
      <div className='form-head'>
        <h3 className='setting-pane-title'>{bookmark && <span className='tree-item-type form-head-type'>{t(type)}</span>}{title}</h3>
        {/* same buttons, same order, same primary (Save) in both modes */}
        {group
          ? <Button onClick={() => submit('applyToAll')}>{t('saveAndApplyToAll')}</Button>
          : <>
            <Button type='text' onClick={() => submit('connect')}>{t('connectWithoutSaving')}</Button>
            <Button onClick={() => submit('saveAndConnect')}>{t('saveAndConnect')}</Button>
          </>}
        <Button type='primary' onClick={() => submit('save')}>{t('save')}</Button>
      </div>
      {group && <p className='folder-form-hint'>{t('folderDefaultsHint')}</p>}
      {!bookmark && (
        <Radio.Group className='bookmark-form-type' value={type} onChange={e => switchType(e.target.value)} optionType='button' buttonStyle='solid'
          options={types.map(x => ({ label: t(x), value: x }))}
        />
      )}
      <Form form={form} onValuesChange={onValuesChange} labelAlign='start' colon={false} requiredMark={false} labelCol={{ flex: '176px' }} wrapperCol={{ flex: '1' }} labelWrap preserve>
        {group && <Form.Item name='folderTitle' label={t('folderName')} className='short-field'><Input /></Form.Item>}
        {/* shown once the folder has something to hand down, or to turn it back on */}
        {!group && (Object.keys(inherited).length > 0 || !inherit) && (
          <Form.Item name='inherit' valuePropName='checked' className='inherit-check' extra={inherit ? t('inheritFolderSettingsHint') : undefined}>
            <Checkbox>{t('inheritFolderSettings')}</Checkbox>
          </Form.Item>
        )}
        <Tabs items={tabs} />
      </Form>
    </div>
  )
}
