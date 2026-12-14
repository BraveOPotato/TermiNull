/** Settings → quick commands: list + the shared quick command form. */
import { Button, message } from 'antd'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { useStore } from '../../store'
import { addItem, delItems, editItem } from '../../store/data'
import QuickCommandForm from '../quick-commands/form'
import ListEditor from './list-editor'
import { exportQuickCommands, importQuickCommands } from '../../store/transport'

function Transport () {
  const run = (fn: () => Promise<unknown>) => fn().then(n => typeof n === 'number' && message.success(`${n} ${t('quickCommands')}`)).catch(e => message.error(String(e)))
  return (
    <div className='setting-list-tools'>
      <Button type='text' icon={<UploadOutlined />} onClick={() => run(importQuickCommands)}>{t('import')}</Button>
      <Button type='text' icon={<DownloadOutlined />} onClick={() => run(exportQuickCommands)}>{t('export')}</Button>
    </div>
  )
}

export default function QuickCommandsTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const items = useStore(s => s.quickCommands)
  const qm = items.find(x => x.id === itemId)
  const labels = [...new Set(items.flatMap(x => x.labels || []))]
  return (
    <ListEditor
      items={items} selectedId={itemId} onSelect={onSelect} newLabel={t('newQuickCommand')} tools={<Transport />} hint={t('quickCommandsHint')}
      renderItem={x => (
        <span className='qm-list-item'>
          <span className='qm-list-item-name'>{x.name}</span>
          {/* what it runs; the step count only when there is more than one */}
          <span className='qm-list-item-sub'>
            <span className='qm-list-item-cmd'>{x.commands?.[0]?.command ?? x.command ?? ''}</span>
            {(x.commands?.length || 0) > 1 && <span className='qm-list-item-count'>{x.commands!.length} {t('steps').toLowerCase()}</span>}
          </span>
        </span>
      )}
    >
      <QuickCommandForm
        key={itemId} formData={qm || { name: '', commands: [] }} labelOptions={labels} requireCommand
        onSave={async v => {
          if (qm) await editItem('quickCommands', qm.id, v)
          else {
            const id = uid()
            await addItem('quickCommands', { ...v, id })
            onSelect(id)
          }
          message.success(t('saved'))
        }}
      >
        {qm && <Button danger onClick={() => { delItems('quickCommands', [qm.id]); onSelect('') }}>{t('del')}</Button>}
      </QuickCommandForm>
    </ListEditor>
  )
}
