/**
 * Remote monitor data: the commands, their parsers and display helpers
 * (electerm remote-monitor/monitor-model.js). Pure: no transport, no UI.
 * Every command runs on its own ssh exec channel (api.sshExec).
 */

export interface Exec { stdout: string, stderr: string, exitCode: number | null, timedOut: boolean }

/** the items the monitor bar can show, in order */
export const BAR_ITEM_IDS = ['hostname', 'cpu', 'cpuHistory', 'memory', 'upload', 'download', 'uptime', 'users', 'disks'] as const
export type BarItemId = typeof BAR_ITEM_IDS[number]

/** info panel sections a user can pick (config.terminalInfos; `mem` = the memory group) */
export const INFO_PANEL_ITEM_IDS = ['uptime', 'cpu', 'mem', 'activities', 'network', 'disks', 'users'] as const

const NETWORK_COMMAND = [
  '{',
  '[ -d /sys/class/net ] || exit 127;',
  "default_if=$(ip route show default 2>/dev/null | awk 'NR==1 {print $5}');",
  "printf 'default\\t%s\\n' \"$default_if\";",
  'for d in /sys/class/net/*; do',
  '[ -d "$d" ] || continue;',
  'n=${d##*/};',
  '[ "$n" = lo ] && continue;',
  'state=$(cat "$d/operstate" 2>/dev/null || true);',
  "ipv4=$(ip -o -4 addr show dev \"$n\" 2>/dev/null | awk 'NR==1 {print $4}');",
  'rx=$(cat "$d/statistics/rx_bytes" 2>/dev/null || true);',
  'tx=$(cat "$d/statistics/tx_bytes" 2>/dev/null || true);',
  "printf 'iface\\t%s\\tstate=%s\\tipv4=%s\\trx=%s\\ttx=%s\\n' \"$n\" \"$state\" \"$ipv4\" \"$rx\" \"$tx\";",
  'done;',
  '}'
].join(' ')

/** POSIX syntax runs under sh: the exec channel uses the login shell (maybe fish) */
const sh = (cmd: string) => `sh -c '${cmd.replace(/'/g, "'\\''")}'`

export const COMMANDS = {
  sysinfo: ['uname -s -n -r -m', 'grep PRETTY_NAME= /etc/os-release 2>/dev/null || echo'],
  cpu: ["grep '^cpu ' /proc/stat; sleep 0.1; grep '^cpu ' /proc/stat"],
  memory: ['cat /proc/meminfo'],
  network: [sh(NETWORK_COMMAND)],
  uptime: ['cat /proc/uptime'],
  users: ['who'],
  disks: ['df -Pk'],
  activities: ['ps -eo pid=,user=,pcpu=,rss=,args= --sort=-pcpu']
}
export type Group = keyof typeof COMMANDS
export const GROUPS = Object.keys(COMMANDS) as Group[]

/** ms between runs; 0 = once */
export const INTERVALS: Record<Group, number> = {
  sysinfo: 0, cpu: 5000, memory: 5000, network: 5000, uptime: 5000, users: 30000, disks: 10000, activities: 5000
}

/** which group feeds a bar item / panel section */
export const ITEM_GROUP: Record<string, Group> = {
  hostname: 'sysinfo',
  cpu: 'cpu',
  cpuHistory: 'cpu',
  memory: 'memory',
  upload: 'network',
  download: 'network',
  uptime: 'uptime',
  users: 'users',
  disks: 'disks',
  swap: 'memory',
  network: 'network',
  activities: 'activities'
}

const ok = (r?: Exec) => !!r && !r.timedOut && (r.exitCode === null || r.exitCode === 0)
const num = (v: string | undefined) => {
  if (v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const counter = (v: string | undefined) => {
  const n = num(v)
  return n !== null && n >= 0 && Number.isInteger(n) ? n : null
}

/** a command that is missing or not applicable on the remote: stop asking */
export function unsupported (r: Exec) {
  return r.exitCode === 126 || r.exitCode === 127 || /not found|unsupported|no such file/i.test(r.stderr)
}

export function failed (r: Exec) {
  return !ok(r)
}

function cpuLine (line: string) {
  const f = line.trim().split(/\s+/)
  if (f.length < 3 || f[0] !== 'cpu') return null
  const v = f.slice(1, 9).map(counter)
  return v.every(x => x !== null) ? v as number[] : null
}

/** busy % between two /proc/stat samples */
export function parseCpu (r: Exec) {
  if (!ok(r)) return null
  const [a, b] = r.stdout.split(/\r?\n/).filter(l => /^\s*cpu\s/.test(l)).map(cpuLine)
  if (!a || !b || a.length < 4 || a.length !== b.length) return null
  const d = b.map((v, i) => v - a[i])
  if (d.some(x => x < 0)) return null
  const total = d.reduce((s, x) => s + x, 0)
  if (total <= 0) return null
  const idle = (d[3] || 0) + (d[4] || 0)
  return Math.max(0, Math.min(100, Math.max(0, total - idle) * 100 / total))
}

const UNITS: Record<string, number> = { b: 1, kb: 1024, kib: 1024, mb: 1024 ** 2, mib: 1024 ** 2, gb: 1024 ** 3, gib: 1024 ** 3 }

export interface Memory {
  totalBytes: number, availableBytes: number, usedBytes: number, freeBytes: number | null,
  swapTotalBytes: number | null, swapUsedBytes: number | null, percent: number
}

export function parseMemory (r: Exec): Memory | null {
  if (!ok(r)) return null
  const v: Record<string, number> = {}
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = line.match(/^([^:]+):\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)?\s*$/)
    const mult = m && (m[3] ? UNITS[m[3].toLowerCase()] : 1)
    if (m && mult) v[m[1]] = Number(m[2]) * mult
  }
  const total = v.MemTotal
  if (!total) return null
  const avail = v.MemAvailable ?? v.MemFree
  if (avail === undefined) return null
  const availableBytes = Math.max(0, Math.min(total, avail))
  const swapTotal = v.SwapTotal ?? null
  const swapUsed = swapTotal === null || v.SwapFree === undefined ? null : Math.max(0, swapTotal - Math.min(swapTotal, v.SwapFree))
  return {
    totalBytes: total,
    availableBytes,
    usedBytes: total - availableBytes,
    freeBytes: v.MemFree ?? null,
    swapTotalBytes: swapTotal,
    swapUsedBytes: swapUsed,
    percent: (total - availableBytes) * 100 / total
  }
}

export function parseUptime (r: Exec, now: number) {
  if (!ok(r)) return null
  const s = num(r.stdout.trim().match(/^([0-9]+(?:\.[0-9]+)?)/)?.[1])
  return s === null ? null : { seconds: s, bootTime: now - s * 1000 }
}

export interface SysInfo { os: string, sysname: string, hostname: string, kernel: string, arch: string, shell?: string, shellVersion?: string }

export function parseSysInfo (uname: Exec, pretty?: Exec): SysInfo | null {
  if (!ok(uname)) return null
  const f = uname.stdout.trim().split(/\s+/)
  if (f.length < 4) return null
  const [sysname, hostname, kernel, arch] = f
  let os = pretty?.stdout.match(/(?:^|\n)PRETTY_NAME=([^\r\n]*)/)?.[1].trim() || sysname
  if (os.startsWith('"') && os.endsWith('"')) os = os.slice(1, -1)
  if (sysname === 'Darwin' && os === sysname) os = 'macOS'
  return { os, sysname, hostname, kernel, arch }
}

export interface Iface {
  name: string, ipv4: string | null, state: string | null, rxBytes: number | null, txBytes: number | null,
  rxRate?: number | null, txRate?: number | null
}
export interface Network { defaultInterface: string | null, interfaces: Iface[], sampleTimestamp?: number }

export function parseNetwork (r: Exec): Network | null {
  if (!ok(r)) return null
  let defaultInterface: string | null = null
  const interfaces: Iface[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/)
    if (f[0] === 'default') {
      defaultInterface = f[1] || null
      continue
    }
    if (f[0] !== 'iface' || f.length < 2 || interfaces.some(i => i.name === f[1])) continue
    const attr = (k: string) => f.slice(2).find(x => x.startsWith(k + '='))?.slice(k.length + 1) || undefined
    interfaces.push({
      name: f[1],
      ipv4: attr('ipv4')?.split('/')[0] || null,
      state: attr('state') || null,
      rxBytes: counter(attr('rx')),
      txBytes: counter(attr('tx'))
    })
  }
  return interfaces.length || defaultInterface ? { defaultInterface, interfaces } : null
}

/** the default route's interface, else the best looking one */
export function primaryInterface (n: Network | null | undefined) {
  if (!n) return null
  const preferred = n.interfaces.find(i => i.name === n.defaultInterface)
  if (preferred) return preferred
  const up = (i: Iface) => i.state?.toLowerCase() === 'up' ? 1 : 0
  const complete = (i: Iface) => i.rxBytes !== null && i.txBytes !== null ? 1 : 0
  return [...n.interfaces].sort((a, b) => up(b) - up(a) || complete(b) - complete(a) || a.name.localeCompare(b.name))[0] || null
}

/** bytes/s per interface from two samples; none when the interface or clock jumped */
export function networkRates (prev: Network | null, cur: Network, now: number): Network {
  const out: Network = { ...cur, sampleTimestamp: now, interfaces: cur.interfaces.map(i => ({ ...i, rxRate: null, txRate: null })) }
  if (!prev?.sampleTimestamp || now <= prev.sampleTimestamp) return out
  if (primaryInterface(prev)?.name !== primaryInterface(cur)?.name) return out
  const ms = now - prev.sampleTimestamp
  for (const i of out.interfaces) {
    const o = prev.interfaces.find(x => x.name === i.name)
    if (!o || i.rxBytes === null || i.txBytes === null || o.rxBytes === null || o.txBytes === null) continue
    const rx = i.rxBytes - o.rxBytes
    const tx = i.txBytes - o.txBytes
    if (rx < 0 || tx < 0) continue // counter reset
    i.rxRate = rx * 1000 / ms
    i.txRate = tx * 1000 / ms
  }
  return out
}

export interface Session { user: string, terminal: string | null, loginTime: string | null, source: string | null }

export function parseUsers (r: Exec) {
  if (!ok(r)) return null
  const sessions: Session[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    const t = line.trim()
    if (t.split(/\s+/).length < 2) continue
    const src = t.match(/\(([^)]*)\)\s*$/)
    const parts = (src ? t.slice(0, src.index).trim() : t).split(/\s+/)
    sessions.push({ user: parts[0], terminal: parts[1] || null, loginTime: parts.slice(2).join(' ') || null, source: src ? src[1] : null })
  }
  return { users: [...new Set(sessions.map(s => s.user))], sessions }
}

export interface Disk { filesystem: string, totalBytes: number, usedBytes: number, availableBytes: number, percent: number, mount: string }

const PSEUDO_FS = new Set([
  'autofs', 'bpf', 'efivarfs', 'none', 'cgroup', 'cgroup2', 'configfs', 'debugfs', 'devpts', 'devtmpfs', 'fusectl', 'hugetlbfs',
  'mqueue', 'nsfs', 'pstore', 'proc', 'ramfs', 'securityfs', 'squashfs', 'sysfs', 'tmpfs'
])

function disk (filesystem: string | null, f: string[]): Disk | null {
  const p = f.findIndex(x => /^\d+%$/.test(x))
  if (p < 3 || p === f.length - 1) return null
  const [blocks, used, avail] = [num(f[p - 3]), num(f[p - 2]), num(f[p - 1])]
  const mount = f.slice(p + 1).join(' ').replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\')
  const fs = filesystem || f.slice(0, p - 3).join(' ')
  if (blocks === null || used === null || avail === null || !mount || !fs) return null
  return { filesystem: fs, totalBytes: blocks * 1024, usedBytes: used * 1024, availableBytes: avail * 1024, percent: Number(f[p].slice(0, -1)), mount }
}

export function parseDisks (r: Exec) {
  if (!ok(r)) return null
  const disks: Disk[] = []
  let wrapped: string | null = null // `df -P` puts a long device name on its own line
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim() || /^\s*Filesystem\s+/i.test(line)) continue
    const f = line.trim().split(/\s+/)
    const hasPercent = f.some(x => /^\d+%$/.test(x))
    let d: Disk | null = null
    if (/^\s/.test(line) && wrapped && hasPercent) {
      d = disk(wrapped, f)
      wrapped = null
    } else if (hasPercent) d = disk(null, f)
    else if (f.length === 1) wrapped = f[0]
    const fs = d?.filesystem.toLowerCase()
    if (d && (fs === 'overlay' ? d.mount === '/' : !PSEUDO_FS.has(fs!))) disks.push(d)
  }
  return disks
}

export interface Activity { pid: number, user: string, cpu: number, memBytes: number, cmd: string }

export function parseActivities (r: Exec) {
  if (!ok(r)) return null
  const list: Activity[] = []
  for (const line of r.stdout.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/)
    if (f.length < 4 || !/^\d+$/.test(f[0])) continue
    const cpu = num(f[2])
    const rss = num(f[3])
    if (cpu === null || rss === null || rss < 0) continue
    list.push({ pid: Number(f[0]), user: f[1], cpu, memBytes: rss * 1024, cmd: f.slice(4).join(' ') })
  }
  return list.sort((a, b) => b.cpu - a.cpu || a.pid - b.pid)
}

/** what groups `ps` rows: the executable name (kernel threads whole) */
export function commandName (cmd: string) {
  const first = cmd.trim().split(/\s+/)[0] || ''
  return first.startsWith('[') ? first : first.split('/').pop()!
}

export type Level = 'unknown' | 'normal' | 'warning' | 'critical'

/** usage % to a level, with hysteresis so it doesn't flicker at the edge */
export function usageLevel (value: number | null | undefined, prev: Level = 'normal'): Level {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return 'unknown'
  if (prev === 'critical') return value >= 85 ? 'critical' : value >= 80 ? 'warning' : 'normal'
  if (prev === 'warning') return value >= 90 ? 'critical' : value >= 75 ? 'warning' : 'normal'
  return value >= 90 ? 'critical' : value >= 80 ? 'warning' : 'normal'
}

export function formatBytes (value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let i = 0
  let v = value
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const decimals = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2
  return `${Number(v.toFixed(decimals))} ${units[i]}`
}

export const formatRate = (v: number | null | undefined) => formatBytes(v) === '—' ? '—' : `${formatBytes(v)}/s`

export function formatDuration (seconds: number, compact = false) {
  let s = Math.max(0, Math.floor(seconds))
  const d = Math.floor(s / 86400)
  s %= 86400
  const h = Math.floor(s / 3600)
  s %= 3600
  const m = Math.floor(s / 60)
  s %= 60
  const p = (n: number) => String(n).padStart(2, '0')
  if (compact) return d ? `${d}d ${p(h)}h` : h ? `${h}h ${p(m)}m` : m ? `${m}m ${p(s)}s` : `${s}s`
  return d ? `${d}d ${p(h)}h ${p(m)}m ${p(s)}s` : h ? `${h}h ${p(m)}m ${p(s)}s` : m ? `${m}m ${p(s)}s` : `${s}s`
}

const DISK_PRIORITY = ['/', '/home', '/var', '/data']

export function sortDisks (disks: Disk[] | null | undefined) {
  const rank = (d: Disk) => {
    const i = DISK_PRIORITY.indexOf(d.mount)
    return i === -1 ? DISK_PRIORITY.length : i
  }
  return [...disks || []].sort((a, b) => rank(a) - rank(b) || a.mount.localeCompare(b.mount))
}

const INFO_PANEL_ORDER = ['hostname', 'uptime', 'cpu', 'memory', 'swap', 'activities', 'network', 'disks', 'users']

/** the info panel's sections for the picked ids, always in display order */
export function infoPanelItems (picked: string[] = []) {
  const s = new Set(['hostname', ...picked.map(id => id === 'mem' ? 'memory' : id)])
  if (s.has('memory')) s.delete('swap')
  return INFO_PANEL_ORDER.filter(id => s.has(id))
}

/** the bar's configured items (stored as the enabled ids), defaulting to all */
export function barItems (stored: string[] | undefined) {
  const known = new Set<string>(BAR_ITEM_IDS)
  const enabled = Array.isArray(stored) ? stored.filter(id => known.has(id)) : [...BAR_ITEM_IDS]
  return BAR_ITEM_IDS.map(id => ({ id, enabled: enabled.includes(id) }))
}
