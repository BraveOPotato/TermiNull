/**
 * Modal for a backend question: a confirm (host key) or a form of prompts
 * (keyboard-interactive / OTP / password). Mirrors electerm's
 * terminal-interactive-ui.
 */
import { Button, Form, Input, Modal, Space } from 'antd'
import type { PromptEvent } from '../../api'
import { t } from '../../common/i18n'

interface Props {
  ev: PromptEvent
  onReply: (results: string[]) => void
}

export default function InteractivePrompt ({ ev, onReply }: Props) {
  const { options } = ev
  const [form] = Form.useForm()
  const cancel = () => onReply([])
  const notes = (options.instructions || []).filter(Boolean)
  return (
    <Modal open title={options.name || '?'} closable={false} mask={{ closable: false }} footer={null} onCancel={cancel}>
      {options.mode === 'confirm'
        ? (
          <div className='interactive-prompt'>
            {notes.map((n, i) => <pre key={i}>{n}</pre>)}
            <Space>
              <Button type='primary' onClick={() => onReply(['trust'])}>{options.submitText || t('save')}</Button>
              <Button onClick={cancel}>{t('cancel')}</Button>
            </Space>
          </div>
          )
        : (
          <Form form={form} layout='vertical' onFinish={v => onReply(options.prompts.map((_, i) => v['item' + i] ?? ''))}>
            {notes.map((n, i) => <pre key={i}>{n}</pre>)}
            {options.prompts.map((p, i) => (
              <Form.Item key={i} label={p.prompt} name={'item' + i} rules={[{ required: true, message: 'required' }]}>
                {p.echo ? <Input autoFocus={i === 0} /> : <Input.Password autoFocus={i === 0} />}
              </Form.Item>
            ))}
            <Space>
              <Button type='primary' htmlType='submit'>{t('submit')}</Button>
              <Button onClick={cancel}>{t('cancel')}</Button>
            </Space>
          </Form>
          )}
    </Modal>
  )
}
