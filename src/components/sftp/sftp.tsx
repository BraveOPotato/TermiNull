/**
 * The sftp / file manager pane: local list on the left, remote on the right
 * (ssh tabs). Local tabs get a single local list.
 */
import { useEffect, useState } from 'react'
import { Button, Modal, Result, Spin } from 'antd'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { addTransfers, transferEvents } from '../../store/transfers'
import { useStore } from '../../store'
import { updateTab } from '../../store/tabs'
import { joinPath } from './fs-utils'
import FileList, { type Side } from './file-list'
import type { FileEntry, Tab } from '../../types'

type Choice = 'overwrite' | 'rename' | 'skip'

function askConflict (names: string[]): Promise<Choice | null> {
  return new Promise(resolve => {
    const m = Modal.confirm({
      title: `${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''} ${t('fileExist')}`,
      footer: (
        <div className='pd1t alignright'>
          <Button onClick={() => { m.destroy(); resolve(null) }}>{t('cancel')}</Button>
          <Button className='mg1l' onClick={() => { m.destroy(); resolve('skip') }}>{t('skip')}</Button>
          <Button className='mg1l' onClick={() => { m.destroy(); resolve('rename') }}>{t('rename')}</Button>
          <Button className='mg1l' type='primary' danger onClick={() => { m.destroy(); resolve('overwrite') }}>{t('overwrite')}</Button>
        </div>
      )
    })
  })
}

function freeName (name: string, taken: Set<string>) {
  const dot = name.lastIndexOf('.')
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let i = 1; ; i++) {
    const n = `${base}(${i})${ext}`
    if (!taken.has(n)) return n
  }
}

export default function Sftp ({ tab }: { tab: Tab }) {
  const remote = tab.type === 'ssh' || tab.type === 'ftp'
  const [local, setLocal] = useState<Side>({ fsId: 'local', type: 'local', path: '' })
  const [rem, setRem] = useState<Side>({ fsId: tab.id, type: 'remote', path: '' })
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  // electerm's sftpPathFollowSsh: go where the shell went
  const follow = useStore(s => tab.sftpPathFollowSsh ?? s.config.sftpPathFollowSsh)
  const followed = follow ? tab.cwd : ''

  useEffect(() => {
    api.fs.home('local').then(path => setLocal(s => ({ ...s, path: (!remote && followed) || tab.startDirectoryLocal || path })))
  }, [])

  // an ftp tab has no terminal: this is its connection
  useEffect(() => {
    if (tab.type !== 'ftp') return
    updateTab(tab.id, { status: 'processing' })
    api.ftpOpen(tab.id, { host: tab.host, port: tab.port || 21, user: tab.user || tab.username || '', password: tab.password || '', secure: !!tab.secure, encode: tab.encode || '', proxy: tab.proxy || '' })
      .then(home => { updateTab(tab.id, { status: 'success' }); setRem(s => ({ ...s, path: tab.startDirectory || home })) })
      .catch(e => { updateTab(tab.id, { status: 'error' }); setError(String(e)) })
  }, [retry])

  useEffect(() => {
    if (tab.type !== 'ssh' || tab.status !== 'success' || rem.path) return
    setError('')
    api.sftpOpen(tab.id)
      .then(home => setRem(s => ({ ...s, path: followed || tab.startDirectory || home })))
      .catch(e => setError(String(e)))
  }, [tab.status, retry])

  useEffect(() => {
    if (!follow || !tab.cwd) return
    if (remote) { if (rem.path) setRem(s => ({ ...s, path: tab.cwd! })) } else setLocal(s => ({ ...s, path: tab.cwd! }))
  }, [follow, tab.cwd, !!rem.path])

  // electerm autoRefreshWhenSwitchToSftp
  const autoRefresh = useStore(s => s.config.autoRefreshWhenSwitchToSftp)
  useEffect(() => {
    if (autoRefresh && tab.pane === 'fileManager') transferEvents.dispatchEvent(new CustomEvent('done', { detail: tab.id }))
  }, [tab.pane])

  /** entries of `from`'s folder */
  const transfer = (entries: FileEntry[], from: Side, to: Side) =>
    send(entries.map(f => ({ name: f.name, isDirectory: f.isDirectory, fromPath: joinPath(from.path, f.name, from.fsId) })), from, to)

  /** files dropped from the OS: absolute local paths, uploaded / copied into `to` */
  async function osDrop (paths: string[], to: Side) {
    const items = await Promise.all(paths.map(async p => {
      const st = await api.fs.stat('local', p).catch(() => null)
      return st && { name: p.split(/[\\/]/).filter(Boolean).pop() || p, isDirectory: st.isDirectory, fromPath: p }
    }))
    send(items.filter(x => x !== null), local, to)
  }

  async function send (entries: { name: string, isDirectory: boolean, fromPath: string }[], from: Side, to: Side) {
    if (!entries.length || !to.path) return
    const existing = new Set((await api.fs.list(to.fsId, to.path).catch(() => [])).map(f => f.name))
    const conflicts = entries.filter(f => existing.has(f.name)).map(f => f.name)
    let choice: Choice | null = 'overwrite'
    if (conflicts.length) choice = await askConflict(conflicts)
    if (!choice) return
    const list = entries.flatMap(f => {
      let name = f.name
      if (existing.has(name)) {
        if (choice === 'skip') return []
        if (choice === 'rename') { name = freeName(name, existing); existing.add(name) }
      }
      return [{
        typeFrom: from.type,
        typeTo: to.type,
        srcFs: from.fsId,
        dstFs: to.fsId,
        fromPath: f.fromPath,
        toPath: joinPath(to.path, name, to.fsId),
        title: f.name,
        isDirectory: f.isDirectory,
        tabId: tab.id
      }]
    })
    addTransfers(list)
  }

  const localList = (
    <FileList
      side={local}
      tab={tab}
      onOsDrop={paths => osDrop(paths, local)}
      onPath={path => setLocal(s => ({ ...s, path }))}
      onTransfer={es => remote && transfer(es, local, rem)}
      onDropFrom={es => transfer(es, rem, local)}
    />
  )
  if (!remote) return <div className='sftp-wrap single'>{localList}</div>

  let right
  if (error) {
    right = <Result status='error' title='sftp' subTitle={error} extra={<Button onClick={() => { setError(''); setRetry(r => r + 1) }}>{t('reload')}</Button>} />
  } else if (!rem.path) {
    right = <div className='pd3 aligncenter'><Spin /></div>
  } else {
    right = (
      <FileList
        side={rem}
        tab={tab}
        onOsDrop={paths => osDrop(paths, rem)}
        onPath={path => setRem(s => ({ ...s, path }))}
        onTransfer={es => transfer(es, rem, local)}
        onDropFrom={es => transfer(es, local, rem)}
      />
    )
  }
  return (
    <div className='sftp-wrap'>
      {localList}
      <div className='sftp-divider' />
      <div className='sftp-panel-wrap'>{right}</div>
    </div>
  )
}
