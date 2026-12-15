/** settings rows that change the OS, not the config: url scheme handlers, `electerm` on PATH */
import { useEffect, useState } from 'react'
import { Button, Input, Space, Tag, Tooltip, message } from 'antd'
import { CheckCircleOutlined, CloseCircleOutlined, WarningOutlined } from '@ant-design/icons'
import * as api from '../../api'
import { t } from '../../common/i18n'

function useAction<T> (load: () => Promise<T>) {
  const [value, setValue] = useState<T | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => { load().then(setValue, () => {}) }, [])
  async function run (fn: () => Promise<T>, ok: string) {
    setLoading(true)
    try {
      setValue(await fn())
      message.success(ok)
    } catch (e) {
      message.error(String(e))
    } finally { setLoading(false) }
  }
  return { value, loading, run }
}

export function DeepLinkControl () {
  const { value: st, loading, run } = useAction(() => api.deepLink('status'))
  const vals = Object.values(st || {})
  const tags = (
    <Space size='small' wrap>
      {Object.entries(st || {}).map(([p, on]) => (
        <Tag key={p} color={on ? 'success' : 'default'} icon={on ? <CheckCircleOutlined /> : <CloseCircleOutlined />}>{p}://</Tag>
      ))}
    </Space>
  )
  return (
    <Tooltip title={tags}>
      <Space className='deep-link-btns'>
        {!vals.every(Boolean) && <Button type='primary' loading={loading} onClick={() => run(() => api.deepLink('register'), t('registerDeepLink'))}>{t('registerDeepLink')}</Button>}
        {vals.some(Boolean) && <Button danger loading={loading} onClick={() => run(() => api.deepLink('unregister'), t('unregisterDeepLink'))}>{t('unregisterDeepLink')}</Button>}
      </Space>
    </Tooltip>
  )
}

export function InstallCommand () {
  const { value: s, loading, run } = useAction(() => api.installCommand('status'))
  if (!s) return null
  return (
    <div className='install-command'>
      <Space size='small' wrap className='pd1b'>
        <Tag color={s.installed ? 'success' : 'default'} icon={s.installed ? <CheckCircleOutlined /> : <CloseCircleOutlined />}>
          {s.installed ? t('installed') : s.stale ? 'Outdated' : 'Not installed'}
        </Tag>
        {s.blocked && <Tag color='error' icon={<WarningOutlined />}>Blocked</Tag>}
        <span className='color-dark'>{s.binDir}</span>
      </Space>
      {s.stale && <div className='pd1b'><WarningOutlined /> This command points somewhere else now. Install again to update it.</div>}
      {s.blocked && <div className='pd1b'><WarningOutlined /> A terminull command that is not from this app is already there.</div>}
      {s.installed && !s.inPath && <div className='pd1b'><WarningOutlined /> {s.binDir} is not in your PATH. Add it to PATH so the command can be found.</div>}
      <Space>
        {!s.installed && !s.blocked && <Button type='primary' loading={loading} onClick={() => run(() => api.installCommand('install'), `terminull · ${t('installed')}`)}>{t('install')}</Button>}
        {(s.installed || s.stale) && <Button danger loading={loading} onClick={() => run(() => api.installCommand('uninstall'), `${t('uninstall')} terminull`)}>{t('uninstall')}</Button>}
      </Space>
    </div>
  )
}

/** set / change / remove the login password (electerm setting-panel/login-password.jsx) */
export function LoginPassword () {
  const [value, setValue] = useState('')
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { api.authState().then(s => setOn(s.required), () => {}) }, [])
  async function save (password: string) {
    try {
      await api.authSetPassword(password)
      setOn(!!password)
      setValue('')
      message.success(t('saved'))
    } catch (e) { message.error(String(e)) }
  }
  return (
    <Space.Compact className='width-100'>
      <Input.Password id='setting-loginPassword' value={value} placeholder={on ? '••••••' : t('password')} onChange={e => setValue(e.target.value)} onPressEnter={() => value && save(value)} />
      <Button type='primary' disabled={!value} onClick={() => save(value)}>{t('save')}</Button>
      {on && <Button danger onClick={() => save('')}>{t('clear')}</Button>}
    </Space.Compact>
  )
}
