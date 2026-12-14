/** electerm's generate-ssh-key modal: makes a key pair (~/.ssh by default) and hands its path to the bookmark form */
import { useState } from 'react'
import { Alert, Button, Form, Input, Modal, Select, Space, message } from 'antd'
import { CopyOutlined, FolderOpenOutlined } from '@ant-design/icons'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import * as api from '../../api'
import { t } from '../../common/i18n'

const types = [
  { value: 'ed25519', label: 'Ed25519', bits: null },
  { value: 'rsa', label: 'RSA', bits: [2048, 3072, 4096], defaultBits: 4096 },
  { value: 'ecdsa', label: 'ECDSA', bits: [256, 384, 521], defaultBits: 256 }
]
const defaultName = (ty: string) => 'id_' + ty

export default function GenerateKeyModal ({ open, comment, onClose, onGenerated }: {
  open: boolean
  comment: string
  onClose: () => void
  onGenerated: (r: api.GeneratedKey, passphrase: string) => void
}) {
  const [form] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<api.GeneratedKey | null>(null)
  const type = Form.useWatch('type', form) || 'ed25519'
  const opt = types.find(x => x.value === type)!

  function onValuesChange (changed: Record<string, string>) {
    if (!('type' in changed)) return
    const next = types.find(x => x.value === changed.type)!
    const name = form.getFieldValue('fileName')
    form.setFieldsValue({ bits: next.defaultBits, ...(!name || types.some(x => defaultName(x.value) === name) ? { fileName: defaultName(next.value) } : {}) })
  }
  async function pickDir () {
    const d = await openDialog({ directory: true, multiple: false })
    if (typeof d === 'string') form.setFieldsValue({ dir: d })
  }
  async function generate () {
    const v = await form.validateFields().catch(() => null)
    if (!v) return
    setLoading(true)
    try {
      const r = await api.generateSshKey({ type: v.type, bits: v.bits || 0, dir: v.dir, fileName: v.fileName, comment: v.comment || '', passphrase: v.passphrase || '' })
      setResult(r)
      onGenerated(r, v.passphrase || '')
    } catch (e) {
      message.error(String(e))
    } finally { setLoading(false) }
  }
  const copy = (s: string) => writeText(s).then(() => message.success(t('copied')))
  const close = () => { setResult(null); onClose() }

  return (
    <Modal
      title='New SSH key' open={open} onCancel={close} destroyOnHidden width={560}
      footer={result
        ? <Button type='primary' onClick={close}>{t('ok')}</Button>
        : <><Button onClick={close}>{t('cancel')}</Button><Button type='primary' loading={loading} onClick={generate}>{t('generate')}</Button></>}
    >
      {result
        ? (
          <div className='generate-key-result'>
            <Alert type='success' showIcon title={t('saved')} />
            <div className='mg2t pd1b'>{t('privateKey')}</div>
            <Space.Compact block>
              <Input readOnly value={result.privateKeyPath} />
              <Button icon={<CopyOutlined />} onClick={() => copy(result.privateKeyPath)}>{t('copyFilePath')}</Button>
            </Space.Compact>
            <Button className='mg1t' type='dashed' icon={<CopyOutlined />} onClick={() => copy(result.privateKey)}>{t('copy')} {t('privateKey')}</Button>
            <div className='mg2t pd1b'>{t('publicKey')}</div>
            <Input.TextArea readOnly rows={3} value={result.publicKey} />
            <Button className='mg1t' icon={<CopyOutlined />} onClick={() => copy(result.publicKey)}>{t('copy')} {t('publicKey')}</Button>
          </div>
          )
        : (
          <Form form={form} labelCol={{ span: 7 }} initialValues={{ type: 'ed25519', dir: '~/.ssh', fileName: 'id_ed25519', comment }} onValuesChange={onValuesChange}>
            <Form.Item label={t('type')} name='type'><Select options={types.map(x => ({ value: x.value, label: x.label }))} /></Form.Item>
            {opt.bits && <Form.Item label={t('size')} name='bits'><Select options={opt.bits.map(b => ({ value: b, label: String(b) }))} /></Form.Item>}
            <Form.Item label={t('folder')} name='dir' rules={[{ required: true, message: t('required') }]}>
              <Input placeholder='~/.ssh' suffix={<FolderOpenOutlined className='pointer' onClick={pickDir} />} />
            </Form.Item>
            <Form.Item label={t('name')} name='fileName' rules={[{ required: true, message: t('required') }]}><Input /></Form.Item>
            <Form.Item label={t('passphrase')} name='passphrase' rules={[{ max: 1024 }]}><Input.Password placeholder={t('passphraseDesc')} /></Form.Item>
            <Form.Item
              label={t('passphrase') + ': ' + t('repeat')} name='passphraseConfirm' dependencies={['passphrase']}
              rules={[({ getFieldValue }) => ({ validator: (_, v) => !v || v === getFieldValue('passphrase') ? Promise.resolve() : Promise.reject(new Error('passphrases do not match')) })]}
            >
              <Input.Password />
            </Form.Item>
            <Form.Item label={t('description')} name='comment'><Input /></Form.Item>
          </Form>
          )}
    </Modal>
  )
}
