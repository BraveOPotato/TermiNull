/** Settings → widgets: built-in tools (electerm widgets panel). */
import classnames from 'classnames'
import { t } from '../../common/i18n'
import BatchOpEditor from './batch-op-editor'

const widgets = [
  { id: 'batch-op', name: () => t('batchOperation'), Comp: BatchOpEditor }
]

export default function WidgetsTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const cur = widgets.find(w => w.id === itemId) || widgets[0]
  return (
    <div className='setting-row'>
      <div className='setting-col-left'>
        <div className='item-list'>
          {widgets.map(w => (
            <button key={w.id} type='button' className={classnames('item-list-unit', { active: w === cur })} aria-pressed={w === cur} onClick={() => onSelect(w.id)}>{w.name()}</button>
          ))}
        </div>
      </div>
      <div className='setting-col-right'>
        <div className='form-head'><h3 className='setting-pane-title'>{cur.name()}</h3></div>
        <cur.Comp />
      </div>
    </div>
  )
}
