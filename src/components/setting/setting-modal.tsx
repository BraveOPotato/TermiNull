/**
 * The settings panel (electerm's setting-modal): one tab per data kind.
 * It is pre-rendered hidden shortly after start and never unmounts, nor do
 * its tab panes: opening it or switching tabs only reveals a tree React
 * already built (at idle priority) instead of mounting a big form.
 */
import { memo, useEffect, useState } from 'react'
import KeepAlive from '../common/keep-alive'
import { Button } from 'antd'
import { CloseOutlined, PlusOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { get, set, useStore, type SettingTab as Tab } from '../../store'
import BookmarkTree from '../sidebar/bookmark-tree'
import { tabTitle } from '../../store/tabs'
import BookmarkForm from '../bookmark-form/form'
import ThemeTab from './theme-tab'
import QuickCommandsTab from './quick-commands-tab'
import ProfilesTab from './profiles-tab'
import SettingTab from './setting-tab'
import TriggersTab from './triggers-tab'
import WidgetsTab from './widgets-tab'
import { closeSetting } from './open'

function BookmarksTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const isOpen = useStore(s => s.setting.open && s.setting.tab === 'bookmarks')
  const bookmark = useStore(s => s.bookmarks.find(b => b.id === itemId))
  const group = useStore(s => itemId.startsWith('g:') ? s.bookmarkGroups.find(g => g.id === itemId.slice(2)) : undefined)
  const groupId = useStore(s => s.setting.groupId)
  return (
    <div className='setting-row'>
      <div className='setting-col-left'>
        <button type='button' className={classnames('new-item', { active: !itemId })} aria-pressed={!itemId} onClick={() => onSelect('')}>
          <PlusOutlined /> {t('newBookmark')}
        </button>
        <BookmarkTree isOpen={isOpen} selectedId={itemId} onClickBookmark={b => onSelect(b.id)} onClickGroup={g => onSelect('g:' + g.id)} />
      </div>
      <div className='setting-col-right'>
        <BookmarkForm
          key={itemId + (groupId || '')} bookmark={bookmark} group={group} groupId={groupId} onSaved={onSelect}
          title={group ? `${t('folderSettings')}: ${group.title}` : bookmark ? tabTitle(bookmark) : t('newBookmark')}
        />
      </div>
    </div>
  )
}

const panes: Record<Tab, (p: { itemId: string, onSelect: (id: string) => void }) => React.ReactNode> = {
  bookmarks: BookmarksTab,
  terminalThemes: ThemeTab,
  quickCommands: QuickCommandsTab,
  profiles: ProfilesTab,
  triggers: TriggersTab,
  widgets: WidgetsTab,
  setting: SettingTab
}


const tabKeys = Object.keys(panes) as Tab[]
// hidden panes keep the same props, so memo lets them sit out every re-render
type PaneProps = { itemId: string, onSelect: (id: string) => void }
const memoPanes = Object.fromEntries(tabKeys.map(k => [k, memo(panes[k] as React.FC<PaneProps>)])) as Record<string, React.FC<PaneProps>>
const onSelect = (id: string) => set({ setting: { ...get().setting, open: true, itemId: id, groupId: undefined } })
/** the settings rail: preferences pages (tab 'setting', page in itemId), then the data kinds */
const nav: [Tab, string][] = [
  ...['common', 'settingSync', 'terminal', 'shortcuts', 'password'].map(p => ['setting', p] as [Tab, string]),
  ...(['bookmarks', 'terminalThemes', 'quickCommands', 'profiles', 'triggers', 'widgets'] as Tab[]).map(k => [k, ''] as [Tab, string])
]
/** matches the .setting-wrap.closing animation in app.css */
const closeMs = 110
/** the panes the rail opens first */
const warmOrder: Tab[] = ['setting', 'bookmarks', 'terminalThemes', 'quickCommands', 'profiles', 'triggers', 'widgets']

export default function SettingModal () {
  const { open, tab, itemId } = useStore(s => s.setting)
  // after start: pre-render it hidden (idle priority), then mount the panel's
  // effects and, one at a time so no single step stalls the UI, its panes'
  const [stage, setStage] = useState(0)
  useEffect(() => {
    const ids = Array.from({ length: warmOrder.length + 2 }, (_, i) => setTimeout(() => setStage(i + 1), 1500 + i * 900))
    return () => ids.forEach(clearTimeout)
  }, [])
  const warm = stage >= 2
  // stays on screen while the close animation plays
  const [shown, setShown] = useState(open)
  useEffect(() => {
    if (open) return setShown(true)
    const id = setTimeout(() => setShown(false), closeMs)
    return () => clearTimeout(id)
  }, [open])
  if (!open && !shown && !stage) return null
  return (
    <KeepAlive show={open || shown} warm={warm} offscreen className={classnames('setting-wrap', { closing: !open })} onKeyDown={e => { if (e.key === 'Escape') closeSetting() }}>
      <nav className='setting-nav' aria-label={t('setting')}>
        <div className='setting-nav-head'>
          <h2 className='setting-nav-title'>{t('setting')}</h2>
          <Button type='text' size='small' icon={<CloseOutlined />} aria-label={t('close')} title={t('close')} onClick={closeSetting} />
        </div>
        {nav.map(([k, page]) => {
          const active = k === tab && (k !== 'setting' || (itemId || 'common') === page)
          return (
            <button key={page || k} type='button' data-group-start={k === 'bookmarks' || undefined} className={classnames('item-list-unit', { active })} aria-pressed={active} onClick={() => set({ setting: { open: true, tab: k, itemId: page } })}>
              {t(page || k)}
            </button>
          )
        })}
      </nav>
      <div className='setting-body'>
        {tabKeys.map(k => {
          const Pane = memoPanes[k]
          // a pane is entered with no item selected (see the rail above), so that is what it keeps ready
          return (
            <KeepAlive key={k} show={k === tab} warm={stage >= 3 + warmOrder.indexOf(k)} className='setting-pane'>
              <Pane itemId={k === tab ? itemId : ''} onSelect={onSelect} />
            </KeepAlive>
          )
        })}
      </div>
    </KeepAlive>
  )
}
