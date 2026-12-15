/**
 * terminull's command line: `terminull [options] [user@host[:port] | protocol://...]`.
 * Turns argv (without the program name) into a tab to open. Also used for argv a
 * second instance forwards, and for deep links (which arrive as argv).
 */
import type { Tab } from '../types'
import { parseQuickConnect, withoutDangerous } from './quick-connect.ts'

export const HELP = `Usage: terminull [options] sshServer

Connect ssh server from command line examples:
  terminull user@xx.com
  terminull user@xx.com:22
  terminull ssh://user:password@xx.com:22
  terminull --password password --set-env "SECRET=xxx USER=hhhh" user@xx.com:22
  terminull -l user -P 22 -i /path/to/private-key -pw password xx.com -t "XX Server"

Other connection types:
  terminull telnet://192.168.1.1:23
  terminull serial:///dev/ttyUSB0:115200
  terminull -tp telnet -opts '{"host":"192.168.1.1","port":23}'
  terminull -tp serial -opts '{"path":"/dev/ttyUSB0","baudRate":115200}'
  terminull -tp local -opts '{"title":"local terminal"}'

Options:
  -t, --title <name>              title of the new tab
  -l, --user <user>               login name
  -P, --port <port>               ssh port
  -i, --private-key-path <path>   ssh private key path
  -ps, --passphrase <passphrase>  ssh private key passphrase
  -pw, --password <password>      ssh server password
  -se, --set-env <envs>           environment variables, "A=1 B=2"
  -so, --sftp-only                only show the sftp panel
  -d, --init-folder <folder>      initial folder of the terminal
  -tp, --tp <type>                connection type
  -opts, --opts <json>            connection options, json string
  -bo, --batch-op <file>          run a batch operation json file
  -h, --help                      show this help`

const FLAGS: Record<string, string> = {
  '-t': 'title', '--title': 'title',
  '-l': 'user', '--user': 'user',
  '-P': 'port', '--port': 'port',
  '-i': 'privateKeyPath', '--private-key-path': 'privateKeyPath',
  '-ps': 'passphrase', '--passphrase': 'passphrase',
  '-pw': 'password', '--password': 'password',
  '-se': 'setEnv', '--set-env': 'setEnv',
  '-d': 'initFolder', '--init-folder': 'initFolder',
  '-tp': 'tp', '--tp': 'tp',
  '-opts': 'opts', '--opts': 'opts',
  '-bo': 'batchOp', '--batch-op': 'batchOp'
}
const SWITCHES: Record<string, string> = { '-so': 'sftpOnly', '--sftp-only': 'sftpOnly', '-h': 'help', '--help': 'help' }

export function parseArgv (argv: string[]) {
  const options: Record<string, string | true> = {}
  const args: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const eq = a.indexOf('=')
    const [flag, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined]
    if (FLAGS[flag]) {
      const v = inline ?? argv[i + 1]
      if (inline === undefined) i++
      if (v !== undefined) options[FLAGS[flag]] = v
    } else if (SWITCHES[a]) options[SWITCHES[a]] = true
    else if (!a.startsWith('-')) args.push(a)
  }
  return { options, args }
}

export type CliResult = { help: true } | { batchOp: string } | { tab: Partial<Tab> } | null

/** what argv asks for: help, a tab, or nothing */
export function commandLineTab (argv: string[]): CliResult {
  const { options: o, args } = parseArgv(argv)
  if (o.help) return { help: true }
  if (typeof o.batchOp === 'string') return { batchOp: o.batchOp }
  const str = (k: string) => typeof o[k] === 'string' ? o[k] as string : undefined
  let extra: Record<string, unknown> = {}
  try {
    const j = str('opts') && JSON.parse(str('opts')!)
    if (j && typeof j === 'object' && !Array.isArray(j)) extra = j
  } catch {}
  const port = parseInt(str('port') || '', 10)
  const target = [...args].reverse().map(a => parseQuickConnect(a)).find(Boolean) || null
  let tab: Record<string, unknown>
  if (target) {
    tab = { ...target, ...extra }
  } else if (str('tp') || Object.keys(extra).length) {
    tab = { type: str('tp') || 'ssh', ...extra }
  } else return null
  if (str('tp')) tab.type = str('tp')
  if (tab.type === 'ssh') {
    if (str('user')) tab.username = str('user')
    if (port) tab.port = port
    if (str('password')) tab.password = str('password')
    if (str('passphrase')) tab.passphrase = str('passphrase')
    if (str('privateKeyPath')) Object.assign(tab, { privateKeyPath: str('privateKeyPath'), privateKey: '', authType: 'privateKey' })
    if (str('setEnv')) tab.setEnv = str('setEnv')
    if (o.sftpOnly) Object.assign(tab, { enableSsh: false, pane: 'fileManager' })
    if (!tab.host) return null
  }
  if (str('title')) tab.title = str('title')
  if (str('initFolder')) tab.startDirectoryLocal = str('initFolder')
  // ponytail: setEnv from the user's own command line is kept; opts/urls are filtered in parseQuickConnect
  const { setEnv } = tab
  tab = withoutDangerous(tab)
  if (str('setEnv') && tab.type === 'ssh') tab.setEnv = setEnv
  return { tab: tab as Partial<Tab> }
}
