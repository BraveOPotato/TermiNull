/**
 * Keyword highlighting of terminal output (electerm highlight-addon.js):
 * plain text between escape sequences gets each regex match wrapped in an
 * ANSI colour; of overlapping matches the earliest (then shortest) wins.
 */
import type { Keyword } from '../../common/keyword-presets'

const colors: Record<string, string> = {
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m',
  magenta: '\x1b[35m', cyan: '\x1b[36m', white: '\x1b[37m'
}
export const keywordColors = Object.keys(colors)

/** lines longer than this stay plain; writes larger than the chunk limit skip highlighting */
const maxLine = 4096
const maxChunk = 256 * 1024
// eslint-disable-next-line no-control-regex
const ansi = /(\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[\??[0-9;]*[A-Za-z])/g

export interface Pattern { regex: RegExp, color: string }

export function compileKeywords (keywords: Keyword[] = []): Pattern[] {
  const out: Pattern[] = []
  for (const k of keywords) {
    if (!k?.keyword) continue
    try {
      out.push({ regex: new RegExp(k.keyword, 'gi'), color: colors[k.color] || colors.red })
    } catch {}
  }
  return out
}

export function validPattern (s: string) {
  try {
    RegExp(s || '', 'gi')
    return true
  } catch {
    return false
  }
}

function plain (text: string, patterns: Pattern[]) {
  const found: { start: number, end: number, color: string }[] = []
  for (const { regex, color } of patterns) {
    regex.lastIndex = 0
    let m
    while ((m = regex.exec(text)) !== null) {
      if (!m[0].length) {
        regex.lastIndex++
        continue
      }
      found.push({ start: m.index, end: m.index + m[0].length, color })
    }
  }
  if (!found.length) return text
  found.sort((a, b) => a.start - b.start || a.end - b.end)
  let out = ''
  let pos = 0
  for (const m of found) {
    if (m.start < pos) continue
    out += text.slice(pos, m.start) + m.color + text.slice(m.start, m.end) + '\x1b[0m'
    pos = m.end
  }
  return out + text.slice(pos)
}

function line (text: string, patterns: Pattern[]) {
  let out = ''
  let last = 0
  ansi.lastIndex = 0
  let m
  while ((m = ansi.exec(text)) !== null) {
    out += plain(text.slice(last, m.index), patterns) + m[0]
    last = ansi.lastIndex
  }
  return out + plain(text.slice(last), patterns)
}

export function highlight (text: string, patterns: Pattern[]) {
  // DCS (sixel, zmodem-ish payloads) must pass through untouched
  if (!patterns.length || text.length > maxChunk || text.includes('\x1bP')) return text
  if (text.length <= maxLine) return line(text, patterns)
  return text.split('\n').map(l => l.length > maxLine ? l : line(l, patterns)).join('\n')
}
