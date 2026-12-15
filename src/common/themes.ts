/**
 * Terminal + UI themes. A theme = xterm colors (`themeConfig`) + app chrome
 * colors (`uiThemeConfig`, applied as CSS variables). Built-ins are ported from
 * electerm; the ~300 iTerm themes come from @electerm/electerm-themes, a
 * chunk of its own loaded on demand (loadItermThemes).
 */
import type { TerminalTheme } from '../types'

export const defaultThemeId = 'default'
export const defaultThemeLightId = 'defaultLight'

function parse (txt: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of txt.split('\n')) {
    const i = line.indexOf('=')
    if (i < 1) continue
    const k = line.slice(0, i).trim()
    const v = line.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

const uiDark = parse(`
main=#16181c
main-dark=#0e0f12
main-light=#23262c
text=#d3d6dc
text-light=#f3f4f6
text-dark=#8b919b
text-disabled=#5f646d
primary=#4fb8a3
info=#e2b25c
success=#7cc98a
error=#e8697a
warn=#e48d5c`)

const uiLight = parse(`
main=#f6f6f4
main-dark=#e8e8e4
main-light=#ffffff
text=#2b2e33
text-light=#111316
text-dark=#6c7079
text-disabled=#a3a6ac
primary=#1d8a75
info=#b7862c
success=#3f9a55
error=#c8455a
warn=#c2672f`)

export const builtinThemes: TerminalTheme[] = [
  {
    id: defaultThemeId,
    name: 'Default',
    readonly: true,
    uiThemeConfig: uiDark,
    themeConfig: {
      foreground: '#c8ccd3',
      background: '#121417',
      cursor: '#4fb8a3',
      cursorAccent: '#121417',
      selectionBackground: 'rgba(79, 184, 163, 0.32)',
      black: '#575757',
      red: '#FF2C6D',
      green: '#19f9d8',
      yellow: '#FFB86C',
      blue: '#45A9F9',
      magenta: '#FF75B5',
      cyan: '#B084EB',
      white: '#CDCDCD',
      brightBlack: '#757575',
      brightRed: '#FF2C6D',
      brightGreen: '#19f9d8',
      brightYellow: '#FFCC95',
      brightBlue: '#6FC1FF',
      brightMagenta: '#FF9AC1',
      brightCyan: '#BCAAFE',
      brightWhite: '#E6E6E6'
    }
  },
  {
    id: defaultThemeLightId,
    name: 'Default Light',
    readonly: true,
    uiThemeConfig: uiLight,
    themeConfig: parse(`
background=#fbfbf9
foreground=#2b2e33
cursor=#1d8a75
selectionBackground=rgba(29, 138, 117, 0.22)
cursorAccent=#fbfbf9
black=#2b2e33
red=#c8455a
green=#3f8a4f
yellow=#a8741c
blue=#2f6fb5
magenta=#9a4f9e
cyan=#1d8a8a
white=#b9bcc2
brightBlack=#6c7079
brightRed=#d9566b
brightGreen=#4f9e5f
brightYellow=#c28a2a
brightBlue=#4383c9
brightMagenta=#ae63b2
brightCyan=#2a9e9e
brightWhite=#d6d8dc`)
  }
]

export const themeConfigKeys = Object.keys(builtinThemes[0].themeConfig)
export const uiThemeConfigKeys = Object.keys(uiDark)

/**
 * Parse electerm's theme text format (`themeName=x`, `main=#..`,
 * `terminal:background=#..`). Used for the bundled iTerm themes and imports.
 */
export function convertTheme (txt: string): Omit<TerminalTheme, 'id'> {
  const kv = parse(txt)
  const theme = { name: 'unnamed theme', themeConfig: {} as Record<string, string>, uiThemeConfig: {} as Record<string, string> }
  for (const [k, v] of Object.entries(kv)) {
    if (k === 'themeName') theme.name = v.slice(0, 50)
    else if (k.startsWith('terminal:')) {
      const key = k.slice(9) === 'selection' ? 'selectionBackground' : k.slice(9)
      theme.themeConfig[key] = v
    } else theme.uiThemeConfig[k] = v
  }
  return theme
}

/** Export back to text, so users can share themes like in electerm. */
export function themeToText (t: Omit<TerminalTheme, 'id'>) {
  return [
    `themeName=${t.name}`,
    ...Object.entries(t.uiThemeConfig).map(([k, v]) => `${k}=${v}`),
    ...Object.entries(t.themeConfig).map(([k, v]) => `terminal:${k}=${v}`)
  ].join('\n')
}

let itermCache: TerminalTheme[] = []
/** the iTerm themes once loaded, else none */
export const itermThemes = () => itermCache
export async function loadItermThemes () {
  if (!itermCache.length) {
    const texts = (await import('@electerm/electerm-themes')).default as string[]
    itermCache = texts.map(txt => {
      const th = convertTheme(txt)
      return { ...th, id: 'iterm:' + th.name, readonly: true }
    })
  }
  return itermCache
}

/** `w` parts of color a, the rest b (#rgb / #rrggbb); a non-hex input returns a */
export function mixColor (a: string, b: string, w: number) {
  const rgb = (c: string) => {
    let h = (/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(c.trim()) || [])[1]
    if (!h) return null
    if (h.length === 3) h = [...h].map(x => x + x).join('')
    const n = parseInt(h, 16)
    return [n >> 16, (n >> 8) & 255, n & 255]
  }
  const x = rgb(a)
  const y = rgb(b)
  if (!x || !y) return a
  return '#' + x.map((v, i) => Math.round(v * w + y[i] * (1 - w)).toString(16).padStart(2, '0')).join('')
}

export function isColorDark (color = '#000', threshold = 128) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})/i.exec(color.trim())
  if (!m) return true
  let h = m[1]
  if (h.length === 3) h = [...h].map(c => c + c).join('')
  const n = parseInt(h, 16)
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < threshold
}

// where the last click landed: a theme switch spreads out from there
let px = -1, py = -1
if (typeof window !== 'undefined') window.addEventListener('pointerdown', e => { px = e.clientX; py = e.clientY }, true)

/**
 * Run a DOM-changing update as a view transition: the new look is revealed
 * in a growing circle from the last click (app.css ::view-transition-new).
 * Falls back to a plain update without the API or with reduced motion.
 */
export function withViewTransition (update: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update()
  const w = innerWidth, h = innerHeight
  const x = px < 0 ? w / 2 : px, y = py < 0 ? 0 : py
  const root = document.documentElement.style
  root.setProperty('--vt-x', x + 'px')
  root.setProperty('--vt-y', y + 'px')
  root.setProperty('--vt-r', Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) + 'px')
  document.startViewTransition(update)
}

/** Write the UI theme into the `#theme-css` <style> as CSS variables. */
export function applyUiTheme (ui: Record<string, string>) {
  const vars = Object.entries({ ...uiDark, ...ui }).map(([k, v]) => `--${k}: ${v};`)
  vars.push(`--primary-contrast: ${isColorDark(ui.primary) ? '#fff' : '#000'};`)
  // created here, not in index.html: Tauri release builds nonce every <style> in the html,
  // and a style-src nonce disables 'unsafe-inline', which blocks antd's runtime styles
  let el = document.getElementById('theme-css')
  if (!el) {
    el = document.createElement('style')
    el.id = 'theme-css'
    document.head.appendChild(el)
  }
  el.textContent = `:root {\n${vars.join('\n')}\n}`
}
