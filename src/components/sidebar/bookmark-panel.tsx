import { Dropdown, Tooltip, message } from 'antd'
import { CloseOutlined, FolderAddOutlined, MoreOutlined, PlusOutlined, PushpinOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { get, set, useStore } from '../../store'
import { addBookmarkGroup } from '../../store/bookmarks'
import { addTab } from '../../store/tabs'
import { openBookmarkForm } from '../setting/open'
import BookmarkTree, { promptText } from './bookmark-tree'
import { exportBookmarks, importBookmarks, importSshConfig } from '../../store/transport'

export function PanelHeader ({ title, children }: { title: string, children?: React.ReactNode }) {
  const pinned = useStore(s => s.sideBarPinned)
  const pin = () => {
    localStorage.setItem('sidebar-pinned', pinned ? 'n' : 'y')
    set({ sideBarPinned: !pinned })
  }
  return (
    <div className='sidebar-panel-header'>
      <b className='sidebar-panel-title'>{title}</b>
      <span className='sidebar-panel-control'>
        {children}
        <Tooltip title={t(pinned ? 'unpin' : 'pin')}>
          <PushpinOutlined className={classnames('pointer', { 'color-primary': pinned })} onClick={pin} />
        </Tooltip>
        <CloseOutlined className='pointer' role='button' tabIndex={0} aria-label={t('close')} onClick={() => set({ openedSideBar: '' })} />
      </span>
    </div>
  )
}

const transportItems = [
  { key: 'newGroup', label: t('newBookmarkGroup'), icon: <FolderAddOutlined /> },
  { type: 'divider' as const },
  { key: 'import', label: t('import') },
  { key: 'export', label: t('export') },
  { key: 'sshConfig', label: t('loadSshConfigs') }
]

async function transport (key: string) {
  try {
    if (key === 'newGroup') { const n = await promptText(t('newBookmarkGroup')); if (n) addBookmarkGroup(n); return }
    if (key === 'export') await exportBookmarks()
    else {
      const n = await (key === 'import' ? importBookmarks() : importSshConfig())
      message.success(`${n} ${t('bookmarks')}`)
    }
  } catch (e) {
    message.error(String(e))
  }
}

export default function BookmarkPanel () {
  const isOpen = useStore(s => s.openedSideBar === 'bookmarks')
  return (
    <div className='sidebar-panel-inner'>
      <PanelHeader title={t('bookmarks')}>
        <Tooltip title={t('newBookmark')}><PlusOutlined className='pointer' role='button' tabIndex={0} aria-label={t('newBookmark')} onClick={() => openBookmarkForm()} /></Tooltip>
        <Dropdown trigger={['click']} menu={{ items: transportItems, onClick: ({ key }) => transport(key) }}>
          <MoreOutlined className='pointer' role='button' tabIndex={0} aria-label={t('more')} />
        </Dropdown>
      </PanelHeader>
      <div className='sidebar-panel-body'>
        <BookmarkTree isOpen={isOpen} focusSearch onClickBookmark={b => { addTab(b); if (!get().sideBarPinned) set({ openedSideBar: '' }) }} />
      </div>
    </div>
  )
}
