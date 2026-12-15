/**
 * Terminal side of file transfers (electerm zmodem-client.js, xmodem-client.js,
 * transfer-client-base.js): pick a folder (receive) or files (send), draw
 * progress bars in the terminal, and keep keystrokes off the wire while a
 * transfer runs (Ctrl+C cancels it). ZMODEM / trzsz start from the remote,
 * XMODEM from the terminal menu.
 */
import type { Terminal } from '@xterm/xterm'
import { open } from '@tauri-apps/plugin-dialog'
import * as api from '../api'
import { fileSize } from '../components/sftp/fs-utils'

const lastDirKey = 'zmodem-save-dir'

type Picker = (receive: boolean, protocol: string) => string | string[] | null

function progressLine (name: string, size: number, done: number, speed: number, complete: boolean) {
  // XMODEM does not tell the size up front
  if (!size && !complete) return `\x1b[32m${name}\x1b[0m: ${fileSize(done)}${speed > 0 ? `, ${fileSize(speed)}/s` : ''}`
  const percent = size > 0 ? Math.floor(done * 100 / size) : 100
  const filled = Math.floor(percent / 100 * 30)
  const bar = '\x1b[32m' + '█'.repeat(filled) + '\x1b[90m' + '░'.repeat(30 - filled) + '\x1b[0m'
  const speedStr = speed > 0 && !complete ? `, ${fileSize(speed)}/s` : ''
  return `\x1b[32m${name}\x1b[0m: ${percent}% ${bar} ${fileSize(done)}/${fileSize(size)}${speedStr}${complete ? ' \x1b[32m\x1b[1m[DONE]\x1b[0m' : ''}`
}

export function createTransferUi (term: Terminal, tabId: string) {
  let active = false
  /** files dropped onto the terminal: the next send takes them instead of asking (briefly) */
  let preset: { files: string[], until: number } | null = null
  let started = 0
  let bytesAtStart = 0
  const reply = (r: api.TransferReply) => api.sessionTransfer(tabId, r).catch(() => {})

  /** Folder (receive) or files (send); null = cancelled. `__transferPick` stands in for the dialog in tests. */
  async function pick (receive: boolean, protocol: string, multiple: boolean): Promise<string | string[] | null> {
    active = true
    term.write(`\r\n\x1b[32m\x1b[1m${protocol.replace('-DIR', '')}::${receive ? 'RECEIVE' : 'SEND'}::START\x1b[0m\r\n`)
    const testPick = (window as { __transferPick?: Picker }).__transferPick
    const dropped = !receive && preset && Date.now() < preset.until ? preset.files : null
    preset = null
    if (dropped) return dropped
    let picked: string | string[] | null = null
    try {
      picked = testPick ? testPick(receive, protocol) : receive
        ? await open({ directory: true, defaultPath: localStorage.getItem(lastDirKey) || undefined, title: 'Save to folder' })
        : protocol === 'TRZSZ-DIR'
          ? await open({ directory: true, multiple: true, title: 'Choose directories to send' })
          : await open({ multiple, title: multiple ? 'Choose some files to send' : 'Choose a file to send' })
    } catch { /* dialog failed: cancelled */ }
    if (!picked || (Array.isArray(picked) && !picked.length)) return null
    if (receive) try { localStorage.setItem(lastDirKey, picked as string) } catch { /* private mode */ }
    return picked
  }

  async function start (receive: boolean, protocol: string) {
    const picked = await pick(receive, protocol.toUpperCase(), true)
    if (!picked) return reply({ action: 'cancel' })
    reply(receive ? { action: 'receive', dir: picked as string } : { action: 'send', files: picked as string[] })
  }

  return {
    get active () { return active },
    preset (files: string[]) { preset = { files, until: Date.now() + 10000 } },
    /** XMODEM from the menu: the remote must already run `sx file` (receive) / `rx file` (send). */
    async xmodem (receive: boolean) {
      if (active) return
      const picked = await pick(receive, 'XMODEM', false)
      if (!picked) {
        active = false
        term.write('\x1b[33mXMODEM: cancelled\x1b[0m\r\n')
        return
      }
      if (receive) term.write('\x1b[36mWaiting for the remote to send...\x1b[0m\r\n')
      reply(receive ? { action: 'xmodemReceive', dir: picked as string } : { action: 'xmodemSend', file: [picked].flat()[0] })
    },
    onEvent (e: api.TransferEvent) {
      if (e.event === 'start') {
        start(e.receive, e.protocol)
      } else if (e.event === 'progress') {
        if (!started || e.done < bytesAtStart) { started = Date.now(); bytesAtStart = e.done }
        const secs = (Date.now() - started) / 1000
        const speed = secs > 0.2 ? (e.done - bytesAtStart) / secs : 0
        // one line per file, redrawn in place; the terminal wraps long ones, so clear below too
        term.write('\r\x1b[J' + progressLine(e.name, e.size, e.done, speed, e.complete) + (e.complete ? '\r\n' : '\r'))
        if (e.complete) started = 0
      } else {
        active = false
        started = 0
        term.write(e.error
          ? `\r\n\x1b[33m\x1b[1mTransfer: ${e.error}\x1b[0m\r\n`
          : '\x1b[32m\x1b[1mTransfer::END\x1b[0m\r\n')
        term.focus()
      }
    },
    /** While a transfer runs: true = swallowed (Ctrl+C cancels). */
    onInput (d: string) {
      if (!active) return false
      if (d === '\x03') reply({ action: 'cancel' })
      return true
    }
  }
}
