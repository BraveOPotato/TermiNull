/**
 * Settings page: sync to github / gitee gist, a custom server, electerm cloud
 * or WebDAV, plus full-data export / import (electerm setting-sync/*).
 */
import { useState } from 'react'
import { Alert, Button, Checkbox, Form, Input, Modal, Select, Space, Spin, Switch, Tabs, message } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, DiffOutlined, ExportOutlined, ImportOutlined, LoadingOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import {
  CLOUD_API, SYNC_DATA, SYNC_TYPES, type CompareRow, type SyncType,
  compareSync, downloadSync, exportAllData, importAllData, syncRequest, testSync,
  toggleDataSelected, updateSyncSetting, uploadSync
} from '../../store/sync'

const helpUrls: Record<SyncType, string> = {
  gitee: 'https://gitee.com/github-zxdong262/electerm/wikis/Create%20personal%20access%20token?sort_id=3028409',
  github: 'https://github.com/electerm/electerm/wiki/Create-personal-access-token',
  custom: 'https://github.com/electerm/electerm/wiki/Custom-sync-server',
  cloud: 'https://sync.electerm.org',
  webdav: 'https://github.com/electerm/electerm/wiki/WebDAV-sync'
}

const providerNames: Record<SyncType, string> = {
  github: 'GitHub',
  gitee: 'Gitee',
  custom: 'Custom',
  cloud: 'Cloud',
  webdav: 'WebDAV'
}

const intervals = [0, 5, 10, 15, 30, 60, 120, 360, 720, 1440].map(v => ({
  value: v,
  label: v === 0 ? t('autoSyncOnChange') : v < 60 ? `${v} ${t('minutes')}` : `${v / 60} ${t('hours')}`
}))

const fmt = (ms?: number) => ms ? new Date(ms).toLocaleString() : '-'
const errMsg = (e: unknown) => message.error(String((e as Error)?.message || e))

function originOf (url: string) {
  try { return new URL(url).origin } catch { return '' }
}

function SyncForm ({ type }: { type: SyncType }) {
  const ss = (useStore(st => st.config.syncSetting) || {}) as Record<string, string | number | boolean>
  const dir = useStore(st => st.syncing[type])
  const status = useStore(st => st.syncServerStatus[type])
  const [form] = Form.useForm()
  const serverUrl = Form.useWatch('serverUrl', form) as string | undefined
  const [loading, setLoading] = useState(false)
  const [diff, setDiff] = useState<CompareRow[] | null>(null)
  const v = (k: string) => ss[type + k]
  const ready = !!syncRequest(type)
  const isCustom = type === 'custom'

  async function onSave (r: Record<string, string | boolean>) {
    const up: Record<string, string | boolean> = {
      [type + 'SyncPassword']: r.syncPassword || '',
      [type + 'Proxy']: r.proxy || ''
    }
    if (type !== 'webdav') up[type + 'AccessToken'] = r.token || ''
    if (r.gistId) up[type + 'GistId'] = r.gistId
    if (type === 'cloud') Object.assign(up, { cloudGistId: 'cloud', cloudApiUrl: r.apiUrl || CLOUD_API })
    if (isCustom) up.customApiUrl = r.apiUrl || ''
    if (type === 'webdav') {
      Object.assign(up, { webdavServerUrl: r.serverUrl || '', webdavUsername: r.username || '', webdavPassword: r.password || '', webdavSkipVerify: !!r.skipVerify })
    }
    await updateSyncSetting(up)
    try {
      await testSync(type)
      message.success(t('saved'))
    } catch (e) { errMsg(e) }
  }

  async function reload (compare: boolean) {
    setLoading(true)
    try {
      if (compare) setDiff(await compareSync(type))
      else { await compareSync(type); setDiff(null) }
    } catch (e) { errMsg(e) }
    setLoading(false)
  }

  const label = (name: string) => (
    <span>{name} <a href={helpUrls[type]} target='_blank' rel='noreferrer'>?</a></span>
  )
  const trim = (x?: string) => x ? x.trim() : ''
  const isHttp = (serverUrl || '').trim().toLowerCase().startsWith('http://')

  return (
    <Form
      form={form} layout='vertical' className='form-wrap sync-form' onFinish={onSave}
      initialValues={{
        token: v('AccessToken'), gistId: v('GistId'), syncPassword: v('SyncPassword'), proxy: v('Proxy'),
        apiUrl: v('ApiUrl'), serverUrl: v('ServerUrl'), username: v('Username'), password: v('Password'), skipVerify: !!v('SkipVerify')
      }}
      onValuesChange={ch => {
        // credentials are bound to the server they were typed for
        if ('serverUrl' in ch && originOf(String(ch.serverUrl || '')) !== originOf(String(v('ServerUrl') || ''))) {
          form.setFieldsValue({ username: '', password: '', skipVerify: false })
        }
      }}
    >
      {type === 'gitee' && (
        <Alert type='warning' showIcon className='mg1b' title={<span>Gitee data sync is not recommended. <a href='https://github.com/electerm/electerm/wiki/gitee-data-sync-warning' target='_blank' rel='noreferrer'>wiki</a></span>} />
      )}
      {type === 'cloud' && <p><a href='https://sync.electerm.org' target='_blank' rel='noreferrer'>https://sync.electerm.org [Beta]</a></p>}
      {(isCustom) && (
        <Form.Item label={label('API URL')} name='apiUrl' normalize={trim} rules={[{ required: true }, { max: 200 }]}>
          <Input placeholder='https://example.com/api/sync' id='sync-input-apiUrl-custom' />
        </Form.Item>
      )}
      {type === 'webdav'
        ? (
          <>
            <Form.Item label={label('WebDAV server URL')} name='serverUrl' normalize={trim} rules={[{ required: true }, { max: 500 }]}>
              <Input placeholder='https://dav.example.com/remote.php/dav/files/me' id='sync-input-webdav-serverUrl' />
            </Form.Item>
            <Form.Item label={label(t('username'))} name='username' normalize={trim} rules={[{ required: true }, { max: 200 }]}>
              <Input placeholder='WebDAV username' id='sync-input-webdav-username' />
            </Form.Item>
            {!isHttp && (
              <Form.Item label='Skip SSL verify' name='skipVerify' valuePropName='checked'>
                <Switch />
              </Form.Item>
            )}
            <Form.Item label={label(t('password'))} name='password' normalize={trim} rules={[{ required: true }, { max: 200 }]}>
              <Input.Password placeholder='WebDAV password' id='sync-input-webdav-password' />
            </Form.Item>
          </>
          )
        : (
          <Form.Item label={label(isCustom ? 'JWT Secret' : 'token')} name='token' normalize={trim} rules={[{ required: true }, { max: 1100 }]}>
            <Input.Password placeholder={isCustom ? 'JWT Secret' : type + ' access token'} id={'sync-input-token-' + type} />
          </Form.Item>
          )}
      {(type === 'github' || type === 'gitee' || isCustom) && (
        <Form.Item label={label(isCustom ? 'User ID' : 'gist')} name='gistId' normalize={trim} rules={[{ required: !isCustom }, { max: 100 }]}>
          <Input placeholder={isCustom ? 'User ID' : type + ' gist id'} id={'sync-input-gistId-' + type} />
        </Form.Item>
      )}
      <Form.Item label={label(t('encrypt') + ' ' + t('password'))} name='syncPassword' normalize={trim} rules={[{ max: 100 }]}>
        <Input.Password placeholder={type + ' ' + t('encrypt') + ' ' + t('password')} id={'sync-input-syncPassword-' + type} />
      </Form.Item>
      <Form.Item label='Proxy' name='proxy' normalize={trim} rules={[{ max: 200 }]}>
        <Input placeholder='socks5://127.0.0.1:1080' id={'sync-input-proxy-' + type} />
      </Form.Item>
      <Space wrap className='sync-form-actions'>
        <Button type='primary' htmlType='submit' icon={<SaveOutlined />} className='sync-btn-save'>{t('save')}</Button>
        <Button disabled={!ready} loading={dir === 'up'} icon={<ArrowUpOutlined />} className='sync-btn-up' onClick={() => uploadSync(type).then(ok => ok && message.success(t('uploadSettings')), errMsg)}>{t('uploadSettings')}</Button>
        <Button disabled={!ready} loading={dir === 'down'} icon={<ArrowDownOutlined />} className='sync-btn-down' onClick={() => downloadSync(type).then(() => message.success(t('downloadSettings')), errMsg)}>{t('downloadSettings')}</Button>
        {v('Url') ? <a href={String(v('Url'))} target='_blank' rel='noreferrer'>Check gist</a> : null}
      </Space>
      <p>{t('sync')}: {fmt(v('LastSyncTime') as number)}</p>
      <div className='sync-server-status'>
        <span className='mg1r'>{t('syncServerDataStatus')}:</span>
        {status
          ? <><b className='mg1r'>{fmt(status.lastSyncTime)}</b>{t('from')}: <b className='mg1r'>{status.deviceName}</b><b className='mg1r'>(v{status.electermVersion})</b></>
          : '- '}
        {ready && (loading
          ? <LoadingOutlined />
          : <>
            <Button type='text' size='small' icon={<ReloadOutlined />} aria-label={t('refresh')} title={t('refresh')} onClick={() => reload(false)} />
            <Button type='text' size='small' icon={<DiffOutlined />} onClick={() => diff ? setDiff(null) : reload(true)}>{t('compare')}</Button>
          </>)}
      </div>
      {diff && (
        <div className='sync-diff-text mg1t'>
          {diff.length === 0 && <p>{t('dataInSync')}</p>}
          {diff.map(r => (
            <p key={r.name} className='mg0'>
              {r.encrypted
                ? `${t('remote')}: ${t(r.name)} 🔒 (${t('encrypt')} ${t('password')}?)`
                : `${t('remote')}: ${r.remote} ${t(r.name)}, ${t('local')}: ${r.local} ${t(r.name)}`}
              {!r.encrypted && r.remote !== r.local && <span className='color-dark'> -&gt; {t(r.remote > r.local ? 'download' : 'upload')} ?</span>}
            </p>
          ))}
        </div>
      )}
    </Form>
  )
}

export default function SettingSync () {
  const ss = (useStore(st => st.config.syncSetting) || {}) as Record<string, string | number | boolean>
  const sel = String(useStore(st => st.config.dataSyncSelected) || 'all')
  const busy = useStore(st => Object.keys(st.syncing).length > 0)
  const [type, setType] = useState<SyncType>('github')
  const selected = sel === 'all' ? Object.keys(SYNC_DATA) : sel.split(',')

  function setAuto (on: boolean) {
    if (!on) return updateSyncSetting({ autoSync: false })
    // the same warning as a manual upload without a sync password
    Modal.confirm({
      title: t('autoSync'),
      content: t('unencryptedSyncDetails'),
      okButtonProps: { danger: true },
      autoFocusButton: 'cancel',
      onOk: () => updateSyncSetting({ autoSync: true })
    })
  }

  return (
    <div className='setting-sync'>
      <div className='sync-data-transport'>
        <Space wrap>
          <Button icon={<ExportOutlined />} onClick={() => exportAllData().catch(errMsg)}>{t('export')}</Button>
          <Button icon={<ImportOutlined />} onClick={() => importAllData().catch(errMsg)}>{t('importFromFile')}</Button>
          <span className='mg2l'>{t('autoSync')}</span>
          <Switch checked={!!ss.autoSync} onChange={setAuto} className='sync-auto-switch' />
          {!!ss.autoSync && (
            <>
              <Select size='small' style={{ width: 170 }} value={Number(ss.autoSyncInterval || 0)} options={intervals} onChange={x => updateSyncSetting({ autoSyncInterval: x })} />
              <Select
                size='small' style={{ width: 170 }} value={String(ss.autoSyncDirection || 'upload')}
                options={[{ value: 'upload', label: t('uploadSettings') }, { value: 'download', label: t('downloadSettings') }]}
                onChange={x => updateSyncSetting({ autoSyncDirection: x })}
              />
            </>
          )}
        </Space>
      </div>
      <Spin spinning={busy}>
        <Tabs activeKey={type} onChange={k => setType(k as SyncType)} items={SYNC_TYPES.map(k => ({ key: k, label: providerNames[k] }))} />
        <SyncForm key={type} type={type} />
        <div className='sync-data-selection'>
          {Object.keys(SYNC_DATA).map(k => (
            <Checkbox key={k} checked={selected.includes(k)} onChange={() => toggleDataSelected(k)}>{t(k)}</Checkbox>
          ))}
        </div>
      </Spin>
    </div>
  )
}
