/** Settings → triggers: the global rule list (electerm tab-triggers.jsx). */
import { Button, Form, Tag, message } from 'antd'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { addItem, delItems, editItem } from '../../store/data'
import { emptyTrigger, validateTriggers } from '../../terminal/triggers'
import TriggerForm, { toTrigger } from '../triggers/form'
import ListEditor, { EditorActions } from './list-editor'

export default function TriggersTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const [form] = Form.useForm()
  const items = useStore(s => s.triggers)
  const item = items.find(x => x.id === itemId)
  // a stable object per selection, so the form doesn't reset while typing
  const initial = useStore.getState().triggers.find(x => x.id === itemId) || emptyTrigger('')

  async function save () {
    const v = await form.validateFields().catch(() => null)
    if (!v) return
    const next = toTrigger(item || {}, v)
    const errors = validateTriggers([next])
    if (errors.length) return message.error(errors[0])
    if (item) await editItem('triggers', item.id, next)
    else {
      await addItem('triggers', next)
      form.resetFields()
    }
    message.success(t('saved'))
  }

  return (
    <ListEditor
      items={items.map(x => ({ ...x, name: x.name || 'Unnamed' }))} selectedId={itemId} onSelect={onSelect}
      newLabel={t('triggers')} renderItem={x => <>{x.name} {x.enabled === false && <Tag>off</Tag>}</>}
    >
      <div key={itemId}>
        <TriggerForm form={form} initial={initial} />
        <EditorActions>
          {item && <Button danger onClick={() => { delItems('triggers', [item.id]); onSelect('') }}>{t('del')}</Button>}
          <Button type='primary' onClick={save}>{t('save')}</Button>
        </EditorActions>
      </div>
    </ListEditor>
  )
}
