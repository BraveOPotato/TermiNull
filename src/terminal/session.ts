/**
 * One terminal session: an xterm.js instance bound to one backend session,
 * with everything that happens between them (output pipeline, prompts,
 * reconnect, shell integration, triggers, logging, keepalive, broadcast).
 *
 * No React components here. The view (components/terminal/terminal.tsx) creates one per
 * mount, hands it its element, and renders `view` (prompts, search bar...).
 * Everything else (store, quick commands, shortcuts) reaches a live terminal
 * through `sessions`, never through xterm directly.
 *
 * Output arrives as raw bytes over a Tauri channel and goes straight into
 * xterm; it is only decoded when something needs text (keyword highlight,
 * triggers, taps, the password watch).
 */
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SerializeAddon } from '@xterm/addon-serialize'
import { createElement } from 'react'
import { Modal, message, notification } from 'antd'
import { openUrl } from '@tauri-apps/plugin-opener'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import * as api from '../api'
import { t } from '../common/i18n'
import { isShortcut } from '../common/shortcuts'
import { get, useStore } from '../store'
import { currentTheme } from '../store/data'
import { closeTab, reloadTab, updateTab } from '../store/tabs'
import { addCmdHistory } from '../store/commands'
import { effectiveTriggers } from '../store/triggers'
import { recordQuickCommandInput } from '../store/quick-commands'
import type { Config, Tab } from '../types'
import { bgActive, resolveBg } from './background'
import { effectiveConfig } from './effective-config'
import { createTransferUi } from './transfer-ui'
import { createPasswordWatch } from './password-prompt'
import { restoreCwdCommand, screenSnapshot } from './reload-state'
import { codecOptions, sessionOptions } from './session-options'
import { keyHandler } from './keys'
import { Keepalive } from './keepalive'
import { requireAltForMouse } from './mouse-alt'
import { CommandTracker, Injector, detectShellType, integrationCommand, parseRemoteShell } from './shell-integration'
import { compileKeywords, highlight, type Pattern } from './highlight'
import { TriggerEngine } from './triggers'
import { closeSuggestions, currentInput, suggest } from './suggest'
import { SessionLog, bufferText, logName } from './session-log'

/** Live terminal sessions by tab id. */
export const sessions = new Map<string, TerminalSession>()

// exposed for scripted UI checks in dev builds
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__terminals = sessions

/** What the view renders besides the terminal itself. */
export interface SessionView {
  prompts: api.PromptEvent[]
  searchOpen: boolean
  hasSelection: boolean
  /** full-screen app running: the normal buffer, shown on request */
  normalLines: string[]
  recording: boolean
}

/** `<dataDir>/session_logs`, electerm's default log folder. */
export const logDir = () => get().config.sessionLogPath || get().appInfo.dataDir + '/session_logs'

/** css cell size by font, from terminals already on screen */
const cellSizes = new Map<string, { width: number, height: number }>()
const cellKey = (family: string, size: number) => `${family}|${size}|${devicePixelRatio}`

function rememberCellSize (term: Terminal, family: string, size: number) {
  // private, like FitAddon's own use of it
  const cell = (term as unknown as { _core: { _renderService: { dimensions: { css: { cell: { width: number, height: number } } } } } })
    ._core._renderService.dimensions.css.cell
  if (cell.width && cell.height) cellSizes.set(cellKey(family, size), { ...cell })
}

/** FitAddon's arithmetic ahead of term.open(), when this font was measured before */
function initialSize (box: HTMLElement, family: string, size: number, scrollback: number) {
  const cell = cellSizes.get(cellKey(family, size))
  if (!cell) return {}
  const st = getComputedStyle(box)
  const width = parseInt(st.width) - (scrollback === 0 ? 0 : 14) // xterm's DEFAULT_SCROLL_BAR_WIDTH
  const height = parseInt(st.height)
  if (!(width > 0 && height > 0)) return {}
  return { cols: Math.max(2, Math.floor(width / cell.width)), rows: Math.max(1, Math.floor(height / cell.height)) }
}

export class TerminalSession {
  readonly id: string
  readonly term: Terminal
  readonly search = new SearchAddon()
  /** decoded output listeners (quick command wait steps) */
  readonly taps = new Set<(text: string) => void>()
  /** ZMODEM / XMODEM state and the XMODEM start */
  readonly transfer: ReturnType<typeof createTransferUi>

  view: SessionView = { prompts: [], searchOpen: false, hasSelection: false, normalLines: [], recording: false }
  private viewListeners = new Set<() => void>()

  private tab: Tab
  private fit = new FitAddon()
  private serialize = new SerializeAddon()
  private keepalive: Keepalive
  private tracker: CommandTracker
  private injector: Injector
  private pwWatch: ReturnType<typeof createPasswordWatch>
  private engine: TriggerEngine
  private sessionLog: SessionLog | null = null
  /** this terminal's own log timestamp switch (info panel); null = the setting */
  private logStamp: boolean | null = null
  private decoder = new TextDecoder()
  private cleanup: (() => void)[] = []
  private alive = true
  private closed = false
  private gotData = false
  private injected = false
  private lastOutput = Date.now()
  private visible = false
  /** config changed while hidden (applied when shown) */
  private optionsStale = false
  /** the xterm theme in use, as JSON */
  private lastTheme = ''
  private reconnectTimer = 0
  private suggestTimer = 0
  private pwTimer = 0
  // caches, refreshed when their store source changes
  private pwBookmarks: unknown = null
  private pwOn = false
  private kwSource: unknown
  private kw: Pattern[] = []
  private triggerSource: unknown[] = []
  /** local shell, for shell integration */
  private shellPath = ''

  /** Builds the terminal in `box` and starts the backend session. */
  constructor (tab: Tab, private box: HTMLElement) {
    this.id = tab.id
    this.tab = tab
    const cfg = this.config()
    const theme = this.theme()
    this.lastTheme = JSON.stringify(theme)
    // born at its final size when this font was measured before: fit() then
    // has nothing to redo, and the shell can start before xterm's DOM exists
    const size = initialSize(box, cfg.fontFamily, cfg.fontSize, cfg.scrollback)
    const term = this.term = new Terminal({
      ...size,
      fontSize: cfg.fontSize,
      fontFamily: cfg.fontFamily,
      scrollback: cfg.scrollback,
      cursorBlink: cfg.cursorBlink,
      cursorStyle: cfg.cursorStyle,
      wordSeparator: cfg.terminalWordSeparator,
      rightClickSelectsWord: cfg.rightClickSelectsWord,
      scrollOnEraseInDisplay: cfg.scrollOnEraseInDisplay,
      screenReaderMode: cfg.screenReaderMode,
      theme,
      allowProposedApi: true,
      allowTransparency: true,
      macOptionIsMeta: true
    })
    term.loadAddon(this.fit)
    term.loadAddon(this.search)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon((ev, uri) => {
      if (!get().config.ctrlOrMetaOpenTerminalLink || ev.ctrlKey || ev.metaKey) openUrl(uri)
    }))
    term.loadAddon(this.serialize)
    // restoreTerminalSessionOnReload: the old screen first (see store/tabs reloadTab)
    if (tab.reloadState?.screen) term.write(tab.reloadState.screen + '\r\n')
    // first terminal of this font: measure before starting the shell
    const mountLate = !!size.cols
    if (!mountLate) this.mount()

    const id = this.id
    // saved-password picker: a password prompt in the output opens it at the cursor (only when some bookmark has a password)
    this.pwWatch = createPasswordWatch(() => {
      clearTimeout(this.pwTimer)
      this.pwTimer = window.setTimeout(() => {
        if (this.pwWatch.detected && this.isActive()) suggest(id, term, true)
      }, 100)
    }, () => { if (get().suggest?.password && get().suggest?.tabId === id) closeSuggestions() })
    this.transfer = createTransferUi(term, id)
    this.keepalive = new Keepalive(term, this.input)
    this.cleanup.push(requireAltForMouse(term, box, () => !!this.config().mouseEventsRequireAlt))
    // ctrl+wheel (rebindable) zooms this terminal's font
    const onWheel = (e: WheelEvent) => {
      const step = isShortcut('terminal_zoominTerminal', e) ? 1 : isShortcut('terminal_zoomoutTerminal', e) ? -1 : 0
      if (!step) return
      e.preventDefault()
      e.stopPropagation()
      updateTab(id, { fontSize: Math.max(6, Math.min(64, this.config().fontSize + step)) })
    }
    box.addEventListener('wheel', onWheel, { capture: true, passive: false })
    this.cleanup.push(() => box.removeEventListener('wheel', onWheel, true))
    // middle click: copy the selection and paste it (clipboard when none); a mouse-tracking app gets it unless shift is held
    const onMiddle = (e: MouseEvent) => {
      if (e.button !== 1 || (term.modes.mouseTrackingMode !== 'none' && !e.shiftKey)) return
      e.preventDefault()
      e.stopPropagation()
      if (term.hasSelection()) { this.copy(); this.pasteSelected(); term.focus() } else this.paste()
    }
    box.addEventListener('mousedown', onMiddle, true)
    this.cleanup.push(() => box.removeEventListener('mousedown', onMiddle, true))
    const ob = new ResizeObserver(() => { if (box.offsetParent) requestAnimationFrame(this.refit) })
    ob.observe(box)
    this.cleanup.push(() => ob.disconnect())

    this.tracker = new CommandTracker(term, { cwd: cwd => updateTab(id, { cwd }), command: addCmdHistory })
    this.injector = new Injector(s => term.write(s, this.written))
    // triggers answer the output they match (electerm term-attach initTriggerManager)
    this.engine = new TriggerEngine(this.input, ({ rule, matched, kind }) => {
      if (kind === 'notify') {
        notification.warning({ title: t('triggers') + ': ' + (rule.name || rule.match.value), description: matched.slice(-240), duration: 6 })
      }
    })
    sessions.set(id, this)

    term.onData(this.onUserData)
    term.onBinary(d => !this.transfer.active && api.sessionWriteBinary(id, d).catch(() => {}))
    term.onResize(({ cols, rows }) => { if (!this.closed) api.sessionResize(id, cols, rows).catch(() => {}) })
    term.onSelectionChange(() => {
      if (term.hasSelection() !== this.view.hasSelection) this.setView({ hasSelection: term.hasSelection() })
      if (get().config.copyWhenSelect && term.hasSelection()) writeText(term.getSelection())
    })
    term.attachCustomKeyEventHandler(keyHandler(term, {
      send: this.input,
      copy: this.copy,
      paste: () => this.paste(),
      pasteSelected: this.pasteSelected,
      search: this.openSearch,
      clear: () => term.clear(),
      showNormalBuffer: () => {
        const b = term.buffer.normal
        this.setView({ normalLines: Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? '') })
      },
      config: () => this.config()
    }))
    if (cfg.saveTerminalLogToFile) this.startLog()
    this.cleanup.push(useStore.subscribe(this.onStore))
    if (tab.wrapDisabled !== undefined) this.applyWrap(tab.wrapDisabled)

    this.start()
    // the shell starts (backend threads) while xterm builds its DOM here
    if (mountLate) this.mount()
  }

  // ---------- for the view ----------

  subscribe = (fn: () => void) => {
    this.viewListeners.add(fn)
    return () => { this.viewListeners.delete(fn) }
  }

  private setView (patch: Partial<SessionView>) {
    this.view = { ...this.view, ...patch }
    for (const fn of this.viewListeners) fn()
  }

  /** Shown: apply what changed while hidden, refit, take focus. */
  setVisible (visible: boolean) {
    this.visible = visible
    if (!visible) return
    if (this.optionsStale) this.applyOptions()
    else this.refit()
    this.term.focus()
  }

  openSearch = () => this.setView({ searchOpen: true })
  closeSearch () {
    this.setView({ searchOpen: false })
    this.term.focus()
  }

  closeNormalBuffer () {
    this.setView({ normalLines: [] })
    this.term.focus()
  }

  replyPrompt (p: api.PromptEvent, results: string[]) {
    this.setView({ prompts: this.view.prompts.filter(x => x !== p) })
    api.sessionPromptReply(p.id, results).catch(() => {})
  }

  // ---------- for everyone ----------

  /** Send as if typed. */
  input = (s: string) => {
    if (this.closed || this.transfer.onInput(s)) return
    this.pwWatch.input(s)
    api.sessionWrite(this.id, s).catch(() => {})
  }

  focus () { this.term.focus() }

  /** DECCKM: arrow keys send SS3 sequences */
  get applicationCursor () { return !!this.term.modes.applicationCursorKeysMode }

  /** The command typed at the prompt so far. */
  typedInput () { return currentInput(this.term) }

  copy = () => { writeText(this.term.getSelection()) }
  pasteSelected = () => { if (this.term.hasSelection()) this.term.paste(this.term.getSelection()) }
  selectAll () { this.term.selectAll() }
  clear () { this.term.clear() }

  /** Over 500 chars asks first, unless disableConfirmForLargeClipboardContent. */
  async paste (confirmed = false) {
    const text = await readText().catch(() => '')
    if (!text) return
    if (!confirmed && text.length > 500 && !get().config.disableConfirmForLargeClipboardContent) {
      Modal.confirm({
        title: t('paste'),
        content: createElement('pre', { className: 'paste-text' }, createElement('code', null, text)),
        onOk: () => this.paste(true)
      })
      return
    }
    this.term.paste(text)
    this.term.focus()
  }

  /** screen + cwd for restoreTerminalSessionOnReload */
  reloadState () {
    return { cwd: this.cur()?.cwd || '', screen: screenSnapshot(this.term, this.serialize) }
  }

  // ---------- session log ----------

  /** '' while not logging */
  get logPath () { return this.sessionLog?.path ?? '' }
  get defaultLogPath () { return `${logDir()}/${logName(this.tab)}.log` }
  get logTimestamp () { return this.logStamp ?? get().config.addTimeStampToTermLog }
  set logTimestamp (v: boolean) { this.logStamp = v }

  startLog (path = this.defaultLogPath) {
    this.sessionLog?.dispose()
    this.sessionLog = new SessionLog(this.term, path, () => this.logTimestamp)
  }

  stopLog () {
    this.sessionLog?.dispose()
    this.sessionLog = null
  }

  private async pickLogFile (title: string) {
    const path = await saveDialog({ title: t(title), defaultPath: this.defaultLogPath, filters: [{ name: 'Log files', extensions: ['log'] }] })
    return typeof path === 'string' ? path : null
  }

  /** Dump the scrollback, then keep logging into the same file. */
  async saveLogAs () {
    const path = await this.pickLogFile('saveTerminalLogToFile')
    if (!path) return
    await api.fs.writeText('local', path, bufferText(this.term))
    this.startLog(path)
    message.success(`${t('saveTerminalLogToFile')}: ${path}`)
  }

  async record () {
    const path = await this.pickLogFile('record')
    if (!path) return
    this.startLog(path)
    this.setView({ recording: true })
    message.success(`${t('record')}: ${path}`)
  }

  stopRecord () {
    const path = this.logPath
    this.stopLog()
    this.setView({ recording: false })
    message.success(`${t('stopRecord')}: ${path}`)
  }

  dispose () {
    this.alive = false
    for (const fn of this.cleanup) fn()
    clearTimeout(this.reconnectTimer)
    clearTimeout(this.suggestTimer)
    clearTimeout(this.pwTimer)
    this.keepalive.dispose()
    this.tracker.dispose()
    this.injector.dispose()
    this.stopLog()
    sessions.delete(this.id)
    api.sessionClose(this.id).catch(() => {})
    this.term.dispose()
  }

  // ---------- internals ----------

  private cur () { return get().tabs.find(x => x.id === this.id) }
  private cfgCache: { config: unknown, tab: unknown, value: Config } | null = null
  /** effective settings; cached, the output pipeline reads them per chunk */
  private config () {
    const config = get().config
    const tab = this.cur() ?? this.tab
    if (this.cfgCache?.config !== config || this.cfgCache.tab !== tab) this.cfgCache = { config, tab, value: effectiveConfig(config, tab) }
    return this.cfgCache.value
  }
  private isActive () { return get().activeTabIds[get().currentBatch] === this.id }

  /** theme, with a see-through background when a terminal background is set */
  private theme () {
    const theme = currentTheme().themeConfig
    const path = resolveBg(get().config, this.cur()?.terminalBackground ?? this.tab.terminalBackground).terminalBackgroundImagePath
    return bgActive(path) ? { ...theme, background: 'rgba(0,0,0,0)' } : theme
  }

  /** DOM + renderer */
  private mount () {
    const cfg = this.config()
    this.term.open(this.box)
    if (cfg.rendererType === 'canvas') {
      try {
        const gl = new WebglAddon()
        gl.onContextLoss(() => gl.dispose())
        this.term.loadAddon(gl)
      } catch { /* falls back to DOM renderer */ }
    }
    this.fit.fit()
    rememberCellSize(this.term, cfg.fontFamily, cfg.fontSize)
  }

  // fit to the box, then repaint: the WebGL canvas is cleared on resize and
  // would otherwise stay blank until the next output arrives
  private refit = () => {
    this.fit.fit()
    this.term.refresh(0, this.term.rows - 1)
  }

  /**
   * Live config / theme updates. A hidden terminal only notes them: a new font
   * or theme re-measures and reflows the whole scrollback (~50ms a terminal),
   * so it is done once, when the terminal is shown again.
   */
  private applyOptions () {
    this.optionsStale = false
    const cfg = this.config()
    const o = this.term.options
    o.fontSize = cfg.fontSize
    o.fontFamily = cfg.fontFamily
    o.cursorBlink = cfg.cursorBlink
    o.cursorStyle = cfg.cursorStyle
    o.scrollback = cfg.scrollback
    o.rightClickSelectsWord = cfg.rightClickSelectsWord
    o.scrollOnEraseInDisplay = cfg.scrollOnEraseInDisplay
    o.screenReaderMode = cfg.screenReaderMode
    // a theme object always counts as new to xterm (full repaint): only on a real change
    const theme = this.theme()
    const key = JSON.stringify(theme)
    if (key !== this.lastTheme) {
      this.lastTheme = key
      o.theme = theme
    }
    this.refit()
  }

  // DECAWM: ?7l = no wrap, ?7h = wrap
  private applyWrap (off: boolean) { this.term.write(off ? '\x1b[?7l' : '\x1b[?7h') }

  /** reacts to config, theme and this tab's toolbar toggles */
  private onStore = (s: ReturnType<typeof get>, prev: ReturnType<typeof get>) => {
    const tb = s.tabs === prev.tabs ? undefined : s.tabs.find(x => x.id === this.id)
    const pt = tb && prev.tabs.find(x => x.id === this.id)
    const tabChanged = !!tb && tb !== pt
    if (s.config !== prev.config || s.terminalThemes !== prev.terminalThemes || (tabChanged &&
      (tb.terminalBackground !== pt?.terminalBackground || tb.fontSize !== pt?.fontSize || tb.fontFamily !== pt?.fontFamily))) {
      if (this.visible) this.applyOptions()
      else this.optionsStale = true
    }
    if (!tabChanged) return
    if ((tb.sftpPathFollowSsh !== pt?.sftpPathFollowSsh || tb.status !== pt?.status) && tb.sftpPathFollowSsh && tb.status === 'success') this.injectIntegration()
    if (tb.keepaliveEnabled !== pt?.keepaliveEnabled || tb.status !== pt?.status) this.keepalive.set(!!tb.keepaliveEnabled && tb.status === 'success')
    if (tb.wrapDisabled !== pt?.wrapDisabled && tb.wrapDisabled !== undefined) this.applyWrap(tb.wrapDisabled)
  }

  private written = () => {
    this.lastOutput = Date.now()
    this.keepalive.onOutput()
    if (get().suggest?.tabId === this.id) this.refreshSuggest()
  }

  // command suggestions follow the echo (backspace etc.), 80ms debounced
  private suggestOn () { return !!this.config().showCmdSuggestions && this.isActive() }
  private refreshSuggest () {
    clearTimeout(this.suggestTimer)
    this.suggestTimer = window.setTimeout(() => this.suggestOn() ? suggest(this.id, this.term) : closeSuggestions(), 80)
  }

  /** typed by the user (xterm onData) */
  private onUserData = (d: string) => {
    if (this.closed) {
      clearTimeout(this.reconnectTimer) // any key cancels the auto reconnect
      if (d === '\r') reloadTab(this.id)
      return
    }
    this.keepalive.onInput(d)
    recordQuickCommandInput(this.id, d)
    if (d === '\r' || d === '\n') {
      // without shell integration, history comes from the typed line (electerm's manual history)
      if (!this.tracker.active && !this.pwWatch.detected && this.term.buffer.active.type === 'normal') addCmdHistory(currentInput(this.term).trim())
      clearTimeout(this.suggestTimer)
      closeSuggestions()
    } else if (this.suggestOn() && !this.pwWatch.detected) this.refreshSuggest()
    this.input(d)
    // electerm's broadcast input: typing here also types into every other terminal
    if (this.cur()?.broadcastInput) {
      for (const [other, s] of sessions) {
        if (other !== this.id && get().tabs.find(x => x.id === other)?.pane === 'terminal') s.input(d)
      }
    }
  }

  // ---------- output pipeline ----------

  private passwordsSaved () {
    const bms = get().bookmarks
    if (bms !== this.pwBookmarks) { this.pwBookmarks = bms; this.pwOn = bms.some(b => b.password) }
    return this.pwOn
  }

  private patterns () {
    if (this.config().disableKeywordHighlight) return []
    const k = get().config.keywords
    if (k !== this.kwSource) this.kw = compileKeywords((this.kwSource = k))
    return this.kw
  }

  private triggersOn () {
    const tb = this.cur()
    const src = [get().triggers, tb?.triggers, tb?.triggerOverrides]
    if (src.some((x, i) => x !== this.triggerSource[i])) {
      this.triggerSource = src
      this.engine.setTriggers(effectiveTriggers(get().triggers, tb))
    }
    return this.engine.rules.length > 0
  }

  /** backend bytes -> xterm */
  private onOutput = (d: Uint8Array) => {
    this.gotData = true
    if (Date.now() < this.keepalive.suppressUntil) return
    if (this.injector.active && this.injector.feed(this.decoder.decode(d, { stream: true }))) return
    const p = this.patterns()
    const trig = this.triggersOn()
    const pw = this.passwordsSaved()
    // keyword highlight works on text, so only then is output decoded here
    if (!p.length && !trig && !this.taps.size && !pw) return this.term.write(d, this.written)
    const text = this.decoder.decode(d, { stream: true })
    if (pw) this.pwWatch.output(text)
    if (trig) this.engine.push(text)
    for (const tap of this.taps) tap(text)
    this.term.write(p.length ? highlight(text, p) : text, this.written)
  }

  // ---------- lifecycle ----------

  private start () {
    const { id, tab, term } = this
    const opts = sessionOptions(tab, get().config, term.cols, term.rows)
    const startSize = [term.cols, term.rows]
    this.shellPath = (opts as { exec?: string }).exec || get().appInfo.defaultShell
    term.write(tab.type === 'local' ? '' : `\x1b[2m${t('connecting')}...\x1b[0m\r\n`)
    const onPrompt = (p: api.PromptEvent) => this.setView({ prompts: [...this.view.prompts, p] })
    api.sessionStart(id, opts, codecOptions(tab), this.onOutput, this.onClose, onPrompt, this.transfer.onEvent)
      .finally(() => { if (this.alive) this.setView({ prompts: [] }) }) // the backend gave up waiting
      .then(() => {
        if (!this.alive) return
        // a resize while it connected reached no session yet
        if (term.cols !== startSize[0] || term.rows !== startSize[1]) api.sessionResize(id, term.cols, term.rows).catch(() => {})
        updateTab(id, { status: 'success', error: undefined, shareFrom: undefined, reloadState: undefined })
        // local tabs started there already (session options)
        const cwd = tab.reloadState?.cwd
        if (cwd && tab.type !== 'local') {
          const cd = restoreCwdCommand(cwd)
          if (cd) this.input(cd + '\r')
        }
        this.keepalive.set(!!this.cur()?.keepaliveEnabled)
        const cfg = this.config()
        if (cfg.sftpPathFollowSsh || cfg.restoreTerminalSessionOnReload || cfg.showCmdSuggestions) this.injectIntegration()
        for (const s of tab.runScripts || []) {
          if (s.script) setTimeout(() => this.input(s.script + '\r'), s.delay || 0)
        }
      })
      .catch(e => this.onClose(String(e)))
  }

  /**
   * Type the shell integration once, when something needs it (sftp follow;
   * electerm also: cmd suggestions, session restore). Waits for the shell
   * to go quiet first, so the line lands on a prompt.
   */
  private async injectIntegration () {
    if (this.injected || this.closed) return
    this.injected = true
    const { type } = this.tab
    const shell = type === 'ssh'
      ? parseRemoteShell(await api.sshExec(this.id, 'printf "%s\\n" "$SHELL"').then(r => r.stdout, () => ''))
      : type === 'local' ? detectShellType(this.shellPath) : ''
    const cmd = shell && integrationCommand(shell)
    if (!cmd) return
    for (let i = 0; i < 30 && Date.now() - this.lastOutput < 400; i++) await new Promise(resolve => setTimeout(resolve, 100))
    if (this.closed || this.tracker.active) return
    this.injector.start()
    this.input(cmd)
  }

  private onClose = (reason: string | null) => {
    this.closed = true
    if (!this.alive) return
    const { id, tab, term, gotData } = this
    if (!reason && tab.type === 'local') {
      closeTab(id)
      return
    }
    updateTab(id, { status: 'error', error: reason || t('disconnected'), neverConnected: !gotData })
    // never connected: drop the stale "Connecting..." line (ESC c, in-band so it follows the queued write)
    // remote sessions show the reason in the error banner; local ones only have the terminal
    // (remote: hide the cursor of the dead session, the banner says what to do)
    const why = tab.type === 'local'
      ? `\x1b[31m${reason || t('disconnected')}\x1b[0m\r\n\x1b[33m${t('pressEnterToReconnect')}\x1b[0m\r\n`
      : '\x1b[?25l'
    term.write(`${gotData ? '\r\n' : '\x1bc'}${why}`)
    // electerm's autoReconnectTerminal; never after the user cancelled a prompt
    if (get().config.autoReconnectTerminal && !reason?.includes('User cancel')) {
      term.write(`\x1b[2m${t('autoReconnectTerminal')}: 3s\x1b[0m\r\n`)
      this.reconnectTimer = window.setTimeout(() => this.alive && get().config.autoReconnectTerminal && reloadTab(id), 3000)
    }
  }
}
