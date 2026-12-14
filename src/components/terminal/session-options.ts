/**
 * Tab (electerm bookmark shape) -> SessionOptions for the Rust backend.
 * Field names already match the Rust structs (camelCase), so the bookmark is
 * passed through as-is and serde picks what each backend needs. Only
 * defaults, profiles and per-platform settings are resolved here.
 */
import type { Config, Hop, SessionOptions, Tab } from '../../types'
import { get } from '../../store'

/** Drop null / undefined at any depth: serde rejects null for plain fields. */
const clean = <T extends object>(o: T): T => JSON.parse(JSON.stringify(o, (_, v) => v === null ? undefined : v))

/** Credentials from the linked profile, when authType is 'profiles'. */
function withProfile<T extends { authType?: string, profile?: string }> (o: T): T {
  if (o.authType !== 'profiles') return o
  const p = get().profiles.find(p => p.id === o.profile)
  return p ? { ...o, ...clean(p), id: undefined } as T : o
}

export function sessionOptions (tab: Tab, config: Config, cols: number, rows: number): SessionOptions {
  const base = { ...clean(tab), cols, rows, term: tab.term || config.terminalType }
  switch (tab.type) {
    case 'ssh': {
      const t = withProfile(base as unknown as Tab)
      return clean({
        ...t,
        type: 'ssh',
        port: tab.port || 22,
        useSshAgent: tab.useSshAgent ?? true,
        keepaliveInterval: tab.keepaliveInterval ?? config.keepaliveInterval,
        readyTimeout: config.sshReadyTimeout,
        keyword2FA: config.keyword2FA,
        proxy: tab.proxy || (config.enableGlobalProxy ? config.proxy : ''),
        connectionHoppings: (tab.connectionHoppings || []).map((h: Hop) => clean(withProfile(h)))
      }) as unknown as SessionOptions
    }
    case 'telnet':
      return clean({
        ...withProfile(base as unknown as Tab),
        type: 'telnet',
        port: tab.port || 23,
        proxy: tab.proxy || (config.enableGlobalProxy ? config.proxy : '')
      }) as unknown as SessionOptions
    case 'serial':
      return { ...base, type: 'serial' } as SessionOptions
    default: {
      const p = get().appInfo.platform
      const [exec, args] = p === 'windows'
        ? [tab.execWindows || config.execWindows, tab.execWindowsArgs || config.execWindowsArgs]
        : p === 'macos'
          ? [tab.execMac || config.execMac, tab.execMacArgs || config.execMacArgs]
          : [tab.execLinux || config.execLinux, tab.execLinuxArgs || config.execLinuxArgs]
      return {
        cols,
        rows,
        term: base.term,
        type: 'local',
        exec: tab.exec || exec || '',
        args: tab.execArgs || args || [],
        cwd: tab.reloadState?.cwd || tab.startDirectoryLocal || config.startDirectoryLocal || ''
      }
    }
  }
}

/** Charset / line-ending options (`CodecOptions` in session/codec.rs). */
export function codecOptions (tab: Tab) {
  return {
    encode: tab.encode || '',
    txLineEnding: tab.txLineEnding || '',
    rxLineEnding: tab.rxLineEnding || ''
  }
}
