/**
 * Live ssh tunnels of a connected session (electerm ssh-tunnel-control.jsx):
 * list, start / stop / remove, and add a temporary one.
 */
import { useState } from 'react'
import { Button, Form, Input, InputNumber, Popover, Select, Space, Spin, Tooltip } from 'antd'
import { ApiOutlined, LoadingOutlined, MinusCircleFilled, PlusOutlined } from '@ant-design/icons'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { blankTunnel, tunnelKinds } from '../bookmark-form/form'
import type { SshTunnel } from '../../types'

function endpoint (host = '127.0.0.1', port?: number) {
  return (host.includes(':') ? `[${host}]` : host || '*') + ':' + (port ?? '')
}

/** electerm's formatSshTunnel */
export function formatTunnel (x: SshTunnel) {
  const local = endpoint(x.sshTunnelLocalHost, x.sshTunnelLocalPort)
  const remote = endpoint(x.sshTunnelRemoteHost, x.sshTunnelRemotePort)
  switch (x.sshTunnel) {
    case 'dynamicForward': return `${t('local')} socks5://${local}`
    case 'remoteDynamicForward': return `${t('remote')} socks5://${remote}`
    case 'forwardRemoteToLocal': return `${t('remote')} ${remote} → ${t('local')} ${local}`
    default: return `${t('local')} ${local} → ${t('remote')} ${remote}`
  }
}

export default function TunnelControl ({ tabId }: { tabId: string }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<api.TunnelState[]>([])
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [form] = Form.useForm()

  async function request (command: string, opts: Parameters<typeof api.sshTunnel>[2] = {}) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setList(await api.sshTunnel(tabId, command, opts))
      if (command === 'add') {
        form.resetFields()
        setAdding(false)
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const kind = Form.useWatch('sshTunnel', form) as SshTunnel['sshTunnel'] | undefined
  const panel = (
    <div className='ssh-tunnel-panel'>
      {list.map(({ id, sshTunnel: x, status, error }) => {
        const changing = status === 'starting' || status === 'stopping'
        return (
          <div className='ssh-tunnel-row' key={id}>
            <div className='ssh-tunnel-desc'>
              {x.name && <strong>{x.name}<br /></strong>}
              {formatTunnel(x)}
              <div className='font12'>{changing ? <LoadingOutlined /> : (status === 'running' || status === 'stopped') && t(status)}</div>
              {error && <div role='alert' className='color-red'>{error}</div>}
            </div>
            <div className='ssh-tunnel-ops'>
              <Button size='small' disabled={busy || changing} onClick={() => request(status === 'running' ? 'stop' : 'start', { tunnelId: id })}>
                {t(status === 'running' ? 'stop' : 'start')}
              </Button>
              <Button
                size='small' type='text' className='ssh-tunnel-remove' aria-label={t('close')} icon={<MinusCircleFilled />}
                disabled={busy || changing} onClick={() => request('remove', { tunnelId: id })}
              />
            </div>
          </div>
        )
      })}
      {!list.length && busy && <p><Spin size='small' /></p>}
      {error && <p role='alert' className='color-red'>{error}</p>}
      {adding
        ? (
          <Form form={form} size='small' layout='vertical' initialValues={blankTunnel} onFinish={v => request('add', { tunnel: v })} disabled={busy}>
            <Form.Item name='sshTunnel'><Select options={tunnelKinds} /></Form.Item>
            {kind !== 'remoteDynamicForward' && (
              <Form.Item label={t('local')}>
                <Space.Compact block>
                  <Form.Item name='sshTunnelLocalHost' noStyle><Input style={{ width: '60%' }} /></Form.Item>
                  <Form.Item name='sshTunnelLocalPort' noStyle rules={[{ required: true }]}><InputNumber style={{ width: '40%' }} min={1} max={65535} /></Form.Item>
                </Space.Compact>
              </Form.Item>
            )}
            {kind !== 'dynamicForward' && (
              <Form.Item label={t('remote')}>
                <Space.Compact block>
                  <Form.Item name='sshTunnelRemoteHost' noStyle><Input style={{ width: '60%' }} /></Form.Item>
                  <Form.Item name='sshTunnelRemotePort' noStyle rules={[{ required: true }]}><InputNumber style={{ width: '40%' }} min={0} max={65535} /></Form.Item>
                </Space.Compact>
              </Form.Item>
            )}
            <Form.Item name='name'><Input placeholder={t('name')} /></Form.Item>
            <Button size='small' type='primary' htmlType='submit'>{t('start')}</Button>{' '}
            <Button size='small' onClick={() => setAdding(false)}>{t('cancel')}</Button>
          </Form>
          )
        : (
          <Button size='small' className='ssh-tunnel-add' icon={<PlusOutlined />} disabled={busy} onClick={() => setAdding(true)}>
            {t('new')} {t('sshTunnel')}
          </Button>
          )}
    </div>
  )
  return (
    <Popover
      title={t('sshTunnel')} content={panel} trigger='click' placement='bottomRight' open={open}
      onOpenChange={v => { setOpen(v); if (v) request('list') }}
    >
      <Tooltip title={open ? undefined : t('sshTunnel')}>
        <span className='sess-icon pointer ssh-tunnel-icon' role='button' tabIndex={0}><ApiOutlined /></span>
      </Tooltip>
    </Popover>
  )
}
