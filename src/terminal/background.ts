/** Which background a terminal paints: a bookmark's `terminalBackground` over the global settings. */
import type { Config, TermBg } from '../types'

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
