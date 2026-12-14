/** Small text editor modal for local/remote files (electerm's text-editor). */
import { useEffect, useState } from 'react'
import { Input, Modal, Spin, message } from 'antd'
import * as api from '../../api'
import { t } from '../../common/i18n'

export default function FileEditor ({ fsId, path, onClose }: { fsId: string, path: string, onClose: () => void }) {
  const [text, setText] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api.fs.readText(fsId, path).then(setText).catch(e => { message.error(String(e)); onClose() })
  }, [])

  async function save () {
    setSaving(true)
    try {
      await api.fs.writeText(fsId, path, text ?? '')
      onClose()
    } catch (e) {
      message.error(String(e))
    }
    setSaving(false)
  }

  return (
    <Modal open title={path} width='80%' onCancel={onClose} onOk={save} okText={t('save')} confirmLoading={saving}>
      <Spin spinning={text === null}>
        <Input.TextArea
          className='file-editor'
          value={text ?? ''}
          onChange={e => setText(e.target.value)}
          autoSize={{ minRows: 20, maxRows: 30 }}
          spellCheck={false}
        />
      </Spin>
    </Modal>
  )
}
