/**
 * Files dropped onto a terminal (electerm term-file-drop.js,
 * drop-file-modal.jsx, terminal-drop-uploads.js). SSH: per the
 * dragDropBehavior setting, type the quoted paths or run `trz` / `rz` on the
 * remote, whose upload then takes these files instead of asking. Serial: the
 * same choice with XMODEM. Other terminals: type the paths.
 *
 * Files come from the OS (Tauri's drag-drop event, found by position) or
 * from the file manager's local list.
 */
import { Modal, Select, message } from 'antd'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { t } from '../../common/i18n'
import { get } from '../../store'
import { sessions } from '../../terminal/session'

export const dropUploads = [
  { command: 'trz', protocol: 'trz', action: 'rename' },
  { command: 'trz -y', protocol: 'trz', action: 'overwrite' },
  { command: 'rz', protocol: 'rz', action: '' },
  { command: 'rz -E', protocol: 'rz', action: 'rename' },
  { command: 'rz -y', protocol: 'rz', action: 'overwrite' }
]

export function dropOptions (serial = false) {
  const uploads = serial
    ? [{ value: 'xmodem', label: 'XMODEM' }]
    : dropUploads.map(u => ({ value: u.command, label: u.action ? `${u.protocol} ${t(u.action)}` : u.protocol }))
  return [...uploads, { value: 'inputOnly', label: t('inputOnly') }]
}

const quoted = (paths: string[]) => paths.map(p => `"${p}"`).join(' ')

function act (tabId: string, action: string, paths: string[]) {
  const h = sessions.get(tabId)
  if (!h) return
  const upload = dropUploads.some(u => u.command === action)
  if ((upload || action === 'xmodem') && h.transfer.active) {
    message.warning('A transfer is already in progress')
  } else if (upload) {
    h.transfer.preset(paths)
    h.input(action + '\r')
  } else if (action === 'xmodem') {
    h.transfer.preset(paths)
    h.transfer.xmodem(false)
  } else {
    h.input(quoted(paths))
  }
  h.focus()
}

function ask (tabId: string, paths: string[], serial: boolean) {
  const options = dropOptions(serial)
  const key = serial ? 'lastSerialDropAction' : 'lastSshDropAction'
  let saved: string | null = null
  try { saved = localStorage.getItem(key) } catch { /* private mode */ }
  let choice = options.some(o => o.value === saved) ? saved! : 'inputOnly'
  Modal.confirm({
    title: t('dragDropBehavior'),
    icon: null,
    content: (
      <div className='drop-file-modal'>
        <ul className='drop-file-list'>{paths.map(p => <li key={p}>{p}</li>)}</ul>
        <Select className='width-100' defaultValue={choice} options={options} onChange={v => { choice = v }} />
      </div>
    ),
    onOk: () => {
      try { localStorage.setItem(key, choice) } catch { /* private mode */ }
      act(tabId, choice, paths)
    }
  })
}

/** `local`: paths on this machine (else remote paths from the file manager, only typed). */
export function dropFiles (tabId: string, paths: string[], local = true) {
  const tab = get().tabs.find(x => x.id === tabId)
  if (!tab || !paths.length) return
  if (paths.some(p => /["'\n\r]/.test(p))) {
    message.error('File name contains unsafe characters')
    return
  }
  if (!local || (tab.type !== 'ssh' && tab.type !== 'serial')) return act(tabId, 'inputOnly', paths)
  const behavior = tab.type === 'ssh' ? get().config.dragDropBehavior || 'ask' : 'ask'
  if (behavior === 'ask') ask(tabId, paths, tab.type === 'serial')
  else act(tabId, behavior, paths)
}

/** OS drops land on whichever terminal is under the pointer. Call once. */
export function listenFileDrops () {
  return getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type !== 'drop') return
    const r = window.devicePixelRatio || 1
    const el = document.elementFromPoint(payload.position.x / r, payload.position.y / r)
    const id = el?.closest<HTMLElement>('[data-term-id]')?.dataset.termId
    if (id) return dropFiles(id, payload.paths)
    // a file list: it uploads / copies into its folder
    el?.closest('[data-sftp-drop]')?.dispatchEvent(new CustomEvent('os-drop', { detail: payload.paths }))
  })
}
