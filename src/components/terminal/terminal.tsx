/**
 * One xterm.js instance bound to one backend session. Remounted (via `key`)
 * to reconnect. Output arrives as raw bytes over a Tauri channel and is
 * written straight into xterm, no string round-trip.
 *
 * Feature modules live next to this file: keys.ts (keyboard), session-log.ts
 * (logging), search-bar.tsx, interactive-prompt.tsx.
 */
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { isShortcut } from '../../common/shortcuts'
import { createTransferUi } from './transfer-ui'
import { dropFiles } from './file-drop'
import { dragMime } from '../sftp/fs-utils'
import { createPasswordWatch } from './password-prompt'
import TermBackground, { bgActive, resolveBg } from './term-background'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SerializeAddon } from '@xterm/addon-serialize'
import { restoreCwdCommand, screenSnapshot } from './reload-state'
import { Dropdown, Modal, message, notification, type MenuProps } from 'antd'
import {
  CheckSquareOutlined, CloseCircleOutlined, CloudDownloadOutlined, CloudUploadOutlined, CopyOutlined, PlayCircleFilled, ReloadOutlined, SaveOutlined, SearchOutlined, StopOutlined, SwitcherOutlined
} from '@ant-design/icons'
import { openUrl } from '@tauri-apps/plugin-opener'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import '@xterm/xterm/css/xterm.css'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { isMac } from '../../common/constants'
import { get, useStore } from '../../store'
import { currentTheme } from '../../store/data'
import { closeTab, reloadTab, updateTab } from '../../store/tabs'
import { addCmdHistory } from '../../store/commands'
import { codecOptions, sessionOptions } from './session-options'
import { terminals } from './registry'
import { keyHandler } from './keys'
import { Keepalive } from './keepalive'
import { requireAltForMouse } from './mouse-alt'
import { CommandTracker, Injector, detectShellType, integrationCommand, parseRemoteShell } from './shell-integration'
import { compileKeywords, highlight, type Pattern } from './highlight'
import { TriggerEngine } from './triggers'
import { effectiveTriggers } from '../../store/triggers'
import { recordQuickCommandInput } from '../../store/quick-commands'
import { closeSuggestions, currentInput, suggest } from './suggestions'
import { SessionLog, bufferText, logName } from './session-log'
import SearchBar from './search-bar'
import InteractivePrompt from './interactive-prompt'
import type { Tab } from '../../types'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'

interface Props {
  tab: Tab
  visible: boolean
}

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

/** `<dataDir>/session_logs`, electerm's default log folder. */
export const logDir = () => get().config.sessionLogPath || get().appInfo.dataDir + '/session_logs'

export default function TerminalView ({ tab, visible }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const logRef = useRef<SessionLog | null>(null)
  /** this terminal's own log timestamp switch (info panel); null = the setting */
  const stampRef = useRef<boolean | null>(null)
  const keepaliveRef = useRef<Keepalive | null>(null)
  const injectRef = useRef<(() => void) | null>(null)
  /** config changed while hidden (applied when shown) */
  const optionsStale = useRef(false)
  /** the xterm theme in use, as JSON */
  const lastTheme = useRef('')
  // fit to the box, then repaint: the WebGL canvas is cleared on resize and
  // would otherwise stay blank until the next output arrives
  const refit = () => {
    const term = termRef.current
    if (!term || !fitRef.current) return
    fitRef.current.fit()
    term.refresh(0, term.rows - 1)
  }
  const [searchOpen, setSearchOpen] = useState(false)
  const [prompts, setPrompts] = useState<api.PromptEvent[]>([])
  const [recording, setRecording] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const [normalLines, setNormalLines] = useState<string[]>([])
  const config = useStore(s => s.config)
  const themeId = useStore(s => s.config.theme)
  const userThemes = useStore(s => s.terminalThemes) // a custom theme may be edited live

  /** theme, with a see-through background when a terminal background is set */
  function termTheme () {
    const theme = currentTheme().themeConfig
    const path = resolveBg(get().config, get().tabs.find(x => x.id === tab.id)?.terminalBackground).terminalBackgroundImagePath
    return bgActive(path) ? { ...theme, background: 'rgba(0,0,0,0)' } : theme
  }

  function startLog (path: string) {
    logRef.current?.dispose()
    logRef.current = new SessionLog(termRef.current!, path, () => stampRef.current ?? get().config.addTimeStampToTermLog)
  }
  function stopLog () {
    logRef.current?.dispose()
    logRef.current = null
  }

  // create terminal + session once per mount
  useEffect(() => {
    const cfg = get().config
    const theme = termTheme()
    lastTheme.current = JSON.stringify(theme)
    const fontSize = tab.fontSize || cfg.fontSize
    const fontFamily = tab.fontFamily || cfg.fontFamily
    // born at its final size when this font was measured before: fit() then
    // has nothing to redo, and the shell can start before xterm's DOM exists
    const size = initialSize(box.current!, fontFamily, fontSize, cfg.scrollback)
    const term = new Terminal({
      ...size,
      fontSize,
      fontFamily,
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
    const fit = new FitAddon()
    const search = new SearchAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon((ev, uri) => {
      if (!get().config.ctrlOrMetaOpenTerminalLink || ev.ctrlKey || ev.metaKey) openUrl(uri)
    }))
    const serialize = new SerializeAddon()
    term.loadAddon(serialize)
    // restoreTerminalSessionOnReload: the old screen first (see store/tabs reloadTab)
    const restored = tab.reloadState
    if (restored?.screen) term.write(restored.screen + '\r\n')
    termRef.current = term
    fitRef.current = fit
    /** DOM + renderer; runs after the session is started (see below) */
    const mount = () => {
      term.open(box.current!)
      if (cfg.rendererType === 'canvas') {
        try {
          const gl = new WebglAddon()
          gl.onContextLoss(() => gl.dispose())
          term.loadAddon(gl)
        } catch { /* falls back to DOM renderer */ }
      }
      fit.fit()
      rememberCellSize(term, fontFamily, fontSize)
    }
    // first terminal of this font: measure before starting the shell
    const mountLate = !!size.cols
    if (!mountLate) mount()

    const id = tab.id
    let alive = true
    let closed = false
    let reconnectTimer = 0
    const cur = () => get().tabs.find(x => x.id === id)
    // saved-password picker: a password prompt in the output opens it at the cursor (only when some bookmark has a password)
    let pwTimer = 0
    const pwWatch = createPasswordWatch(() => {
      clearTimeout(pwTimer)
      pwTimer = window.setTimeout(() => {
        if (pwWatch.detected && get().activeTabIds[get().currentBatch] === id) suggest(id, term, true)
      }, 100)
    }, () => { if (get().suggest?.password && get().suggest?.tabId === id) closeSuggestions() })
    let pwBookmarks: unknown = null
    let pwOn = false
    const passwordsSaved = () => {
      const bms = get().bookmarks
      if (bms !== pwBookmarks) { pwBookmarks = bms; pwOn = bms.some(b => b.password) }
      return pwOn
    }
    const transfer = createTransferUi(term, id)
    const input = (s: string) => {
      if (closed || transfer.onInput(s)) return
      pwWatch.input(s)
      api.sessionWrite(id, s).catch(() => {})
    }
    const keepalive = new Keepalive(term, input)
    const unMouse = requireAltForMouse(term, box.current!, () => !!(cur()?.terminalOverrides?.mouseEventsRequireAlt ?? get().config.mouseEventsRequireAlt))
    // ctrl+wheel (rebindable) zooms this terminal's font
    const onWheel = (e: WheelEvent) => {
      const step = isShortcut('terminal_zoominTerminal', e) ? 1 : isShortcut('terminal_zoomoutTerminal', e) ? -1 : 0
      if (!step) return
      e.preventDefault()
      e.stopPropagation()
      const size = (cur()?.fontSize || get().config.fontSize) + step
      updateTab(id, { fontSize: Math.max(6, Math.min(64, size)) })
    }
    const wheelEl = box.current!
    wheelEl.addEventListener('wheel', onWheel, { capture: true, passive: false })
    keepaliveRef.current = keepalive
    let lastOutput = Date.now()
    // command suggestions follow the echo (backspace etc.), 80ms debounced
    let suggestTimer = 0
    const suggestOn = () => !!(cur()?.terminalOverrides?.showCmdSuggestions ?? get().config.showCmdSuggestions) &&
      get().activeTabIds[get().currentBatch] === id
    const refreshSuggest = () => {
      clearTimeout(suggestTimer)
      suggestTimer = window.setTimeout(() => suggestOn() ? suggest(id, term) : closeSuggestions(), 80)
    }
    const written = () => {
      lastOutput = Date.now()
      keepalive.onOutput()
      if (get().suggest?.tabId === id) refreshSuggest()
    }
    const tracker = new CommandTracker(term, { cwd: cwd => updateTab(id, { cwd }), command: addCmdHistory })
    const injector = new Injector(s => term.write(s, written))
    const decoder = new TextDecoder()
    const opts = sessionOptions(tab, cfg, term.cols, term.rows)
    const startSize = [term.cols, term.rows]

    /**
     * Type the shell integration once, when something needs it (sftp follow;
     * electerm also: cmd suggestions, session restore). Waits for the shell
     * to go quiet first, so the line lands on a prompt.
     */
    let injected = false
    injectRef.current = async () => {
      if (injected || closed) return
      injected = true
      const shell = tab.type === 'ssh'
        ? parseRemoteShell(await api.sshExec(id, 'printf "%s\\n" "$SHELL"').then(r => r.stdout, () => ''))
        : tab.type === 'local' ? detectShellType((opts as { exec?: string }).exec || get().appInfo.defaultShell) : ''
      const cmd = shell && integrationCommand(shell)
      if (!cmd) return
      for (let i = 0; i < 30 && Date.now() - lastOutput < 400; i++) await new Promise(resolve => setTimeout(resolve, 100))
      if (closed || tracker.active) return
      injector.start()
      input(cmd)
    }
    const wantIntegration = () => !!(cur()?.sftpPathFollowSsh ?? get().config.sftpPathFollowSsh) ||
      get().config.restoreTerminalSessionOnReload ||
      !!(cur()?.terminalOverrides?.showCmdSuggestions ?? get().config.showCmdSuggestions)
    const taps = new Set<(text: string) => void>()
    const log = {
      path: () => logRef.current?.path ?? '',
      defaultPath: () => `${logDir()}/${logName(tab)}.log`,
      start: (path?: string) => startLog(path || log.defaultPath()),
      stop: stopLog,
      stamp: () => stampRef.current ?? get().config.addTimeStampToTermLog,
      setStamp: (v: boolean) => { stampRef.current = v }
    }
    const reloadState = () => ({ cwd: cur()?.cwd || '', screen: screenSnapshot(term, serialize) })
    terminals.set(id, { term, search, input, openSearch: () => setSearchOpen(true), taps, transfer, log, reloadState })

    term.onData(d => {
      if (closed) {
        clearTimeout(reconnectTimer) // any key cancels the auto reconnect
        if (d === '\r') reloadTab(id)
        return
      }
      keepalive.onInput(d)
      recordQuickCommandInput(id, d)
      if (d === '\r' || d === '\n') {
        // without shell integration, history comes from the typed line (electerm's manual history)
        if (!tracker.active && !pwWatch.detected && term.buffer.active.type === 'normal') addCmdHistory(currentInput(term).trim())
        clearTimeout(suggestTimer)
        closeSuggestions()
      } else if (suggestOn() && !pwWatch.detected) refreshSuggest()
      input(d)
      // electerm's broadcast input: typing here also types into every other terminal
      if (cur()?.broadcastInput) {
        for (const [other, h] of terminals) {
          if (other !== id && get().tabs.find(x => x.id === other)?.pane === 'terminal') h.input(d)
        }
      }
    })
    term.onBinary(d => !transfer.active && api.sessionWriteBinary(id, d).catch(() => {}))
    term.onResize(({ cols, rows }) => { if (!closed) api.sessionResize(id, cols, rows).catch(() => {}) })
    term.onSelectionChange(() => {
      setHasSelection(term.hasSelection())
      if (get().config.copyWhenSelect && term.hasSelection()) {
        writeText(term.getSelection())
      }
    })
    term.attachCustomKeyEventHandler(keyHandler(term, {
      send: input,
      copy: () => writeText(term.getSelection()),
      paste,
      pasteSelected: () => term.hasSelection() && term.paste(term.getSelection()),
      search: () => setSearchOpen(true),
      clear: () => term.clear(),
      showNormalBuffer: () => {
        const b = term.buffer.normal
        setNormalLines(Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? ''))
      },
      config: () => ({ ...get().config, ...cur()?.terminalOverrides })
    }))
    if (cfg.saveTerminalLogToFile) startLog(`${logDir()}/${logName(tab)}.log`)

    const onClose = (reason: string | null) => {
      closed = true
      if (!alive) return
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
        reconnectTimer = window.setTimeout(() => alive && get().config.autoReconnectTerminal && reloadTab(id), 3000)
      }
    }

    let gotData = false
    term.write(tab.type === 'local' ? '' : `\x1b[2m${t('connecting')}...\x1b[0m\r\n`)
    const onPrompt = (p: api.PromptEvent) => setPrompts(ps => [...ps, p])
    // keyword highlight works on text, so only then is output decoded here
    let kwSource: unknown
    let kw: Pattern[] = []
    const patterns = () => {
      if (cur()?.terminalOverrides?.disableKeywordHighlight ?? get().config.disableKeywordHighlight) return []
      const k = get().config.keywords
      if (k !== kwSource) kw = compileKeywords((kwSource = k))
      return kw
    }
    // triggers answer the output they match (electerm term-attach initTriggerManager)
    const engine = new TriggerEngine(input, ({ rule, matched, kind }) => {
      if (kind === 'notify') {
        notification.warning({
          title: t('triggers') + ': ' + (rule.name || rule.match.value),
          description: matched.slice(-240),
          duration: 6
        })
      }
    })
    let triggerSource: unknown[] = []
    const triggersOn = () => {
      const tb = cur()
      const src = [get().triggers, tb?.triggers, tb?.triggerOverrides]
      if (src.some((x, i) => x !== triggerSource[i])) {
        triggerSource = src
        engine.setTriggers(effectiveTriggers(get().triggers, tb))
      }
      return engine.rules.length > 0
    }
    const onData = (d: Uint8Array) => {
      gotData = true
      if (Date.now() < keepalive.suppressUntil) return
      if (injector.active && injector.feed(decoder.decode(d, { stream: true }))) return
      const p = patterns()
      const trig = triggersOn()
      const pw = passwordsSaved()
      if (!p.length && !trig && !taps.size && !pw) return term.write(d, written)
      const text = decoder.decode(d, { stream: true })
      if (pw) pwWatch.output(text)
      if (trig) engine.push(text)
      for (const tap of taps) tap(text)
      term.write(p.length ? highlight(text, p) : text, written)
    }
    api.sessionStart(id, opts, codecOptions(tab), onData, onClose, onPrompt, transfer.onEvent)
      .finally(() => alive && setPrompts([])) // the backend gave up waiting
      .then(() => {
        if (!alive) return
        // a resize while it connected reached no session yet
        if (term.cols !== startSize[0] || term.rows !== startSize[1]) api.sessionResize(id, term.cols, term.rows).catch(() => {})
        updateTab(id, { status: 'success', error: undefined, shareFrom: undefined, reloadState: undefined })
        // local tabs started there already (session options)
        if (restored?.cwd && tab.type !== 'local') {
          const cd = restoreCwdCommand(restored.cwd)
          if (cd) input(cd + '\r')
        }
        keepalive.set(!!cur()?.keepaliveEnabled)
        if (wantIntegration()) injectRef.current?.()
        for (const s of tab.runScripts || []) {
          if (s.script) setTimeout(() => input(s.script + '\r'), s.delay || 0)
        }
      })
      .catch(e => onClose(String(e)))
    // the shell starts (backend threads) while xterm builds its DOM here
    if (mountLate) mount()

    return () => {
      alive = false
      unMouse()
      wheelEl.removeEventListener('wheel', onWheel, true)
      clearTimeout(reconnectTimer)
      keepalive.dispose()
      clearTimeout(suggestTimer)
      clearTimeout(pwTimer)
      tracker.dispose()
      injector.dispose()
      injectRef.current = null
      stopLog()
      terminals.delete(id)
      api.sessionClose(id).catch(() => {})
      term.dispose()
    }
  }, [])

  // session toolbar toggles
  useEffect(() => { if (tab.sftpPathFollowSsh && tab.status === 'success') injectRef.current?.() }, [tab.sftpPathFollowSsh, tab.status])
  useEffect(() => { keepaliveRef.current?.set(!!tab.keepaliveEnabled && tab.status === 'success') }, [tab.keepaliveEnabled, tab.status])
  useEffect(() => {
    // DECAWM: ?7l = no wrap, ?7h = wrap
    if (tab.wrapDisabled !== undefined) termRef.current?.write(tab.wrapDisabled ? '\x1b[?7l' : '\x1b[?7h')
  }, [tab.wrapDisabled])

  // keep size in sync with the box
  useEffect(() => {
    const ob = new ResizeObserver(() => {
      if (box.current?.offsetParent) requestAnimationFrame(refit)
    })
    ob.observe(box.current!)
    return () => ob.disconnect()
  }, [])

  // live config / theme updates. A hidden terminal only notes them: a new font
  // or theme re-measures and reflows the whole scrollback (~50ms a terminal),
  // so it is done once, when the terminal is shown again.
  function applyOptions () {
    const term = termRef.current
    if (!term) return
    optionsStale.current = false
    const cfg = get().config
    const tb = get().tabs.find(x => x.id === tab.id) ?? tab
    term.options.fontSize = tb.fontSize || cfg.fontSize
    term.options.fontFamily = tb.fontFamily || cfg.fontFamily
    term.options.cursorBlink = cfg.cursorBlink
    term.options.cursorStyle = cfg.cursorStyle
    term.options.scrollback = cfg.scrollback
    term.options.rightClickSelectsWord = cfg.rightClickSelectsWord
    term.options.scrollOnEraseInDisplay = cfg.scrollOnEraseInDisplay
    term.options.screenReaderMode = cfg.screenReaderMode
    // a theme object always counts as new to xterm (full repaint): only on a real change
    const theme = termTheme()
    const key = JSON.stringify(theme)
    if (key !== lastTheme.current) {
      lastTheme.current = key
      term.options.theme = theme
    }
    refit()
  }
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  useEffect(() => {
    if (visibleRef.current) applyOptions()
    else optionsStale.current = true
  }, [config, themeId, userThemes, tab.terminalBackground, tab.fontSize, tab.fontFamily])

  useEffect(() => {
    if (visible) {
      if (optionsStale.current) applyOptions()
      else refit()
      termRef.current?.focus()
    }
  }, [visible])

  /** Over 500 chars asks first, unless disableConfirmForLargeClipboardContent. */
  async function paste (confirmed = false) {
    const text = await readText().catch(() => '')
    if (!text) return
    if (!confirmed && text.length > 500 && !get().config.disableConfirmForLargeClipboardContent) {
      Modal.confirm({
        title: t('paste'),
        content: <pre className='paste-text'><code>{text}</code></pre>,
        onOk: () => paste(true)
      })
      return
    }
    termRef.current?.paste(text)
    termRef.current?.focus()
  }

  async function pickLogFile (title: string) {
    const path = await saveDialog({ title: t(title), defaultPath: `${logDir()}/${logName(tab)}.log`, filters: [{ name: 'Log files', extensions: ['log'] }] })
    return typeof path === 'string' ? path : null
  }

  /** Dump the scrollback, then keep logging into the same file. */
  async function saveTerminalLog () {
    const path = await pickLogFile('saveTerminalLogToFile')
    if (!path) return
    await api.fs.writeText('local', path, bufferText(termRef.current!))
    startLog(path)
    message.success(`${t('saveTerminalLogToFile')}: ${path}`)
  }

  async function record () {
    const path = await pickLogFile('record')
    if (!path) return
    startLog(path)
    setRecording(true)
    message.success(`${t('record')}: ${path}`)
  }

  function stopRecord () {
    const path = logRef.current?.path
    stopLog()
    setRecording(false)
    message.success(`${t('stopRecord')}: ${path}`)
  }

  const mod = isMac ? 'meta' : 'ctrl'
  const items: MenuProps['items'] = [
    { key: 'copy', icon: <CopyOutlined />, label: t('copy'), disabled: !hasSelection, extra: isMac ? 'meta+c' : 'ctrl+shift+c' },
    { key: 'paste', icon: <SwitcherOutlined />, label: t('paste'), extra: isMac ? 'meta+v' : 'ctrl+shift+v' },
    { key: 'pasteSelected', icon: <SwitcherOutlined />, label: t('pasteSelected'), disabled: !hasSelection },
    { key: 'selectall', icon: <CheckSquareOutlined />, label: t('selectall') },
    { key: 'clear', icon: <ReloadOutlined />, label: t('clear'), extra: isMac ? 'meta+l' : 'ctrl+shift+l' },
    { key: 'search', icon: <SearchOutlined />, label: t('search'), extra: `${mod}+f` },
    { key: 'saveLog', icon: <SaveOutlined />, label: t('saveTerminalLogToFile') },
    recording
      ? { key: 'stopRecord', icon: <StopOutlined />, label: t('stopRecord') }
      : { key: 'record', icon: <PlayCircleFilled />, label: t('record') },
    ...(tab.type === 'serial'
      ? [
          { type: 'divider' as const },
          { key: 'xmodemSend', icon: <CloudUploadOutlined />, label: 'XMODEM Send' },
          { key: 'xmodemReceive', icon: <CloudDownloadOutlined />, label: 'XMODEM Receive' }
        ]
      : [])
  ]
  function onMenu ({ key }: { key: string }) {
    const term = termRef.current!
    if (key === 'copy') writeText(term.getSelection())
    else if (key === 'paste') paste()
    else if (key === 'pasteSelected') term.paste(term.getSelection())
    else if (key === 'selectall') term.selectAll()
    else if (key === 'search') setSearchOpen(true)
    else if (key === 'clear') term.clear()
    else if (key === 'saveLog') saveTerminalLog()
    else if (key === 'record') record()
    else if (key === 'stopRecord') stopRecord()
    else if (key === 'xmodemSend' || key === 'xmodemReceive') terminals.get(tab.id)?.transfer.xmodem(key === 'xmodemReceive')
    term.focus()
  }

  function reply (p: api.PromptEvent, results: string[]) {
    setPrompts(ps => ps.filter(x => x !== p))
    api.sessionPromptReply(p.id, results).catch(() => {})
  }

  // right click: electerm's rightClickBehavior (legacy pasteWhenContextMenu = paste)
  const rightClick = config.pasteWhenContextMenu ? 'paste' : config.rightClickBehavior
  const termBox = (
    <div
      className='term-box'
      ref={box}
      onContextMenu={ev => {
        if (rightClick === 'paste') { ev.preventDefault(); paste() }
      }}
    />
  )
  return (
    <div
      className='term-wrap'
      data-term-id={tab.id}
      style={{ background: currentTheme().themeConfig.background }}
      onDragOver={e => { if (e.dataTransfer.types.includes(dragMime)) e.preventDefault() }}
      onDrop={e => {
        const raw = e.dataTransfer.getData(dragMime)
        if (!raw) return
        const { from, paths } = JSON.parse(raw) as { from: string, paths: string[] }
        dropFiles(tab.id, paths, from === 'local')
      }}
    >
      <TermBackground tab={tab} />
      {normalLines.length > 0 && (
        <div className='terminal-normal-buffer'>
          <pre className='terminal-normal-buffer-body'>{normalLines.join('\n').trimEnd()}</pre>
          <div className='terminal-normal-buffer-footer'>
            <span>Normal buffer content</span>
            <CloseCircleOutlined className='pointer' onClick={() => { setNormalLines([]); termRef.current?.focus() }} />
          </div>
        </div>
      )}
      {prompts[0] && <InteractivePrompt key={prompts[0].id} ev={prompts[0]} onReply={r => reply(prompts[0], r)} />}
      {searchOpen && termRef.current && (
        <SearchBar tabId={tab.id} onClose={() => { setSearchOpen(false); termRef.current?.focus() }} />
      )}
      {rightClick === 'context'
        ? <Dropdown menu={{ items, onClick: onMenu }} trigger={['contextMenu']}>{termBox}</Dropdown>
        : termBox}
    </div>
  )
}
