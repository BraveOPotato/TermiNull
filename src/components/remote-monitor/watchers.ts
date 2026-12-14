/**
 * Bookmark watchers (electerm common/custom-watcher.js, custom-watcher-pool.js):
 * a command saved on an SSH bookmark, rerun every N seconds while the session
 * is watched, its text shown in the monitor bar and the info panel.
 */
export interface Watcher { id: string, name: string, command: string, interval: number, enabled: boolean }
export interface WatcherState { status: 'loading' | 'ready' | 'stale' | 'error', output: string, error: string | null, updatedAt: number | null }

export const DEFAULT_INTERVAL = 5

/** quote-aware split: `watch -n 1 'nvidia-smi -i 0'` keeps the inner command whole */
function tokenize (s: string) {
  const out: string[] = []
  let cur = ''
  let quote = ''
  let started = false
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = ''
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      started = true
    } else if (/\s/.test(c)) {
      if (started) out.push(cur)
      cur = ''
      started = false
    } else {
      cur += c
      started = true
    }
  }
  if (started) out.push(cur)
  return out
}

const positive = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * What the user typed, as `{ command, interval }`: a `watch [-n N] cmd` or
 * `while true; do cmd; sleep N; done` wrapper is peeled off (an exec channel
 * has no tty for `watch`, and the app keeps the loop).
 */
export function parseCommand (input: string): { command: string, interval: number | null } {
  const raw = input.trim()
  const tokens = tokenize(raw)
  if (tokens[0] === 'watch' || tokens[0]?.endsWith('/watch')) {
    let interval: number | null = null
    let i = 1
    for (; i < tokens.length; i++) {
      const tk = tokens[i]
      const inline = tk.match(/^(?:-n|--interval=)([0-9.]+)$/)
      if (tk === '-n' || tk === '--interval') interval = positive(tokens[++i]) ?? interval
      else if (inline) interval = positive(inline[1]) ?? interval
      else if (!tk.startsWith('-')) break
    }
    const command = tokens.slice(i).join(' ').trim()
    return command ? { command, interval } : { command: raw, interval: null }
  }
  const loop = raw.match(/^while\s+(?:true|:)\s*;\s*do\s+([\s\S]+?)\s*;?\s*sleep\s+([0-9]+(?:\.[0-9]+)?)s?\s*;?\s*done\s*;?$/)
  if (loop && loop[1].trim()) return { command: loop[1].trim().replace(/;$/, '').trim(), interval: positive(loop[2]) }
  return { command: raw, interval: null }
}

export const clampInterval = (v: unknown) => Math.min(3600, Math.max(1, Math.round((positive(v) ?? DEFAULT_INTERVAL) * 10) / 10))

/** the executable name when there is no name */
export function watcherName (name: string | undefined, command: string) {
  const n = (name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  return n || (command.trim().split(/\s+/)[0] || '').split('/').pop()!.slice(0, 40) || 'custom'
}

/** the bookmark's watchers, cleaned (they may come from hand-edited config) */
export function normalizeWatchers (value: unknown): Watcher[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.flatMap(w => {
    if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !w.id || seen.has(w.id)) return []
    const parsed = parseCommand(String(w.command || ''))
    if (!parsed.command) return []
    seen.add(w.id)
    return [{
      id: w.id,
      name: watcherName(w.name, parsed.command),
      command: parsed.command.slice(0, 2000),
      interval: clampInterval(w.interval ?? parsed.interval),
      enabled: w.enabled !== false
    }]
  })
}

/** bar text: name and the first line of the output */
export function barSummary (w: Watcher, s?: WatcherState) {
  const line = s?.status === 'ready' ? s.output.split(/\r?\n/).map(x => x.trim()).find(Boolean) || '' : ''
  return `${w.name}: ${line ? (line.length > 60 ? line.slice(0, 59) + '…' : line) : '—'}`
}

/** flip one watcher on or off */
export const toggleWatcher = (list: Watcher[], id: string) => list.map(w => w.id === id ? { ...w, enabled: !w.enabled } : w)
