/**
 * Quick command automation, ported from electerm's terminal/automation
 * (key-sequences, step-runner, output-watch, record-steps, ask-group) and
 * common/quick-command-steps.js. Pure logic: the store binds it to terminals.
 */
// .ts so node can run the self-check (automation.test.ts) directly
import { createAnsiDecoder, normalizeCR } from './triggers.ts'

// ---------- key sequences ----------

const esc = '\x1b'
const plainKeys: Record<string, string> = {
  enter: '\r', tab: '\t', esc, escape: esc, space: ' ', backspace: '\x7f',
  delete: esc + '[3~', insert: esc + '[2~', pageup: esc + '[5~', pagedown: esc + '[6~',
  f1: esc + 'OP', f2: esc + 'OQ', f3: esc + 'OR', f4: esc + 'OS',
  f5: esc + '[15~', f6: esc + '[17~', f7: esc + '[18~', f8: esc + '[19~',
  f9: esc + '[20~', f10: esc + '[21~', f11: esc + '[23~', f12: esc + '[24~'
}
/** CSI x normally, SS3 x in application cursor mode */
const cursorKeys: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' }

export const keyNames = [
  'Enter', 'Tab', 'Esc', 'Space', 'Backspace', 'Delete', 'Insert',
  'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'
]
export const keyOptions = [...keyNames, ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(c => 'Ctrl+' + c)]

/** bytes for "Enter", "F5", "Ctrl+C"…, '' when unknown (case-insensitive) */
export function keySequence (name: string, { applicationCursor = false } = {}) {
  if (!name) return ''
  const key = String(name).trim().toLowerCase().replace(/\s+/g, '')
  if (Object.hasOwn(plainKeys, key)) return plainKeys[key]
  if (Object.hasOwn(cursorKeys, key)) return esc + (applicationCursor ? 'O' : '[') + cursorKeys[key]
  const ctrl = /^ctrl\+(.)$/.exec(key)
  const c = ctrl?.[1].toUpperCase()
  return c && /[@A-Z[\\\]^_]/.test(c) ? String.fromCharCode(c.charCodeAt(0) - 64) : ''
}

// ---------- saved quick command -> steps ----------

export interface SavedStep {
  id?: string
  type?: 'command' | 'key' | 'wait' | 'prompt'
  name?: string
  command?: string
  key?: string
  text?: string
  enter?: boolean
  hidden?: boolean
  repeat?: number
  /** wait steps: seconds, 0 = no limit */
  timeout?: number | string | null
  delay?: number | string | null
}

export type Step =
  | { type: 'text', value: string, enter: boolean, delay: number }
  | { type: 'key', value: string, repeat?: number, delay: number }
  | { type: 'wait', value: string, timeout: number, delay: number }
  | { type: 'prompt', value: string, hidden: boolean, enter: boolean, delay: number }

export const maxStepNameLength = 100
export const defaultStepDelay = 100
export const defaultWaitTimeout = 10

const blank = (v: unknown) => v === undefined || v === null || v === '' || !Number.isFinite(Number(v))
export const waitTimeoutMs = (s: SavedStep) => blank(s.timeout) ? defaultWaitTimeout * 1000 : Math.max(0, Math.round(Number(s.timeout) * 1000))
export const stepDelay = (s: SavedStep) => blank(s.delay) ? defaultStepDelay : Math.max(0, Math.floor(Number(s.delay)))
/** steps saved before `enter` existed follow the quick command's old inputOnly */
export const stepSendsEnter = (s: SavedStep, qm: { inputOnly?: boolean } = {}) => typeof s.enter === 'boolean' ? s.enter : !qm.inputOnly

export function quickCommandSteps (qm: { commands?: SavedStep[], command?: string, inputOnly?: boolean } | undefined, isWin = false): Step[] {
  if (!qm) return []
  const list = qm.commands?.length ? qm.commands : (qm.command ? [{ command: qm.command }] : [])
  return list.filter(Boolean).map((s): Step => {
    if (s.type === 'key') return { type: 'key', value: s.key || '', repeat: s.repeat, delay: stepDelay(s) }
    if (s.type === 'wait') return { type: 'wait', value: s.text || '', timeout: waitTimeoutMs(s), delay: stepDelay(s) }
    if (s.type === 'prompt') return { type: 'prompt', value: s.text || '', hidden: s.hidden !== false, enter: s.enter !== false, delay: stepDelay(s) }
    const command = s.command || ''
    return { type: 'text', value: isWin ? command.replace(/\n/g, '\n\r') : command, enter: stepSendsEnter(s, qm), delay: stepDelay(s) }
  })
}

// ---------- step runner ----------

export interface Watch { found: Promise<void>, cancel: () => void }
export interface Ask { answer: Promise<string | null>, cancel: () => void }
export interface RunResult { status: 'done' | 'stopped' | 'closed' | 'timeout' | 'cancelled' | 'error', index: number, error?: unknown }

const toCount = (n: unknown, fallback: number) => {
  const v = Math.floor(Number(n))
  return Number.isFinite(v) && v > 0 ? v : fallback
}

/**
 * Runs steps against one terminal. A wait step ends the run with 'timeout'
 * when its text doesn't show up in time; a cancelled prompt ends it with
 * 'cancelled'. The run starts on a microtask, so stop() right away sends nothing.
 */
export function runSteps (steps: Step[], o: {
  send: (s: string) => void
  isAlive?: () => boolean
  resolveText?: (s: string) => string | Promise<string>
  getKeyOptions?: () => { applicationCursor?: boolean }
  watchText?: (s: string) => Watch
  askInput?: (step: Step, index: number) => Ask
  onStep?: (index: number, step: Step) => void
}) {
  const { send, isAlive = () => true, resolveText = (s: string) => s, getKeyOptions = () => ({}), watchText, askInput, onStep } = o
  let stopped = false
  let wake: (() => void) | null = null

  const sleep = (ms: number) => new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); wake = null; resolve() }
    const timer = setTimeout(done, ms)
    wake = done
  })

  /** a pending wait or question ends on stop, on timeout, or when the tab closes */
  function pending<T> (start: () => { result: Promise<T>, cancel: () => void }, fallback: T, timeout = 0) {
    return new Promise<T>(resolve => {
      const p = start()
      let finished = false
      const timer = timeout ? setTimeout(() => done(fallback), timeout) : 0
      const alive = setInterval(() => { if (!isAlive()) done(fallback) }, 1000)
      function done (v: T) {
        if (finished) return
        finished = true
        clearTimeout(timer)
        clearInterval(alive)
        p.cancel()
        wake = null
        resolve(v)
      }
      p.result.then(done)
      wake = () => done(fallback)
    })
  }

  function sendText (text: string, enter: boolean) {
    if (enter) return send(text + '\r')
    // a clipboard template can bring in a line break even for a one-line step
    const lineBreak = text.search(/[\r\n]/)
    if (lineBreak !== -1) {
      if (/[^\r\n]/.test(text.slice(lineBreak))) throw new Error('Quick command steps with Enter disabled require a single line of text')
      text = text.slice(0, lineBreak)
    }
    if (text) send(text)
  }

  async function runStep (step: Step, index: number): Promise<RunResult['status'] | undefined> {
    if (step.type === 'text') {
      const text = await resolveText(step.value || '')
      if (stopped || !isAlive()) return 'stopped'
      sendText(text, step.enter)
    } else if (step.type === 'key') {
      const seq = keySequence(step.value, getKeyOptions())
      if (seq) send(seq.repeat(toCount(step.repeat, 1)))
    } else if (step.type === 'wait' && watchText) {
      if (!step.value) return
      const w = () => { const x = watchText(step.value); return { result: x.found.then(() => true), cancel: x.cancel } }
      if (!await pending(w, false, Math.max(0, Math.floor(step.timeout) || 0))) return 'timeout'
    } else if (step.type === 'prompt' && askInput) {
      const value = await pending(() => { const a = askInput(step, index); return { result: a.answer, cancel: a.cancel } }, null)
      if (value === null || stopped || !isAlive()) return 'cancelled'
      sendText(value, step.enter)
    }
  }

  const stateAt = (index: number): RunResult | null =>
    stopped ? { status: 'stopped', index } : !isAlive() ? { status: 'closed', index } : null

  async function run (): Promise<RunResult> {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      const ms = toCount(step.delay, 0)
      if (ms) await sleep(ms)
      const before = stateAt(i)
      if (before) return before
      onStep?.(i, step)
      try {
        const failed = await runStep(step, i)
        if (failed) return stateAt(i) || { status: failed, index: i }
      } catch (error) {
        return { status: 'error', index: i, error }
      }
    }
    return stateAt(steps.length) || { status: 'done', index: steps.length }
  }

  return {
    stop () {
      stopped = true
      wake?.()
    },
    done: Promise.resolve().then(run)
  }
}

// ---------- output watch (wait steps) ----------

/**
 * Only output after the last mark() counts, and a match uses up the output
 * up to its end. Matching ignores colours and case.
 */
export function createOutputWatch () {
  let buf = ''
  const decoder = createAnsiDecoder()
  const watchers = new Set<{ text: string, resolve: () => void }>()
  function scan () {
    if (!watchers.size) return
    const hay = buf.toLowerCase()
    for (const w of [...watchers]) {
      const at = hay.indexOf(w.text)
      if (at < 0) continue
      watchers.delete(w)
      buf = buf.slice(at + w.text.length)
      w.resolve()
    }
  }
  return {
    push (str: string) {
      if (!str) return
      buf = (buf + normalizeCR(decoder.push(str))).slice(-65536)
      scan()
    },
    mark () {
      buf = ''
      decoder.reset()
    },
    watch (text: string): Watch {
      const t = normalizeCR(String(text || '')).toLowerCase()
      if (!t) return { found: Promise.resolve(), cancel () {} }
      let w!: { text: string, resolve: () => void }
      const found = new Promise<void>(resolve => { w = { text: t, resolve } })
      watchers.add(w)
      scan()
      return { found, cancel: () => { watchers.delete(w) } }
    }
  }
}

// ---------- recorder ----------

const pasteStart = esc + '[200~'
const pasteEnd = esc + '[201~'
const sequenceKeys = new Map<string, string>()
for (const name of keyNames) {
  for (const applicationCursor of [false, true]) {
    const seq = keySequence(name, { applicationCursor })
    if (seq.length > 1 && !sequenceKeys.has(seq)) sequenceKeys.set(seq, name)
  }
}

/** one onData chunk -> text and key tokens; unknown escapes (terminal replies) are dropped */
export function tokenize (chunk: string) {
  const tokens: ({ text: string } | { key: string })[] = []
  const s = String(chunk).split(pasteStart).join('').split(pasteEnd).join('')
  let text = ''
  const pushKey = (key: string) => {
    if (text) tokens.push({ text })
    text = ''
    tokens.push({ key })
  }
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    const code = ch.charCodeAt(0)
    if (ch === esc) {
      let end = -1
      if (s[i + 1] === '[') {
        end = i + 2
        while (end < s.length && !/[@-~]/.test(s[end])) end++
      } else if (s[i + 1] === 'O' && i + 2 < s.length) end = i + 2
      if (end === -1 || end >= s.length) {
        pushKey('Esc') // a lone Esc, or Alt+key
        i++
        continue
      }
      const key = sequenceKeys.get(s.slice(i, end + 1))
      if (key) pushKey(key)
      i = end + 1
      continue
    }
    if (ch === '\r' || ch === '\n') pushKey('Enter')
    else if (ch === '\t') pushKey('Tab')
    else if (ch === '\x7f' || ch === '\b') pushKey('Backspace')
    else if (code < 0x20) pushKey('Ctrl+' + String.fromCharCode(code + 64))
    else text += ch
    i++
  }
  if (text) tokens.push({ text })
  return tokens
}

/** typed input -> steps: Enter ends a command, other keys become (repeated) key steps */
export function createRecorder (makeId: () => string) {
  const steps: SavedStep[] = []
  let buf = ''
  const addCommand = (enter: boolean) => {
    steps.push({ id: makeId(), type: 'command', command: buf, enter, delay: 0 })
    buf = ''
  }
  return {
    push (chunk: string) {
      for (const t of tokenize(chunk)) {
        if ('text' in t) buf += t.text
        else if (t.key === 'Backspace' && buf) buf = Array.from(buf).slice(0, -1).join('')
        else if (t.key === 'Enter' && buf) addCommand(true)
        else {
          if (buf) addCommand(false)
          const last = steps[steps.length - 1]
          if (last?.type === 'key' && last.key === t.key) last.repeat = (last.repeat || 1) + 1
          else steps.push({ id: makeId(), type: 'key', key: t.key, repeat: 1, delay: 0 })
        }
      }
    },
    count: () => steps.length + (buf ? 1 : 0),
    done () {
      if (buf) addCommand(false)
      return steps
    }
  }
}

// ---------- prompt questions across terminals ----------

export interface Dialog { answer: Promise<string | null>, close: () => void }

/**
 * Prompt-step questions for one run in one or more terminals. Shared (the
 * default): one dialog per question, its answer goes to every waiting
 * terminal. Not shared: one dialog per terminal.
 */
export function createAskGroup (open: (o: { step: Step, tabId: string | null, shared: boolean }) => Dialog) {
  let shared = true
  const answers = new Map<number, string>()
  interface Q { step: Step, waiting: Map<string, (v: string | null) => void>, dialogs: Map<string | null, Dialog> }
  const questions = new Map<number, Q>()

  function closeAll (q: Q) {
    for (const d of q.dialogs.values()) d.close()
    q.dialogs.clear()
  }
  function settle (index: number, q: Q, tabIds: string[], value: string | null) {
    for (const tabId of tabIds) {
      const resolve = q.waiting.get(tabId)
      if (!resolve) continue
      q.waiting.delete(tabId)
      resolve(value)
    }
    if (!q.waiting.size) {
      closeAll(q)
      questions.delete(index)
    }
  }
  function openDialog (index: number, q: Q, tabId: string | null) {
    const dialog = open({ step: q.step, tabId, shared: tabId === null })
    q.dialogs.set(tabId, dialog)
    dialog.answer.then(value => {
      if (q.dialogs.get(tabId) !== dialog) return
      q.dialogs.delete(tabId)
      if (tabId !== null) return settle(index, q, [tabId], value)
      if (value !== null) answers.set(index, value)
      settle(index, q, [...q.waiting.keys()], value)
    })
  }
  function show (index: number, q: Q) {
    closeAll(q)
    if (shared) openDialog(index, q, null)
    else for (const tabId of q.waiting.keys()) openDialog(index, q, tabId)
  }

  return {
    setShared (value: boolean) {
      if (shared === value) return
      shared = value
      for (const [index, q] of questions) show(index, q)
    },
    ask (step: Step, index: number, tabId: string): Ask {
      if (shared && answers.has(index)) return { answer: Promise.resolve(answers.get(index)!), cancel () {} }
      let q = questions.get(index)
      if (!q) {
        q = { step, waiting: new Map(), dialogs: new Map() }
        questions.set(index, q)
      }
      const qq = q
      const answer = new Promise<string | null>(resolve => qq.waiting.set(tabId, resolve))
      if (!shared) openDialog(index, qq, tabId)
      else if (!qq.dialogs.has(null)) openDialog(index, qq, null)
      return {
        answer,
        cancel () {
          if (!qq.waiting.has(tabId)) return
          qq.waiting.delete(tabId)
          const own = qq.dialogs.get(tabId)
          if (own) {
            qq.dialogs.delete(tabId)
            own.close()
          }
          if (!qq.waiting.size) {
            closeAll(qq)
            questions.delete(index)
          }
        }
      }
    }
  }
}
