/**
 * Password prompt detection (electerm attach-addon-custom.js): the last
 * output line looks like a password prompt -> `onDetect`. Typing a key that
 * the server echoes back, or Enter, means it's over -> `onCancel`.
 */
import { stripAnsi } from './triggers.ts'

export const passwordPromptPatterns = [
  /password\s*[:\]>]\s*$/i,
  /\[sudo\]\s*password\s+for\s+\S+\s*:\s*$/i,
  /enter\s+passphrase/i,
  /enter\s+password/i,
  /密码[：:]\s*$/,
  /パスワード[：:]\s*$/,
  /mot de passe\s*[:\]]\s*$/i,
  /passwort[:\]]\s*$/i,
  /contraseña[:\]]\s*$/i
]

const maxLine = 4096

export function createPasswordWatch (onDetect: () => void, onCancel: () => void) {
  let tail = ''
  let detected = false
  let echo = '' // first key typed at the prompt; seeing it come back means echo is on
  const cancel = () => { if (detected) { detected = false; echo = ''; onCancel() } }
  return {
    get detected () { return detected },
    output (text: string) {
      const plain = stripAnsi(text)
      if (echo && plain.includes(echo)) { tail = ''; return cancel() }
      const lines = (tail + plain).split(/\r?\n|\r/)
      tail = lines[lines.length - 1].slice(-maxLine)
      const last = [...lines].reverse().find(l => l.trim())
      if (!detected && last && passwordPromptPatterns.some(p => p.test(last.trim()))) {
        detected = true
        onDetect()
      }
    },
    input (data: string) {
      if (!detected) return
      if (/[\r\n]/.test(data)) { tail = ''; return cancel() }
      if (!echo && data >= ' ') echo = data
    }
  }
}
