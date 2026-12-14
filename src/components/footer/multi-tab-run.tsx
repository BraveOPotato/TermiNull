/**
 * Run something in several terminals (electerm multi-tab-run-modal.jsx),
 * picking them with the batch input's tab list and selection.
 */
import { Button, Modal } from 'antd'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { validBatchTabIds } from '../../store/commands'
import { TabSelectList } from './batch-input'

export default function MultiTabRun ({ title, preview, onRun, onClose }: {
  title?: string
  preview: React.ReactNode
  onRun: (tabIds: string[]) => void
  onClose: () => void
}) {
  useStore(s => s.batchInputSelectedTabIds)
  const ids = validBatchTabIds()
  return (
    <Modal
      open destroyOnHidden width={520} title={title || t('runInAllTerminals')} onCancel={onClose}
      footer={[
        <Button key='cancel' onClick={onClose}>{t('cancel')}</Button>,
        <Button key='run' type='primary' disabled={!ids.length} onClick={() => { onRun(ids); onClose() }}>{t('ok')}</Button>
      ]}
    >
      <div className='multi-tab-run-cmd'>{preview}</div>
      <TabSelectList />
    </Modal>
  )
}
