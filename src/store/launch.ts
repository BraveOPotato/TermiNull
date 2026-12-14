/**
 * Things that arrive from outside the window: launch argv, argv forwarded by a
 * second instance, deep links (both via the `open-argv` event), and the
 * update check.
 */
import { createElement } from 'react'
import { Modal, message, notification } from 'antd'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { commandLineTab, HELP } from '../common/command-line'
import { t } from '../common/i18n'
import { get } from './index'
import { addTab } from './tabs'
import { runBatchOpFile } from './batch-op'

const SUPPORTED = ['local', 'ssh', 'telnet', 'serial', 'ftp', 'web']

export function showCommandLineHelp () {
  Modal.info({ title: t('commandLineUsage'), width: 720, content: createElement('pre', { className: 'cli-help' }, HELP) })
}

export function openFromArgv (argv: string[]) {
  const r = commandLineTab(argv)
  if (!r) return
  if ('help' in r) return showCommandLineHelp()
  if ('batchOp' in r) return runBatchOpFile(r.batchOp).catch(e => message.error('batch operation: ' + (e instanceof Error ? e.message : e)))
  if (!SUPPORTED.includes(r.tab.type as string)) return message.error(`${r.tab.type}: not supported yet`)
  addTab(r.tab)
}

/** launch argv once per window (not again on a webview reload), then forwarded ones */
export function initLaunch () {
  if (!sessionStorage.getItem('argv-done')) {
    sessionStorage.setItem('argv-done', '1')
    openFromArgv(get().appInfo.argv)
    if (get().config.checkUpdateOnStart) checkUpdate().catch(() => {})
  }
  listen<string[]>('open-argv', e => openFromArgv(e.payload))
}

/** a > b for dotted versions; ignores pre-release suffixes */
export function newer (a: string, b: string) {
  const p = (v: string) => v.replace(/^v/, '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] || 0) > (y[i] || 0)
  return false
}

/**
 * Latest GitHub release of the repository in Cargo.toml (`package.repository`).
 * ponytail: no release channel until that field names a github repo; the check is a no-op till then.
 */
export async function checkUpdate (manual = false) {
  const { repository, version } = get().appInfo
  const repo = /github\.com\/([^/]+\/[^/.]+)/.exec(repository)?.[1]
  const rel = repo && await fetch(`https://api.github.com/repos/${repo}/releases/latest`).then(r => r.ok ? r.json() : null)
  if (rel?.tag_name && newer(rel.tag_name, version)) {
    notification.info({
      key: 'upgrade',
      duration: 0,
      title: `${t('newVersion')}: ${rel.tag_name}`,
      description: createElement('a', { onClick: () => openUrl(rel.html_url) }, t('download'))
    })
  } else if (manual) message.info(`${t('version')} ${version}`)
}
