/**
 * Quick connect strings, same grammar as electerm:
 *   protocol://[user[:pass]@]host[:port][?title=..&opts={json}]
 *   terminull://host?type=telnet         (type defaults to ssh; electerm:// works too)
 *   user@host[:port] | host:port | host  (ssh)
 * Also used for command line arguments and deep links, so `opts` is untrusted:
 * fields that run commands or type into the terminal are dropped.
 */
import type { Bookmark } from '../types'

export const PROTOCOLS = ['ssh', 'telnet', 'vnc', 'rdp', 'spice', 'serial', 'ftp', 'http', 'https', 'terminull', 'electerm']

/** session fields that reach a process spawn, a shell, the env or terminal input */
export const DANGEROUS_SESSION_FIELDS = [
  'proxyCommand', 'runScripts', 'execLinux', 'execMac', 'execWindows',
  'execLinuxArgs', 'execMacArgs', 'execWindowsArgs', 'setEnv', 'interactiveValues', 'triggers'
]
const OPTS_DENY = ['type', 'host', ...DANGEROUS_SESSION_FIELDS]

export function withoutDangerous<T extends object> (o: T, deny = DANGEROUS_SESSION_FIELDS): T {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !deny.includes(k))) as T
}

const DEFAULTS: Record<string, Record<string, unknown>> = {
  ssh: { port: 22, enableSsh: true, enableSftp: true, useSshAgent: true, term: 'xterm-256color', encode: 'utf-8' },
  telnet: { port: 23 },
  vnc: { port: 5900 },
  rdp: { port: 3389 },
  spice: { port: 5900 },
  serial: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, xon: false, xoff: false, xany: false },
  ftp: { port: 21, encode: 'utf-8' }
}

/** length of a raw `{...}` json value: only the outer closing brace ends it */
function rawJsonLength (v: string) {
  const enc = /^\{\s*%/.test(v)
  let depth = 0; let str = false; let esc = false
  for (const m of v.matchAll(enc ? /%([\da-f]{2})|./gi : /./g)) {
    const c = m[1] ? String.fromCharCode(parseInt(m[1], 16)) : m[0]
    if (esc) esc = false
    else if (c === '\\' && str) esc = true
    else if (c === '"') str = !str
    else if (!str && c === '{') depth++
    else if (!str && c === '}' && --depth === 0) return m.index! + m[0].length
  }
  return 0
}

/** split `opts=` (raw or url encoded json, may contain `&`) off a query string */
function splitOpts (query: string): [string, string] {
  const p = /(?:^|&)opts=(["']|%22)?(?:\s|%20|\+)*(?=\{|%7[bB])/.exec(query)
  if (!p) return [query, '']
  const value = query.slice(p.index + p[0].length)
  const quote = p[1] || ''
  const raw = value.startsWith('{') ? rawJsonLength(value) : undefined
  const sep = value.indexOf('&', raw)
  const end = sep < 0 ? value.length : sep
  const field = value.slice(0, end)
  const json = field.slice(0, field.length - quote.length).trimEnd()
  if (!field.endsWith(quote) || (raw !== undefined && raw !== json.length)) return [query, '']
  return [(query.slice(0, p.index) + value.slice(end)).replace(/^&/, ''), json]
}

function parseOpts (s: string): Record<string, unknown> {
  if (/^%7b/i.test(s)) s = new URLSearchParams('opts=' + s).get('opts') || ''
  else if (/^\{\s*%/.test(s)) s = s.replace(/(?:%[\da-f]{2})+/gi, decodeURIComponent)
  try {
    const o = JSON.parse(s)
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {}
    const out = withoutDangerous(o, OPTS_DENY)
    if (Array.isArray(out.connectionHoppings)) {
      out.connectionHoppings = out.connectionHoppings
        .filter((h: unknown) => h && typeof h === 'object' && !Array.isArray(h))
        .map((h: object) => withoutDangerous(h))
    }
    return out
  } catch { return {} }
}

export function parseQuickConnect (input: string): Partial<Bookmark> & Record<string, unknown> | null {
  const s = (input || '').trim().replace(/\/+$/, '')
  if (!s) return null
  const pm = new RegExp(`^(${PROTOCOLS.join('|')})://`, 'i').exec(s)
  let proto = 'ssh'
  let rest = s
  if (pm) {
    proto = pm[1].toLowerCase()
    rest = s.slice(pm[0].length)
  } else if (!/^[\w.-]+(?::[^@]+)?@[\w.-]+/.test(s) && !/^[\w.-]+(?::.*)?:\d+$/.test(s) && !/^[\w.-]+$/.test(s) && !/^(?:[\w.-]+(?::[^@]+)?@)?\[[\da-f:.]+\](?::\d+)?$/i.test(s)) {
    return null
  }
  let query = ''
  let optsStr = ''
  const q = rest.indexOf('?')
  if (q >= 0) {
    [query, optsStr] = splitOpts(rest.slice(q + 1))
    rest = rest.slice(0, q).replace(/\/+$/, '')
  }
  let user = ''
  let pass = ''
  let host = rest
  let port = ''
  const at = rest.indexOf('@')
  if (at >= 0) {
    const auth = rest.slice(0, at)
    const c = auth.indexOf(':')
    user = c < 0 ? auth : auth.slice(0, c)
    pass = c < 0 ? '' : auth.slice(c + 1)
    host = rest.slice(at + 1)
    const hc = host.lastIndexOf(':')
      if (hc > host.lastIndexOf(']')) [host, port] = [host.slice(0, hc), host.slice(hc + 1)]
  } else {
    // ponytail: electerm's spice `password:host:port` form waits for the spice client
    const m = /^(.*):(\d+)$/.exec(rest)
    if (m) [host, port] = [m[1], m[2]]
  }
  if (!host) return null
  const params = new URLSearchParams(query)
  let type = proto
  if (proto === 'terminull' || proto === 'electerm') {
    type = params.get('type') || params.get('tp') || 'ssh'
    if (!PROTOCOLS.includes(type) || type === 'terminull' || type === 'electerm') return null
    params.delete('type'); params.delete('tp')
  }
  const o: Record<string, unknown> = {}
  if (type === 'http' || type === 'https') {
    o.type = 'web'
    const dflt = type === 'https' ? '443' : '80'
    const qs = params.toString()
    o.url = `${type}://${host}${port && port !== dflt ? ':' + port : ''}${qs ? '?' + qs : ''}`
  } else if (type === 'serial') {
    o.type = 'serial'
    o.path = host
    if (port) o.baudRate = parseInt(port, 10)
    if (params.has('baudRate')) o.baudRate = parseInt(params.get('baudRate')!, 10)
  } else {
    o.type = type
    o.host = host.replace(/^\[|\]$/g, '')
    if (port) o.port = parseInt(port, 10)
    if (user) o[type === 'ftp' ? 'user' : 'username'] = decodeURIComponent(user)
    if (pass) o.password = decodeURIComponent(pass)
  }
  if (params.has('title')) o.title = params.get('title')
  if (optsStr) Object.assign(o, parseOpts(optsStr))
  for (const [k, v] of Object.entries(DEFAULTS[o.type as string] || {})) if (o[k] === undefined) o[k] = v
  return o as Partial<Bookmark> & Record<string, unknown>
}
