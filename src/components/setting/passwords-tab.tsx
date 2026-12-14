/** bookmarks grouped by their password: copy it, or change it for the whole group (electerm setting-passwords) */
import { useState } from 'react'
import { Button, Empty, Input, Modal, Pagination, Space, Tooltip, message } from 'antd'
import { CopyOutlined, EditOutlined, KeyOutlined, SearchOutlined } from '@ant-design/icons'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { editItem } from '../../store/data'
import { tabTitle } from '../../store/tabs'
import type { Bookmark } from '../../types'

export function groupByPassword (bookmarks: Bookmark[]) {
  const groups = new Map<string, Bookmark[]>()
  for (const b of bookmarks) if (b.password) groups.set(b.password, [...(groups.get(b.password) || []), b])
  return [...groups].map(([password, list]) => ({ password, list })).sort((a, b) => b.list.length - a.list.length)
}

export default function PasswordsTab () {
  const bookmarks = useStore(s => s.bookmarks)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(10)
  const [editing, setEditing] = useState<{ password: string, ids: string[] } | null>(null)
  const [draft, setDraft] = useState('')
  const kw = query.trim().toLowerCase()
  const groups = groupByPassword(bookmarks).filter(g => g.list.some(b => tabTitle(b).toLowerCase().includes(kw)))
  const shown = groups.slice((page - 1) * size, page * size)

  function save () {
    if (!editing || !draft || draft === editing.password) return
    // bookmarks may have changed (sync) since the dialog opened: only touch the ones still sharing it
    const ids = bookmarks.filter(b => editing.ids.includes(b.id) && b.password === editing.password).map(b => b.id)
    ids.forEach(id => editItem('bookmarks', id, { password: draft }))
    message.success(t('saved'))
    setEditing(null)
  }

  return (
    <div className='passwords-tab'>
      <Input prefix={<SearchOutlined />} allowClear className='mg2b' aria-label={t('search')} placeholder={t('search') + ' · ' + t('bookmarks')} value={query} onChange={e => { setQuery(e.target.value); setPage(1) }} />
      {!shown.length && <Empty image={<KeyOutlined />} description={kw ? t('noData') : 'Saved bookmark passwords appear here.'} />}
      {shown.map(({ password, list }) => (
        <div key={list[0].id} className='password-row'>
          <Tooltip title={list.map(tabTitle).join(', ')}>
            <div className='password-row-titles'>
              {list.slice(0, 2).map(b => <div key={b.id} className='elli'>{tabTitle(b)}</div>)}
              <div className='color-dark'><KeyOutlined /> •••••••• · {t('bookmarks')} · {list.length}</div>
            </div>
          </Tooltip>
          <Space size={4}>
            <Button type='text' title={t('copy')} icon={<CopyOutlined />} onClick={() => writeText(password).then(() => message.success(t('copied')))} />
            <Button type='text' title={t('edit')} icon={<EditOutlined />} onClick={() => { setEditing({ password, ids: list.map(b => b.id) }); setDraft(password) }} />
          </Space>
        </div>
      ))}
      {groups.length > 10 && <Pagination size='small' total={groups.length} current={page} pageSize={size} showSizeChanger onChange={(p, s) => { setPage(p); setSize(s) }} />}
      <Modal
        title={t('edit') + ' · ' + t('password')} open={!!editing} onCancel={() => setEditing(null)} onOk={save}
        okButtonProps={{ disabled: !draft || draft === editing?.password }} destroyOnHidden
      >
        <Input.Password value={draft} onChange={e => setDraft(e.target.value)} />
        <h3 className='pd2t'>{t('bookmarks')}</h3>
        <ul>{bookmarks.filter(b => editing?.ids.includes(b.id)).map(b => <li key={b.id}>{tabTitle(b)}</li>)}</ul>
      </Modal>
    </div>
  )
}
