/**
 * Shortcut combo strings (electerm terminal-key-combo.js / get-key-char.js):
 * `ctrl+shift+c`, `alt+↑`, `ctrl+▲` (wheel up), `a,b` alternatives,
 * `mod+1-9` for the number row. Pure, so node can run key-combo.test.ts.
 */

const keyChars: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  IntlBackslash: '\\', Semicolon: ';', Quote: '\'', Comma: ',', Period: '.', Slash: '/',
  NumpadDivide: '/', NumpadMultiply: '*', NumpadSubtract: '-', NumpadAdd: '+', NumpadDecimal: '.', NumpadEnter: 'enter',
  ArrowLeft: '←', ArrowUp: '↑', ArrowRight: '→', ArrowDown: '↓', mouseWheelUp: '▲', mouseWheelDown: '▼'
}

function keyChar (code: string) {
  if (/^Key[A-Z]$/.test(code)) return code[3].toLowerCase()
  if (/^Digit\d$/.test(code)) return code[5]
  if (/^Numpad\d$/.test(code)) return 'n' + code[6]
  return (keyChars[code] || code).toLowerCase()
}

/** The combo for a keydown or wheel event; '' without a modifier (plain keys belong to the program). */
export function eventCombo (e: KeyboardEvent | WheelEvent): string {
  const { ctrlKey, metaKey, shiftKey, altKey } = e
  if (!ctrlKey && !metaKey && !shiftKey && !altKey) return ''
  let code: string
  if (e.type === 'wheel') {
    const dy = (e as WheelEvent).deltaY
    if (!dy) return ''
    code = dy < 0 ? 'mouseWheelUp' : 'mouseWheelDown'
  } else {
    const k = e as KeyboardEvent
    if (k.isComposing || k.getModifierState?.('AltGraph') || !k.code || /^(Control|Shift|Alt|Meta|OS)(Left|Right)$/.test(k.code)) return ''
    code = k.code
  }
  return (ctrlKey ? 'ctrl+' : '') + (metaKey ? 'meta+' : '') + (shiftKey ? 'shift+' : '') + (altKey ? 'alt+' : '') + keyChar(code)
}

/** `a,b` alternatives; `mod+1-9` stands for the nine number keys. A comma key may precede the separator (`ctrl+,,alt+x`). */
export function alternatives (value?: string): string[] {
  if (!value) return []
  const nine = /^(.*\+)1-9$/.exec(value)
  if (nine) return Array.from({ length: 9 }, (_, i) => normalize(nine[1] + (i + 1)))
  return value.split(/,\s*(?=[^,\s])/).map(normalize)
}

const modOrder = ['ctrl', 'meta', 'shift', 'alt']

/** Modifiers in eventCombo's order, so `alt+shift+x` matches `shift+alt+x`. */
function normalize (combo: string) {
  const m = /^((?:(?:ctrl|meta|shift|alt)\+)*)(.+)$/i.exec(combo.trim().toLowerCase())
  if (!m) return combo
  const mods = m[1].split('+').filter(Boolean)
  return [...modOrder.filter(x => mods.includes(x)), m[2]].join('+')
}

export const matches = (combo: string, value?: string) => !!combo && alternatives(value).includes(combo)


// ---------- global hotkey accelerators (tauri / electron spelling) ----------

const accelKeys: Record<string, string> = { '↑': 'Up', '↓': 'Down', '←': 'Left', '→': 'Right', enter: 'Enter', escape: 'Escape', space: 'Space', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' }
const accelAliases: Record<string, string> = { control: 'ctrl', ctrl: 'ctrl', command: 'meta', cmd: 'meta', super: 'meta', meta: 'meta', option: 'alt', alt: 'alt', shift: 'shift', up: '↑', down: '↓', left: '←', right: '→', return: 'enter', esc: 'escape' }

/** `ctrl+shift+k` -> `Control+Shift+K`; '' when it can't be a global hotkey (wheel, no modifier). */
export function toAccelerator (combo: string, mac = false): string {
  const m = /^((?:(?:ctrl|meta|shift|alt)\+)+)(.+)$/.exec(normalize(combo))
  if (!m || /[▲▼]/.test(m[2])) return ''
  const mods = m[1].slice(0, -1).split('+').map(x => ({ ctrl: 'Control', meta: mac ? 'Command' : 'Super', alt: 'Alt', shift: 'Shift' })[x])
  const key = accelKeys[m[2]] || (/^n\d$/.test(m[2]) ? 'num' + m[2][1] : /^f\d+$/.test(m[2]) ? m[2].toUpperCase() : m[2].length === 1 ? m[2].toUpperCase() : '')
  return key ? [...mods, key].join('+') : ''
}

/** `Control+2` / `CmdOrCtrl+Shift+Up` -> `ctrl+2` / `ctrl+shift+↑`, for display and conflict checks. */
export function fromAccelerator (accel: string, mac = false): string {
  if (!accel) return ''
  const parts = accel.toLowerCase().split('+').map(x => x.trim())
  const key = parts.pop() || ''
  const mods = parts.map(p => p === 'commandorcontrol' || p === 'cmdorctrl' ? (mac ? 'meta' : 'ctrl') : accelAliases[p] || p)
  const k = accelAliases[key] && !['ctrl', 'meta', 'alt', 'shift'].includes(accelAliases[key]) ? accelAliases[key] : /^num\d$/.test(key) ? 'n' + key[3] : key
  return normalize([...mods, k].join('+'))
}
