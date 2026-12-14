/** file / folder attributes, and permission editing (electerm file-info-modal) */
import { useEffect, useState } from 'react'
import { Button, Checkbox, Modal, message } from 'antd'
import { FileOutlined, FolderFilled } from '@ant-design/icons'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { fileSize, formatTime, joinPath } from './fs-utils'
import type { FileEntry, Tab } from '../../types'

/** uid / gid -> name from /etc/passwd and /etc/group, read through the same fs */
const idNames: Record<string, Promise<[Record<string, string>, Record<string, string>]>> = {}
function names (fsId: string) {
  const parse = (s: string) => Object.fromEntries(s.split('\n').map(l => l.split(':')).filter(p => p.length > 2).map(p => [p[2], p[0]]))
  const read = (p: string) => api.fs.readText(fsId, p).then(parse, () => ({}))
  return (idNames[fsId] ||= Promise.all([read('/etc/passwd'), read('/etc/group')]))
}

const who = ['owner', 'group', 'other'] as const
const bits = [['read', 4], ['write', 2], ['execute', 1]] as const

/** folder size by listing, for a remote without a shell (ftp) */
async function walkSize (fsId: string, dir: string) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const d = stack.pop()!
    for (const e of await api.fs.list(fsId, d)) {
      if (e.isDirectory) { if (!e.isSymbolicLink) stack.push(joinPath(d, e.name, fsId)) } else total += e.size
    }
  }
  return total
}

/** single-quoted for sh */
const shq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`

export default function FileInfo ({ fsId, dir, file, tab, edit, onClose, onSaved }: {
  fsId: string
  dir: string
  file: FileEntry
  tab: Tab
  /** open with the permission checkboxes active */
  edit?: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const local = fsId === 'local'
  const path = joinPath(dir, file.name, fsId)
  const [mode, setMode] = useState(file.mode & 0o7777)
  const [ids, setIds] = useState<[Record<string, string>, Record<string, string>]>([{}, {}])
  const [size, setSize] = useState<string>(file.isDirectory ? '' : fileSize(file.size))
  const [busy, setBusy] = useState(false)
  useEffect(() => { names(fsId).then(setIds) }, [fsId])

  async function calc () {
    setBusy(true)
    try {
      if (local) setSize(fileSize(await api.localDirSize(path)))
      else if (tab.type === 'ftp') setSize(fileSize(await walkSize(fsId, path)))
      else {
        const r = await api.sshExec(fsId, `du -sk ${shq(path)}`, 120_000)
        setSize(fileSize((parseInt(r.stdout, 10) || 0) * 1024))
      }
    } catch (e) { message.error(String(e)) }
    setBusy(false)
  }
  async function save () {
    try {
      await api.fs.chmod(fsId, path, mode)
      onSaved()
      onClose()
    } catch (e) { message.error(String(e)) }
  }
  const kind = file.isDirectory ? 'folder' : 'file'
  const row = (label: string, v: React.ReactNode) => <><p className='bold'>{label}:</p><div className='pd1b'>{v}</div></>
  return (
    <Modal
      open width={500} onCancel={onClose}
      title={edit ? `${t('edit')} ${t(kind)} ${t('permission')}` : `${t(kind)} ${t('attributes')}`}
      footer={edit ? <><Button onClick={onClose}>{t('cancel')}</Button><Button type='primary' onClick={save}>{t('save')}</Button></> : null}
    >
      <div className='file-props-wrap'>
        {file.isDirectory ? <FolderFilled className='file-props-icon dir' /> : <FileOutlined className='file-props-icon' />}
        <div className='file-props'>
          {row(`${t(kind)} ${t('name')}`, <>{file.isSymbolicLink && <sup className='color-blue'>*</sup>}{file.name}</>)}
          {row(`${t('mode')} (${mode.toString(8).padStart(3, '0')})`, (
            <div className='file-perms'>
              {who.map((w, i) => {
                const shift = (2 - i) * 3
                return (
                  <div key={w}>
                    <span className='file-perm-who'>{t(w)}</span>
                    {bits.map(([b, v]) => (
                      <Checkbox
                        key={b} disabled={!edit} checked={!!(mode & (v << shift))}
                        onChange={e => setMode(m => e.target.checked ? m | (v << shift) : m & ~(v << shift))}
                      >{t(b)}</Checkbox>
                    ))}
                  </div>
                )
              })}
            </div>
          ))}
          {row(t('fullPath'), local ? path : `${tab.username}@${tab.host}:${tab.port}:${path}`)}
          {file.owner !== undefined && row(t('owner'), ids[0][String(file.owner)] ?? file.owner)}
          {file.group !== undefined && row(t('group'), ids[1][String(file.group)] ?? file.group)}
          {row(t('size'), file.isDirectory && !size ? <Button size='small' loading={busy} onClick={calc}>{t('calculate')}</Button> : size)}
          {row(t('accessTime'), formatTime(file.accessTime))}
          {row(t('modifyTime'), formatTime(file.modifyTime))}
        </div>
      </div>
    </Modal>
  )
}
