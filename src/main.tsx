import { createRoot } from 'react-dom/client'
import App from './components/app'
import { get } from './store'
import { loadAll } from './store/data'
import * as tabs from './store/tabs'
import { useStore } from './store'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles/app.css'
import type { Tab } from './types'
import { paneCount } from './common/constants'
import { initLaunch } from './store/launch'
import { startAutoSync } from './store/sync'
import * as api from './api'
import Login from './components/auth/login'
import { loadWorkspace } from './store/workspace'
import { terminals } from './components/terminal/registry'

const lastTabsKey = 'last-tabs'

/**
 * electerm's openInitSessions: reopen last tabs, else the start bookmarks,
 * else one local shell.
 * Secrets are never written to localStorage; bookmark tabs are re-read from
 * their bookmark on restore.
 */
function restoreOrDefaultTabs () {
  const { config, bookmarks, layout } = get()
  const last = config.restoreSessionOnStart ? JSON.parse(localStorage.getItem(lastTabsKey) || '[]') as Tab[] : []
  for (const { id: _id, status: _s, reloadCount: _r, batch, ...tab } of last) {
    const b = bookmarks.find(x => x.id === tab.srcId)
    tabs.addTab(b || { ...tab, id: tab.srcId }, Math.min(batch, paneCount(layout) - 1))
  }
  const start = config.onStartSessions
  if (config.restoreSessionOnStart) {
    // restored above
  } else if (typeof start === 'string' && start) {
    loadWorkspace(start)
  } else {
    const ids = Array.isArray(start) ? start : []
    bookmarks.filter(b => ids.includes(b.id)).forEach(b => tabs.addTab(b))
    if (!ids.length && config.initDefaultTabOnStart) tabs.addTab()
  }
  useStore.subscribe((s, prev) => {
    if (s.tabs === prev.tabs) return
    const safe = s.tabs.map(({ password: _p, passphrase: _pp, privateKey: _k, connectionHoppings: _h, ...t }) => t)
    localStorage.setItem(lastTabsKey, JSON.stringify(safe))
  })
}

async function boot () {
  const auth = await api.authState()
  if (!auth.unlocked) {
    // nothing is loaded (and the backend serves no data) until the password matches
    const root = createRoot(document.getElementById('container')!)
    await new Promise<void>(resolve => root.render(<Login onUnlock={resolve} />))
    root.unmount()
  }
  await loadAll()
  restoreOrDefaultTabs()
  initLaunch()
  startAutoSync()
  // scripted UI checks in dev builds; VITE_PERF=1 vite build exposes it for timing a production bundle
  if (import.meta.env.DEV || import.meta.env.VITE_PERF) Object.assign(window, { __app: { store: useStore, tabs, api, terminals } })
  createRoot(document.getElementById('container')!).render(<App />)
}

boot().catch(e => {
  document.body.textContent = 'failed to start: ' + e
})
