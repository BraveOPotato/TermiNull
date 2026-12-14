/** two selected files side by side: attributes, and a line diff for text (electerm file-compare-modal) */
import { useEffect, useState } from 'react'
import { Modal, Spin, Tabs } from 'antd'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { fileSize, formatTime, joinPath, modeToString } from './fs-utils'
import type { FileEntry } from '../../types'
import { sideBySide } from './diff-rows'

const maxDiffSize = 2_000_000
const looksBinary = (s: string) => s.slice(0, 8000).includes('\0')

function Content ({ fsId, a, b }: { fsId: string, a: string, b: string }) {
  const [rows, setRows] = useState<ReturnType<typeof sideBySide> | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    Promise.all([api.fs.readText(fsId, a), api.fs.readText(fsId, b)])
      .then(([x, y]) => looksBinary(x) || looksBinary(y) ? setErr('binary') : setRows(sideBySide(x, y)))
      .catch(e => setErr(String(e)))
  }, [])
  if (err) return <div className='pd2 color-dark'>{err}</div>
  if (!rows) return <div className='pd3 aligncenter'><Spin /></div>
  let ln = [0, 0]
  return (
    <div className='code-compare'>
      {rows.map(([l, r, k], i) => {
        ln = [ln[0] + (l !== null ? 1 : 0), ln[1] + (r !== null ? 1 : 0)]
        return (
          <div key={i} className={'diff-row diff-' + k}>
            <span className='diff-ln'>{l !== null ? ln[0] : ''}</span><pre className='diff-l'>{l}</pre>
            <span className='diff-ln'>{r !== null ? ln[1] : ''}</span><pre className='diff-r'>{r}</pre>
          </div>
        )
      })}
    </div>
  )
}

export default function FileCompare ({ fsId, dir, files, onClose }: { fsId: string, dir: string, files: [FileEntry, FileEntry], onClose: () => void }) {
  const [a, b] = files
  const attrs: [string, (f: FileEntry) => React.ReactNode][] = [
    [t('name'), f => f.name],
    [t('size'), f => fileSize(f.size)],
    [t('mode'), f => modeToString(f.mode, false)],
    [t('modifyTime'), f => formatTime(f.modifyTime)],
    [t('accessTime'), f => formatTime(f.accessTime)]
  ]
  const textable = a.size < maxDiffSize && b.size < maxDiffSize
  const table = (
    <table className='file-compare-table'>
      <tbody>
        {attrs.map(([label, v]) => (
          <tr key={label} className={String(v(a)) !== String(v(b)) ? 'diff' : ''}>
            <th>{label}</th><td>{v(a)}</td><td>{v(b)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
  return (
    <Modal open title={t('compare')} width='90%' footer={null} onCancel={onClose}>
      <Tabs
        items={[
          { key: 'attr', label: t('attributes'), children: table },
          ...(textable ? [{ key: 'content', label: t('content'), children: <Content fsId={fsId} a={joinPath(dir, a.name, fsId)} b={joinPath(dir, b.name, fsId)} /> }] : [])
        ]}
      />
    </Modal>
  )
}
