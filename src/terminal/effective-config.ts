/**
 * The settings a tab's terminal actually runs with: the global config, under
 * the tab's own terminal fields, under its per-session overrides. Folder
 * defaults are already in the tab (store/bookmarks.ts resolves them on open).
 *
 * One rule for "unset" everywhere: null, undefined and '' fall through to the
 * layer below; anything else (0 and false included) wins.
 */
import type { Config, Tab } from '../types'

/** tab fields that override the global setting of the same name */
const TAB_KEYS = ['fontSize', 'fontFamily', 'sftpPathFollowSsh'] as const

const isSet = (v: unknown) => v !== undefined && v !== null && v !== ''

export function effectiveConfig (config: Config, tab?: Partial<Tab>): Config {
  if (!tab) return config
  const out: Record<string, unknown> = { ...config }
  for (const k of TAB_KEYS) if (isSet(tab[k])) out[k] = tab[k]
  for (const [k, v] of Object.entries(tab.terminalOverrides || {})) if (isSet(v)) out[k] = v
  return out as Config
}
