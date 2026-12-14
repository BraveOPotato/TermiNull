/**
 * One poller per ssh session (electerm remote-monitor/session-monitor.js):
 * views subscribe to the groups they show, each group's commands rerun on
 * their interval while someone looks, with backoff on failure and a stop when
 * the remote lacks the command. Snapshots are immutable, so React can compare.
 */
import { useEffect, useState } from 'react'
import * as api from '../../api'
import {
  COMMANDS, GROUPS, INTERVALS, failed, networkRates, parseActivities, parseCpu, parseDisks, parseMemory, parseNetwork,
  parseSysInfo, parseUptime, parseUsers, unsupported, usageLevel, type Exec, type Group, type Level, type Network
} from './model'
import type { Watcher, WatcherState } from './watchers'

export interface GroupState {
  status: 'idle' | 'loading' | 'ready' | 'stale' | 'error' | 'unsupported'
  data: any // eslint-disable-line @typescript-eslint/no-explicit-any -- per group, see model.ts parsers
  updatedAt: number | null
  error: string | null
}

export interface Snapshot {
  groups: Record<Group, GroupState>
  cpuHistory: { timestamp: number, value: number }[]
  levels: { cpu: Level, memory: Level, disks: Record<string, Level> }
}

const idle = (): GroupState => ({ status: 'idle', data: null, updatedAt: null, error: null })

export const emptySnapshot = (): Snapshot => ({
  groups: Object.fromEntries(GROUPS.map(g => [g, idle()])) as Record<Group, GroupState>,
  cpuHistory: [],
  levels: { cpu: 'unknown', memory: 'unknown', disks: {} }
})

function parse (g: Group, r: Exec[], now: number, prevNet: Network | null) {
  switch (g) {
    case 'sysinfo': return parseSysInfo(r[0], r[1])
    case 'cpu': return parseCpu(r[0])
    case 'memory': return parseMemory(r[0])
    case 'uptime': return parseUptime(r[0], now)
    case 'users': return parseUsers(r[0])
    case 'disks': return parseDisks(r[0])
    case 'activities': return parseActivities(r[0])
    case 'network': {
      const n = parseNetwork(r[0])
      return n && networkRates(prevNet, n, now)
    }
  }
}

type Listener = (s: Snapshot) => void

class SessionMonitor {
  snapshot = emptySnapshot()
  private subs = new Map<number, { groups: Set<Group>, listener: Listener }>()
  private runners = new Map<Group, { timer: number, failures: number }>()
  private net: Network | null = null
  private seq = 0
  constructor (private exec: (cmd: string) => Promise<Exec>) {}

  subscribe (groups: Group[], listener: Listener) {
    const id = ++this.seq
    this.subs.set(id, { groups: new Set(groups), listener })
    listener(this.snapshot)
    this.reconcile()
    return () => {
      this.subs.delete(id)
      this.reconcile()
    }
  }

  get idle () { return !this.subs.size }

  private reconcile () {
    const wanted = new Set([...this.subs.values()].flatMap(s => [...s.groups]))
    for (const g of [...this.runners.keys()]) if (!wanted.has(g)) this.stop(g)
    for (const g of wanted) this.start(g)
  }

  private start (g: Group) {
    const cur = this.snapshot.groups[g]
    if (this.runners.has(g) || cur.status === 'unsupported' || (INTERVALS[g] === 0 && cur.status === 'ready')) return
    const runner = { timer: 0, failures: 0 }
    this.runners.set(g, runner)
    this.run(g, runner)
  }

  private stop (g: Group) {
    clearTimeout(this.runners.get(g)?.timer)
    this.runners.delete(g)
    if (g === 'network') this.net = null
  }

  private set (g: Group, patch: Partial<GroupState>, rest: Partial<Snapshot> = {}) {
    this.snapshot = { ...this.snapshot, ...rest, groups: { ...this.snapshot.groups, [g]: { ...this.snapshot.groups[g], ...patch } } }
    for (const s of this.subs.values()) s.listener(this.snapshot)
  }

  private async run (g: Group, runner: { timer: number, failures: number }) {
    const live = () => this.runners.get(g) === runner
    const prev = this.snapshot.groups[g]
    if (prev.data === null) this.set(g, { status: 'loading', error: null })
    let gone = false
    try {
      const results: Exec[] = []
      for (const cmd of COMMANDS[g]) {
        const r = await this.exec(cmd)
        if (!live()) return
        if (failed(r)) {
          gone = unsupported(r)
          throw new Error(r.timedOut ? 'timed out' : r.stderr.trim() || `exit ${r.exitCode}`)
        }
        results.push(r)
      }
      const now = Date.now()
      const data = parse(g, results, now, this.net)
      if (data === null || data === undefined) throw new Error('unexpected output')
      runner.failures = 0
      const levels = { ...this.snapshot.levels }
      let cpuHistory = this.snapshot.cpuHistory
      if (g === 'network') this.net = data as Network
      if (g === 'cpu') {
        cpuHistory = [...cpuHistory, { timestamp: now, value: data as number }].slice(-60)
        levels.cpu = usageLevel(data as number, levels.cpu)
      }
      if (g === 'memory') levels.memory = usageLevel((data as { percent: number }).percent, levels.memory)
      if (g === 'disks') {
        levels.disks = Object.fromEntries((data as { mount: string, percent: number }[])
          .map(d => [d.mount, usageLevel(d.percent, levels.disks[d.mount])]))
      }
      this.set(g, { status: 'ready', data, updatedAt: now, error: null }, { levels, cpuHistory })
    } catch (e) {
      if (!live()) return
      runner.failures++
      this.set(g, { status: gone ? 'unsupported' : prev.data !== null ? 'stale' : 'error', error: (e as Error).message })
      if (gone) return this.stop(g)
    }
    if (!live()) return
    const every = INTERVALS[g]
    if (every > 0 || runner.failures > 0) {
      runner.timer = window.setTimeout(() => this.run(g, runner), Math.min((every || 5000) * 2 ** runner.failures, 60000))
    } else this.runners.delete(g)
  }
}

const monitors = new Map<string, SessionMonitor>()

/** run a command on the session's own exec channel; a transport error is a failed run */
export const execOn = (id: string, timeoutMs = 5000) => (cmd: string): Promise<Exec> =>
  api.sshExec(id, cmd, timeoutMs).catch(e => ({ stdout: '', stderr: String(e), exitCode: -1, timedOut: false }))

/** The live snapshot for `groups` of session `id` while `enabled`. */
export function useMonitor (id: string, groups: Group[], enabled: boolean) {
  const [snap, setSnap] = useState<Snapshot>(() => monitors.get(id)?.snapshot ?? emptySnapshot())
  const key = [...new Set(groups)].sort().join(',')
  useEffect(() => {
    if (!enabled || !id || !key) return
    let m = monitors.get(id)
    if (!m) monitors.set(id, m = new SessionMonitor(execOn(id)))
    const mon = m
    const off = mon.subscribe(key.split(',') as Group[], setSnap)
    return () => {
      off()
      // a reconnect is a new session id: drop pollers nobody watches
      if (mon.idle) setTimeout(() => { if (mon.idle) monitors.delete(id) }, 5 * 60 * 1000)
    }
  }, [id, key, enabled])
  return snap
}

/** stdout wins (grep exits 1 on no match); stderr only when there is nothing else */
function interpret (r: { stdout: string, stderr: string, exitCode: number | null, timedOut: boolean }) {
  const out = r.stdout.trim()
  if (r.timedOut) return { output: out, error: 'Timed out' }
  if (out) return { output: out, error: null }
  const err = r.stderr.trim().split(/\r?\n/)[0]
  if (err) return { output: '', error: err }
  return { output: '', error: r.exitCode ? `Exit code ${r.exitCode}` : null }
}

const refreshers = new Map<string, () => void>()

/** run a watcher now (the popover's refresh button) */
export const refreshWatcher = (tabId: string, id: string) => refreshers.get(`${tabId}:${id}`)?.()

/**
 * Poll the enabled `watchers` of session `tabId` while `enabled`.
 * ponytail: each view runs its own loop; share one per session if the bar and
 * the panel showing the same watcher at once ever matters.
 */
export function useWatchers (tabId: string, watchers: Watcher[], enabled: boolean) {
  const [states, setStates] = useState<Record<string, WatcherState>>({})
  const key = JSON.stringify(watchers.filter(w => w.enabled))
  useEffect(() => {
    if (!enabled || !tabId) return
    const list: Watcher[] = JSON.parse(key)
    const timers = new Map<string, number>()
    let alive = true
    for (const w of list) {
      let failures = 0
      const run = async () => {
        clearTimeout(timers.get(w.id))
        // a hung command times out, scaled to the interval
        const r = interpret(await execOn(tabId, Math.min(60000, Math.max(5000, w.interval * 1000)))(w.command))
        if (!alive) return
        failures = r.error ? failures + 1 : 0
        setStates(s => {
          const prev = s[w.id]
          const next: WatcherState = r.error
            ? { status: prev?.output ? 'stale' : 'error', output: r.output || prev?.output || '', error: r.error, updatedAt: r.output ? Date.now() : prev?.updatedAt ?? null }
            : { status: 'ready', output: r.output, error: null, updatedAt: Date.now() }
          return { ...s, [w.id]: next }
        })
        timers.set(w.id, window.setTimeout(run, Math.min(w.interval * 1000 * 2 ** failures, 60000)))
      }
      refreshers.set(`${tabId}:${w.id}`, run)
      run()
    }
    return () => {
      alive = false
      for (const t of timers.values()) clearTimeout(t)
      for (const w of list) refreshers.delete(`${tabId}:${w.id}`)
    }
  }, [tabId, key, enabled])
  return states
}
