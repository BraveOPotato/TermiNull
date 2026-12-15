/**
 * Declarative auto-responder (ZocRespond style), ported from electerm's
 * terminal/automation: strip-ansi.js, keys.js, trigger-engine.js and
 * trigger-presets.js. Watches a terminal's decoded output, matches enabled
 * rules and sends their responses (or only notifies).
 */

export interface Trigger {
  id: string
  name: string
  enabled: boolean
  match: { type: 'text' | 'regex', value: string, caseSensitive: boolean }
  action: { type: 'send' | 'notify', value: string }
  sendEnter: boolean
  mode: 'repeat' | 'once' | 'cooldown'
  cooldownMs: number
}

/* eslint-disable no-control-regex */
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g
const OTHER = /\x1b[@-Z\\-_]/g
// a trailing escape sequence that is not finished yet
const partialEscape = /^\x1b(?:\[[0-?]*[ -/]*|O|[@-Z\\-_]?|][^\x07\x1b]*)$/
/* eslint-enable no-control-regex */
const maxCarry = 1024

export const stripAnsi = (s: string) => s ? s.replace(OSC, '').replace(CSI, '').replace(OTHER, '') : ''

/** \r not followed by \n is a line break too (progress bars) */
export const normalizeCR = (s: string) => s ? s.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : ''

/** Strips escapes from a chunked stream, holding back a sequence split across chunks. */
export function createAnsiDecoder () {
  let carry = ''
  return {
    push (s: string) {
      if (!s) return ''
      const str = carry + s
      carry = ''
      const esc = str.lastIndexOf('\x1b')
      if (esc >= 0) {
        const tail = str.slice(esc)
        if (tail.length <= maxCarry && partialEscape.test(tail)) {
          carry = tail
          return stripAnsi(str.slice(0, esc))
        }
      }
      return stripAnsi(str)
    },
    reset () { carry = '' }
  }
}

/** \n \t \r \\ \xHH and ^X caret notation (^M = \r, ^C = \x03) */
export function expandControlChars (text: string) {
  if (!text) return ''
  let result = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '\\' && i + 1 < text.length) {
      if (next === 'n') result += '\n'
      else if (next === 't') result += '\t'
      else if (next === 'r') result += '\r'
      else if (next === '\\') result += '\\'
      else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 2, i + 4))) {
        result += String.fromCharCode(parseInt(text.slice(i + 2, i + 4), 16))
        i += 2
      } else {
        result += c
        continue
      }
      i++
    } else if (c === '^' && i + 1 < text.length && /[@A-Z[\\\]^_]/.test(next)) {
      result += String.fromCharCode(next.charCodeAt(0) - 64)
      i++
    } else {
      result += c
    }
  }
  return result
}

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function normalizeTrigger (t: Partial<Trigger> = {}): Trigger {
  return {
    id: t.id || '',
    name: t.name || '',
    enabled: t.enabled !== false,
    match: {
      type: t.match?.type === 'regex' ? 'regex' : 'text',
      value: t.match?.value || '',
      caseSensitive: !!t.match?.caseSensitive
    },
    action: { type: t.action?.type === 'notify' ? 'notify' : 'send', value: t.action?.value || '' },
    sendEnter: t.sendEnter !== false,
    mode: t.mode && ['repeat', 'once', 'cooldown'].includes(t.mode) ? t.mode : 'cooldown',
    cooldownMs: Number.isFinite(Number(t.cooldownMs)) ? Number(t.cooldownMs) : 500
  }
}

export function validateTriggers (list: unknown): string[] {
  if (!Array.isArray(list)) return ['triggers must be an array']
  const errors: string[] = []
  list.forEach((t, i) => {
    if (!t || typeof t !== 'object') {
      errors.push(`#${i}: must be an object`)
      return
    }
    const name = t.name || 'unnamed'
    if (!t.match?.value) errors.push(`#${i} (${name}): match.value required`)
    else if (t.match.type === 'regex') {
      try {
        RegExp(t.match.value)
      } catch (e) {
        errors.push(`#${i} (${name}): invalid regex: ${(e as Error).message}`)
      }
    }
    if (t.mode && !['repeat', 'once', 'cooldown'].includes(t.mode)) errors.push(`#${i} (${name}): bad mode ${t.mode}`)
  })
  return errors
}

function buildRegExp (rule: Trigger) {
  const { type, value, caseSensitive } = rule.match
  if (!value) return null
  try {
    return new RegExp(type === 'regex' ? value : escapeRegExp(value), caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

const signature = (r: Trigger) => JSON.stringify([r.enabled, r.match, r.action, r.sendEnter, r.mode, r.cooldownMs])

interface RuleState { signature: string, re: RegExp | null, startAt: number, seenEnd: number, consumedEnd: number, lastFire: number, firedOnce: boolean }

export interface Fire { rule: Trigger, matched: string, kind: 'send' | 'notify' }

/**
 * Positions are absolute in the stream, so a match already seen (or used up
 * by an earlier fire) is never fired again while the retained window slides.
 */
export class TriggerEngine {
  send: (payload: string) => void
  onFire?: (f: Fire) => void
  now: () => number
  maxBuffer = 65536
  decoder = createAnsiDecoder()
  buf = ''
  base = 0
  rules: Trigger[] = []
  state = new Map<string, RuleState>()

  constructor (send: (payload: string) => void, onFire?: (f: Fire) => void, now = Date.now) {
    this.send = send
    this.onFire = onFire
    this.now = now
  }

  /** a rule whose settings didn't change keeps its state; a new or edited one only sees new output */
  setTriggers (rules: Trigger[]) {
    const end = this.base + this.buf.length
    const next = new Map<string, RuleState>()
    rules.forEach((rule, i) => {
      const key = rule.id || `#${i}`
      const sig = signature(rule)
      const prev = this.state.get(key)
      next.set(key, prev?.signature === sig
        ? prev
        : { signature: sig, re: buildRegExp(rule), startAt: end, seenEnd: end, consumedEnd: end, lastFire: 0, firedOnce: false })
    })
    this.rules = rules
    this.state = next
  }

  push (raw: string) {
    const str = normalizeCR(this.decoder.push(raw))
    if (!str) return
    this.buf += str
    if (this.buf.length > this.maxBuffer) {
      const over = this.buf.length - this.maxBuffer
      this.buf = this.buf.slice(over)
      this.base += over
    }
    this.scan()
  }

  scan () {
    const now = this.now()
    const end = this.base + this.buf.length
    this.rules.forEach((rule, i) => {
      const s = this.state.get(rule.id || `#${i}`)
      if (!s || rule.enabled === false) return
      const re = s.re
      if ((rule.mode === 'once' && s.firedOnce) || !re) {
        s.seenEnd = end
        return
      }
      const prevEnd = s.seenEnd
      // a literal only needs enough overlap to bridge the latest chunk;
      // a regex can be any width, so it rescans the window
      re.lastIndex = rule.match.type === 'regex' ? 0 : Math.max(0, prevEnd - this.base - (rule.match.value.length - 1))
      let m
      while ((m = re.exec(this.buf)) !== null) {
        const start = this.base + m.index
        const stop = start + m[0].length
        if (stop > prevEnd && start >= s.startAt && start >= s.consumedEnd) {
          // used up even when the cooldown suppresses the action
          s.consumedEnd = Math.max(s.consumedEnd, stop)
          if (rule.mode !== 'cooldown' || now - s.lastFire >= rule.cooldownMs) {
            this.fire(rule, m[0], s, now)
            if (rule.mode === 'once') break
          }
        }
        if (!m[0].length) re.lastIndex++
        if (re.lastIndex > this.buf.length) break
      }
      s.seenEnd = end
    })
  }

  fire (rule: Trigger, matched: string, s: RuleState, now: number) {
    s.lastFire = now
    if (rule.mode === 'once') s.firedOnce = true
    if (rule.action.type === 'send') {
      const text = expandControlChars(rule.action.value)
      this.send(rule.sendEnter && !/[\r\n]$/.test(text) ? text + '\r' : text)
    }
    this.onFire?.({ rule, matched, kind: rule.action.type })
  }
}

export const triggerActionTypes = [
  { value: 'send', label: 'Send text' },
  { value: 'notify', label: 'Notify only' }
]
export const triggerMatchTypes = [
  { value: 'text', label: 'Text' },
  { value: 'regex', label: 'RegExp' }
]
export const triggerModes = [
  { value: 'cooldown', label: 'Every new match + cooldown' },
  { value: 'repeat', label: 'Every new match' },
  { value: 'once', label: 'Once per session' }
]

type Preset = Omit<Trigger, 'id' | 'enabled'>
const preset = (name: string, type: 'text' | 'regex', value: string, action: 'send' | 'notify', send: string, sendEnter: boolean, mode: Trigger['mode'], cooldownMs: number): Preset =>
  ({ name, match: { type, value, caseSensitive: false }, action: { type: action, value: send }, sendEnter, mode, cooldownMs })

export const triggerPresets: Preset[] = [
  preset('Cisco pager: --More--', 'text', '--More--', 'send', ' ', false, 'cooldown', 500),
  preset('Pager: Press any key to continue', 'regex', 'press any key|press .* to continue|按任意键', 'send', ' ', false, 'cooldown', 800),
  preset('Confirm: Are you sure? [y/n]', 'regex', 'are you sure.*\\[y/n\\]|confirm.*\\(y/n\\)', 'send', 'y', true, 'cooldown', 1000),
  preset('Overwrite confirm: Overwrite? (y/n)', 'regex', 'overwrite.*\\(y/n\\)|是否覆盖', 'send', 'y', true, 'cooldown', 1000),
  preset('sudo password prompt → notify', 'regex', '\\[sudo\\]\\s*password', 'notify', '', false, 'cooldown', 5000),
  preset('SSH new host key → accept once', 'regex', 'are you sure you want to continue connecting', 'send', 'yes', true, 'once', 0),
  preset('Telnet login: auto username', 'regex', 'login[: ]*$|username[: ]*$', 'send', '', true, 'cooldown', 2000),
  preset('Connection closed → notify', 'regex', 'connection (closed|reset|refused)|lost connection', 'notify', '', false, 'cooldown', 5000)
]

export const fromPreset = (p: Preset, id: string): Trigger => normalizeTrigger({ ...structuredClone(p), id, enabled: true })
export const emptyTrigger = (id: string): Trigger => normalizeTrigger({ id })

export function matchSummary (t: Trigger) {
  const v = t.match.value
  return `[${t.match.type === 'regex' ? 're' : 'text'}] ${v.length > 42 ? v.slice(0, 42) + '…' : v}`
}

export function actionSummary (t: Trigger) {
  if (t.action.type === 'notify') return 'notify'
  const v = t.action.value
  return `send ${v.length > 24 ? v.slice(0, 24) + '…' : JSON.stringify(v)}${t.sendEnter === false ? '' : ' +⏎'}`
}
