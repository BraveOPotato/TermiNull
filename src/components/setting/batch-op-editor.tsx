/** JSON workflow editor + run log (electerm batch-op-editor / batch-op-logs) */
import { useState } from 'react'
import { Alert, Button, Flex, Input, Tag, message } from 'antd'
import { CheckCircleOutlined, CloseCircleOutlined, LoadingOutlined, PlayCircleOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { runBatchOp } from '../../store/batch-op'

const key = 'batch-op-editor-content'

// remote and local file names differ, so a localhost target can't have the
// cleanup step delete the file the download just produced
const example = JSON.stringify([
  { name: 'Connect SSH', action: 'connect', params: { host: '192.168.1.100', port: 22, username: 'root', authType: 'password', password: 'your_password' } },
  { name: 'Create test file', action: 'command', prevDelay: 500, afterDelay: 500, command: 'mkdir -p /tmp/terminull-batch-op && head -c 5000000 /dev/zero > /tmp/terminull-batch-op/test_5m_file.bin' },
  { name: 'Download file', action: 'sftp_download', afterDelay: 200, remotePath: '/tmp/terminull-batch-op/test_5m_file.bin', localPath: '/tmp/terminull-batch-op-local.bin' },
  { name: 'Upload it back', action: 'sftp_upload', afterDelay: 200, localPath: '/tmp/terminull-batch-op-local.bin', remotePath: '/tmp/terminull-batch-op/test_5m_file_uploaded.bin' },
  { name: 'Clean up', action: 'command', command: 'rm -f /tmp/terminull-batch-op/test_5m_file*.bin' }
], null, 2)

export default function BatchOpEditor () {
  const [value, setValueRaw] = useState(() => localStorage.getItem(key) || example)
  const setValue = (v: string) => { setValueRaw(v); try { localStorage.setItem(key, v) } catch {} }
  const state = useStore(s => s.batchOp)
  const running = state.status === 'running'

  async function execute () {
    let steps
    try { steps = JSON.parse(value) } catch (e) { return message.error('Invalid workflow JSON: ' + (e as Error).message) }
    try {
      await runBatchOp(steps)
      message.success('Workflow execution completed')
    } catch (e) {
      message.error('Workflow execution failed: ' + (e instanceof Error ? e.message : e))
    }
  }

  return (
    <div className='batch-op-editor'>
      <Alert type='info' showIcon title={<>Steps run in order and stop on the first failure. Use <code>connect</code>, <code>command</code>, <code>sftp_upload</code> or <code>sftp_download</code>. To run a workflow from the command line, use <code>electerm -bo workflow.json</code>.</>} />
      <Flex className='batch-op-actions' gap='small'>
        <Button onClick={() => setValue(example)}>{t('templates')}</Button>
        <Button type='primary' icon={<PlayCircleOutlined />} loading={running} disabled={running} onClick={execute}>{t('execute')}</Button>
      </Flex>
      <Input.TextArea className='batch-op-json' value={value} onChange={e => setValue(e.target.value)} rows={18} spellCheck={false} />
      {state.status !== 'idle' && (
        <div className='batch-op-logs mg2t'>
          {state.steps.map((s, i) => (
            <div key={i}>
              {s.status === 'success' ? <CheckCircleOutlined className='color-success' /> : <CloseCircleOutlined className='color-error' />}
              <span className='mg1l'>{i + 1}. {s.name}</span>
              {s.error && <span className='color-error mg1l'>{s.error}</span>}
            </div>
          ))}
          {running && state.current && <div><LoadingOutlined /> <span className='mg1l'>{state.steps.length + 1}. {state.current}</span></div>}
          {!running && <Tag className='mg1t' color={state.status === 'completed' ? 'success' : 'error'}>{state.status}</Tag>}
        </div>
      )}
    </div>
  )
}
