/**
 * electerm's mouseEventsRequireAlt (its xterm fork has the option built in):
 * while an app tracks the mouse, plain clicks, drags and wheel stay local
 * (select, scroll) and only Alt-held events reach the app.
 *
 * Stock xterm reports every event once tracking is on, except a mousedown
 * with the "force selection" modifier (Shift; Option on macOS). So in the
 * capture phase a plain mousedown is re-sent with that modifier, plain moves
 * and mouseups go to the document only (where the selection listens, not
 * the reporter), and a plain wheel scrolls the buffer.
 */
import type { Terminal } from '@xterm/xterm'

const relayed = new WeakSet<Event>()
const isMac = navigator.platform.toLowerCase().includes('mac')

function clone (e: MouseEvent, patch: MouseEventInit) {
  const c = new MouseEvent(e.type, {
    bubbles: true, cancelable: true, view: window, detail: e.detail,
    screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    button: e.button, buttons: e.buttons, relatedTarget: e.relatedTarget,
    ...patch
  })
  relayed.add(c)
  return c
}

export function requireAltForMouse (term: Terminal, el: HTMLElement, on: () => boolean) {
  const active = (e: Event) => !relayed.has(e) && on() && term.modes.mouseTrackingMode !== 'none'
  const down = (e: MouseEvent) => {
    if (!active(e)) return
    // macOS forces selection with Option, so a held Option must be taken off to report
    if (isMac) term.options.macOptionClickForcesSelection = true
    if (e.altKey && !isMac) return
    e.stopPropagation()
    e.target?.dispatchEvent(clone(e, e.altKey ? { altKey: false } : isMac ? { altKey: true } : { shiftKey: true }))
  }
  const local = (e: MouseEvent) => {
    if (!active(e) || e.altKey) return
    e.stopPropagation()
    document.dispatchEvent(clone(e, {}))
  }
  const wheel = (e: WheelEvent) => {
    if (!active(e) || e.altKey) return
    e.stopPropagation()
    e.preventDefault()
    term.scrollLines(Math.sign(e.deltaY) * 3)
  }
  el.addEventListener('mousedown', down, true)
  el.addEventListener('mousemove', local, true)
  el.addEventListener('mouseup', local, true)
  el.addEventListener('wheel', wheel, { capture: true, passive: false })
  return () => {
    el.removeEventListener('mousedown', down, true)
    el.removeEventListener('mousemove', local, true)
    el.removeEventListener('mouseup', local, true)
    el.removeEventListener('wheel', wheel, true)
  }
}
