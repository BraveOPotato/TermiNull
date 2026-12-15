/**
 * Shell integration (electerm shell.js + command-tracker-addon.js): a small
 * script typed into bash / zsh / fish / sh makes the shell report its prompt,
 * commands and cwd as OSC 633 sequences, which `CommandTracker` reads. The
 * typed line and its echo are hidden by `Injector` until the first report.
 *
 * ponytail: no PowerShell script yet; add getPowerShellIntegrationScript when Windows local shells need it.
 */
/* eslint-disable no-template-curly-in-string */
import type { IDisposable, Terminal } from '@xterm/xterm'

export type ShellType = 'bash' | 'zsh' | 'fish' | 'sh' | 'powershell' | 'cmd'

/**
 * Differs from electerm in one way: `__e_pc` is raised by `__e_cmd` (first in
 * PROMPT_COMMAND) and dropped by `__e_prompt_end` (last), so the DEBUG trap
 * ignores every prompt command. electerm compares against PROMPT_COMMAND
 * split on `;`, which misses entries with a quoted `;` (Arch / Fedora's
 * `printf "\033]0;..."` title) and then records that instead of the user's
 * command. `__e_prompt_end` is installed even with a readonly PS1 (its
 * `printf -v` just fails there).
 */
function bash () {
  return [
    'if [[ $- == *i* ]]',
    'then __e_has_hook() { local IFS=";" sep=$\'[;\\n]\'; local re="(^|$sep)[[:blank:]]*$1[[:blank:]]*($sep|$)"; [[ "${PROMPT_COMMAND[*]}" =~ $re ]]; }',
    'if ! declare -F __e_cmd >/dev/null || ! __e_has_hook __e_cmd',
    'then __e_esc() { local v="$1"; v="${v//\\\\/\\\\\\\\}"; v="${v//;/\\\\x3b}"; printf \'%s\' "$v"; }',
    '__e_pre() { local p; [[ "${__e_pc:-0}" == 1 || "$BASH_COMMAND" == __e_* || "$BASH_COMMAND" == PROMPT_COMMAND=* ]] && return; [[ "$BASH_COMMAND" == "$PROMPT_COMMAND" ]] && return; if [[ -n "${PROMPT_COMMAND:-}" ]]; then local IFS=$\';\\n\'; for p in ${PROMPT_COMMAND[@]}; do p="${p#"${p%%[! ]*}"}"; [[ "$BASH_COMMAND" == "$p" ]] && return; done; fi; [[ "${__e_in:-0}" == "0" ]] && { __e_in=1; printf \'\\e]633;E;%s\\a\\e]633;C\\a\' "$(__e_esc "$BASH_COMMAND")"; }; }',
    '__e_cmd() { local c="$?"; __e_pc=1; [[ "${__e_in:-0}" == "1" ]] && { printf \'\\e]633;D;%s\\a\' "$c"; __e_in=0; }; printf \'\\e]633;P;Cwd=%s\\a\\e]633;A\\a\' "$(__e_esc "$PWD")"; return "$c"; }',
    String.raw`__e_prompt_end() { local c=$? end='\[\e]633;B\a\]'; __e_pc=0; if [[ $PS1 != *"$end" ]]; then printf -v PS1 '%s%s' "$PS1" "$end" 2>/dev/null; fi; return "$c"; }`,
    'if ! __e_has_hook __e_cmd; then PROMPT_COMMAND="__e_cmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"; fi',
    'if ! __e_has_hook __e_prompt_end',
    'then if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) ))',
    'then PROMPT_COMMAND+=(__e_prompt_end)',
    String.raw`else PROMPT_COMMAND+=$'\n__e_prompt_end'`,
    'fi',
    'fi',
    'export TERMINULL_SHELL_INTEGRATION=1',
    'trap \'__e_pre\' DEBUG',
    'fi',
    'fi'
  ].join('; ')
}

function zsh () {
  return [
    'if [[ -o interactive ]] && [[ "${precmd_functions[*]}" != *__e_precmd* ]]',
    'then __e_esc() { local v="$1"; v="${v//\\\\/\\\\\\\\}"; v="${v//;/\\\\x3b}"; builtin printf \'%s\' "$v"; }',
    '__e_preexec() { __e_cmd="$1"; builtin printf \'\\e]633;E;%s\\a\\e]633;C\\a\' "$(__e_esc "$1")"; }',
    '__e_precmd() { local c="$?"; [[ -n "$__e_cmd" ]] && builtin printf \'\\e]633;D;%s\\a\' "$c"; __e_cmd=""; builtin printf \'\\e]633;P;Cwd=%s\\a\\e]633;A\\a\' "$(__e_esc "$PWD")"; }',
    'precmd_functions+=(__e_precmd)',
    'preexec_functions+=(__e_preexec)',
    'export TERMINULL_SHELL_INTEGRATION=1',
    'fi'
  ].join('; ')
}

function fish () {
  return [
    'if status is-interactive; and not functions -q __e_prompt',
    'function __e_esc; echo $argv | string replace -a \'\\\\\' \'\\\\\\\\\' | string replace -a \';\' \'\\\\x3b\'; end',
    'function __e_prompt --on-event fish_prompt; printf \'\\e]633;A\\a\\e]633;P;Cwd=%s\\a\' (__e_esc "$PWD"); end',
    'function __e_preexec --on-event fish_preexec; printf \'\\e]633;E;%s\\a\\e]633;C\\a\' (__e_esc "$argv"); end',
    'function __e_postexec --on-event fish_postexec; printf \'\\e]633;D;%s\\a\' $status; end',
    'set -g TERMINULL_SHELL_INTEGRATION 1',
    'end'
  ].join('; ')
}

function sh () {
  return [
    'if case "$PS1" in *\'633;P;Cwd=\'*) false;; *) true;; esac',
    'then PS1=\'$(printf "\\033]633;P;Cwd=%s\\a\\033]633;A\\a" "$PWD")\'"${PS1:-# }"',
    'export TERMINULL_SHELL_INTEGRATION=1',
    'fi'
  ].join('; ')
}

export function detectShellType (shellStr: string): ShellType {
  const shell = String(shellStr || '').trim().replace(/^"|"$/g, '')
  if (/(?:^|[/\\])(?:powershell|pwsh)(?:\.exe)?$/i.test(shell)) return 'powershell'
  if (/(?:^|[/\\])cmd(?:\.exe)?$/i.test(shell)) return 'cmd'
  if (shell.includes('bash')) return 'bash'
  if (shell.includes('zsh')) return 'zsh'
  if (shell.includes('fish')) return 'fish'
  return 'sh'
}

/** Output of `printf "%s\n" "$SHELL"`; '' (= don't inject) unless it is an absolute path. */
export function parseRemoteShell (output: string): ShellType | '' {
  const shell = String(output || '').trim().toLowerCase()
  return shell.startsWith('/') ? detectShellType(shell) : ''
}

/** The line to type, or '' for shells we have no script for. */
export function integrationCommand (type: ShellType) {
  // fish is not a Bourne shell: the eval wrapper would be a parse error there
  if (type === 'fish') return ' ' + fish() + '\r'
  if (type === 'powershell' || type === 'cmd') return ''
  const cmd = type === 'bash' ? bash() : type === 'zsh' ? zsh() : sh()
  // leading space keeps it out of history
  return ` eval '${cmd.replace(/'/g, "'\\''")}' 2>/dev/null\r`
}

/** `\\` and `\xHH` escapes of OSC 633 values. */
export function deserializeOscValue (value: string) {
  return value.replace(/\\(\\|x[0-9a-fA-F]{2})/g, (_, c: string) => c === '\\' ? '\\' : String.fromCharCode(parseInt(c.slice(1), 16)))
}

/** Reads OSC 633 reports (prompt / command / exit code / cwd). */
export class CommandTracker {
  cwd = ''
  lastExitCode: number | null = null
  active = false
  private osc: IDisposable
  private on: { cwd?: (cwd: string) => void, command?: (cmd: string) => void, prompt?: () => void }

  constructor (term: Terminal, on: CommandTracker['on']) {
    this.on = on
    this.osc = term.parser.registerOscHandler(633, data => this.handle(data))
  }

  private handle (data: string) {
    const args = data.slice(2)
    switch (data[0]) {
      case 'A':
        this.active = true
        this.on.prompt?.()
        return true
      case 'B': case 'C':
        return true
      case 'D':
        this.lastExitCode = args ? parseInt(args, 10) : null
        return true
      case 'E': {
        const cmd = deserializeOscValue(args)
        if (cmd) this.on.command?.(cmd)
        return true
      }
      case 'P': {
        const i = args.indexOf('=')
        if (i > 0 && args.slice(0, i) === 'Cwd') {
          const cwd = deserializeOscValue(args.slice(i + 1))
          if (cwd !== this.cwd) {
            this.cwd = cwd
            this.on.cwd?.(cwd)
          }
        }
        return true
      }
      default:
        return false
    }
  }

  dispose () { this.osc.dispose() }
}

const marker = '\x1b]633;'

/**
 * Hides the typed integration line and its echo: output is held back until
 * the first OSC 633 report, then shown from that report on (on a new line).
 * Gives up after `timeout`, showing what it held.
 */
export class Injector {
  private held = ''
  private timer = 0
  active = false
  private write: (s: string) => void

  constructor (write: (s: string) => void) { this.write = write }

  start (timeout = 3000) {
    this.active = true
    this.held = ''
    this.timer = window.setTimeout(() => this.stop(true), timeout)
  }

  private stop (flush: boolean) {
    clearTimeout(this.timer)
    this.active = false
    if (flush && this.held) this.write(this.held)
    this.held = ''
  }

  /** false = not holding, write `s` yourself */
  feed (s: string) {
    if (!this.active) return false
    this.held += s
    const i = this.held.indexOf(marker)
    if (i >= 0) {
      const rest = this.held.slice(i)
      this.stop(false)
      this.write('\r\n' + rest)
    }
    return true
  }

  dispose () { clearTimeout(this.timer) }
}
