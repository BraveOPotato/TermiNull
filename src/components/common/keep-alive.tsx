import { Activity, startTransition, useEffect, useState } from 'react'
import classnames from 'classnames'

/**
 * A region that is cheap to show again. Until first shown it is pre-rendered
 * hidden at idle priority (<Activity>, no effects run); from then on it stays
 * mounted with its effects live and is hidden with CSS (.keep-alive-hidden).
 *
 * How it hides is a measured trade-off (WebKitGTK 2.54, see app.css):
 * `offscreen` moves the region out of view with a transform, so showing or
 * hiding it costs ~2ms, but it still takes part in layout; the default
 * `display: none` costs a layout when shown and nothing while hidden.
 * (content-visibility: hidden was tried: WebKitGTK still lays it out.)
 * So: an offscreen shell, with its inner panes on display: none.
 */
export default function KeepAlive ({ show, warm, offscreen, className, children, ...rest }: {
  show: boolean
  /** mount its effects ahead of time, as a low-priority transition, so even the first show is cheap */
  warm?: boolean
  /** hide with a transform instead of display: none (region must be absolutely positioned) */
  offscreen?: boolean
  className: string
  children: React.ReactNode
} & React.HTMLAttributes<HTMLDivElement>) {
  const [seen, setSeen] = useState(show)
  if (show && !seen) setSeen(true)
  useEffect(() => { if (warm) startTransition(() => setSeen(true)) }, [warm])
  return (
    <Activity mode={seen ? 'visible' : 'hidden'}>
      <div
        className={classnames(className, { 'keep-alive-hidden': !show, 'keep-alive-offscreen': offscreen })}
        aria-hidden={!show || undefined}
        // `inert` would restyle the whole subtree (~100ms); focus that lands in here while
        // hidden (Tab, a stray autofocus during warm-up) goes back where it came from
        onFocusCapture={show ? undefined : e => {
          const back = e.relatedTarget as HTMLElement | null
          if (back) back.focus()
          else (e.target as HTMLElement).blur()
        }}
        {...rest}
      >
        {children}
      </div>
    </Activity>
  )
}
