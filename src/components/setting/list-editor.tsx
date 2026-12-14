/**
 * Left: searchable item list with a "new" entry. Right: the editor for the
 * selected item. Shared by themes, quick commands and profiles.
 */
import { createContext, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { Input } from 'antd'
import { InfoCircleOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'

interface Item { id: string, name: string }

export const ActionsSlot = createContext<HTMLElement | null | undefined>(undefined)

/** Renders the editor's buttons in the list editor's header; inline when used elsewhere. */
export function EditorActions ({ children }: { children: React.ReactNode }) {
  const slot = useContext(ActionsSlot)
  if (slot === undefined) return <div className='form-actions'>{children}</div>
  return slot ? createPortal(children, slot) : null
}

export default function ListEditor<T extends Item> ({ items, selectedId, onSelect, newLabel, renderItem, tools, hint, children }: {
  items: T[]
  selectedId: string
  onSelect: (id: string) => void
  newLabel: string
  renderItem?: (x: T) => React.ReactNode
  /** extra controls under the search box (import / export) */
  tools?: React.ReactNode
  /** shown under a short list: what these items are for */
  hint?: React.ReactNode
  children: React.ReactNode
}) {
  const [q, setQ] = useState('')
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const shown = q ? items.filter(x => x.name.toLowerCase().includes(q.toLowerCase())) : items
  return (
    <div className='setting-row'>
      <div className='setting-col-left'>
        <button type='button' className={classnames('new-item', { active: !selectedId })} aria-pressed={!selectedId} onClick={() => onSelect('')}>
          <PlusOutlined /> {newLabel}
        </button>
        <Input className='setting-list-search' prefix={<SearchOutlined />} allowClear aria-label={t('search')} placeholder={t('search')} value={q} onChange={e => setQ(e.target.value)} />
        {tools}
        <div className='item-list'>
          {shown.map(x => (
            <button type='button' key={x.id} className={classnames('item-list-unit', { active: x.id === selectedId })} aria-pressed={x.id === selectedId} onClick={() => onSelect(x.id)}>
              {renderItem ? renderItem(x) : x.name}
            </button>
          ))}
          {q && !shown.length && <div className='item-list-empty' role='status'><SearchOutlined />{t('noData')}</div>}
          {!q && hint && items.length < 6 && <div className='item-list-hint'><InfoCircleOutlined /><span>{hint}</span></div>}
        </div>
      </div>
      <div className='setting-col-right'>
        <div className='form-head'>
          <h3 className='setting-pane-title'>{items.find(x => x.id === selectedId)?.name || newLabel}</h3>
          <div className='form-head-actions' ref={setSlot} />
        </div>
        <ActionsSlot.Provider value={slot}>{children}</ActionsSlot.Provider>
      </div>
    </div>
  )
}
