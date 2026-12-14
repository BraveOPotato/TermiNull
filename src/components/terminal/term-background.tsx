/**
 * Terminal background (electerm bg/css-overwrite.jsx): image (url or local
 * path) with css filters, text, tab number or a random shape. A bookmark's
 * `terminalBackground` overrides the global settings key by key.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useStore } from '../../store'
import * as api from '../../api'
import type { Config, Tab, TermBg } from '../../types'

export const noBg = '[🚫]'
export const textBg = '[📝]'

export const bgKeys = [
  'terminalBackgroundImagePath', 'terminalBackgroundCoverMode', 'terminalBackgroundFilterOpacity',
  'terminalBackgroundFilterBlur', 'terminalBackgroundFilterBrightness', 'terminalBackgroundFilterGrayscale',
  'terminalBackgroundFilterContrast', 'terminalBackgroundText', 'terminalBackgroundTextSize',
  'terminalBackgroundTextColor', 'terminalBackgroundTextFontFamily'
] as const

/** Same `tab.x || global.x` fallback as electerm. */
export function resolveBg (config: Config, own?: Partial<TermBg>): TermBg {
  return Object.fromEntries(bgKeys.map(k => [k, own?.[k] || config[k]])) as unknown as TermBg
}

/** True when the terminal must paint a transparent background. */
export const bgActive = (path: string) => !!path && path !== noBg

const isWeb = (p: string) => /^(https?|data|blob):/.test(p)
const special = (p: string) => !p || p === noBg || p === textBg || p === 'index' || p === 'randomShape'

/** Small random mosaic on a transparent canvas, as a data url. */
function randomShape (size = 240): string {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  const hue = Math.random() * 360
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = `hsla(${(hue + Math.random() * 90) % 360}, 70%, 60%, ${0.15 + Math.random() * 0.25})`
    ctx.beginPath()
    const x = Math.random() * size
    const y = Math.random() * size
    const r = 8 + Math.random() * size / 5
    const sides = 3 + Math.floor(Math.random() * 4)
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2
      ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a))
    }
    ctx.fill()
  }
  return c.toDataURL()
}

/** css url for an image path; local files are read through the backend. */
function useImageUrl (path: string): string {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (path === 'randomShape') { setUrl(randomShape()); return }
    if (special(path)) { setUrl(''); return }
    if (isWeb(path)) { setUrl(path); return }
    let blob = ''
    let live = true
    api.fs.readBytes('local', path)
      .then(buf => { blob = URL.createObjectURL(new Blob([buf], { type: /\.svgz?$/i.test(path) ? 'image/svg+xml' : '' })); if (live) setUrl(blob) })
      .catch(() => live && setUrl(''))
    return () => { live = false; if (blob) URL.revokeObjectURL(blob) }
  }, [path])
  return url
}

const textStyle = (size: number | string, color: string, fontFamily: string, opacity: number): CSSProperties => ({
  display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
  whiteSpace: 'pre-wrap', overflowWrap: 'break-word', fontSize: size, color, fontFamily, opacity
})

export default function TermBackground ({ tab }: { tab: Tab }) {
  const config = useStore(s => s.config)
  const bg = useMemo(() => resolveBg(config, tab.terminalBackground), [config, tab.terminalBackground])
  const path = bg.terminalBackgroundImagePath
  const url = useImageUrl(path)

  if (path === 'index') {
    return <div className='term-bg' style={textStyle('40vh', 'var(--text)', 'inherit', 0.1)}>{tab.tabCount}</div>
  }
  if (path === textBg) {
    if (!bg.terminalBackgroundText) return null
    return (
      <div className='term-bg' style={textStyle(bg.terminalBackgroundTextSize, bg.terminalBackgroundTextColor, bg.terminalBackgroundTextFontFamily, 0.3)}>
        {bg.terminalBackgroundText}
      </div>
    )
  }
  if (!url) return null
  return (
    <div
      className='term-bg'
      style={{
        backgroundImage: `url("${url}")`,
        backgroundSize: bg.terminalBackgroundCoverMode ? 'cover' : 'auto',
        filter: `blur(${bg.terminalBackgroundFilterBlur}px) opacity(${bg.terminalBackgroundFilterOpacity}) ` +
          `brightness(${bg.terminalBackgroundFilterBrightness}) contrast(${bg.terminalBackgroundFilterContrast}) ` +
          `grayscale(${bg.terminalBackgroundFilterGrayscale})`
      }}
    />
  )
}
