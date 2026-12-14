/**
 * Bookmark form definitions, one per connection type, as data (electerm's
 * bookmark-form/config/*.js). To add a field: add it here; the renderer
 * (form.tsx) handles every `FieldType`.
 */
import { terminalTypes } from '../../common/constants'
import encodes from '../../common/encodes'
import type { Bookmark, ConnectionType } from '../../types'

export type FieldType =
  | 'input' | 'password' | 'number' | 'textarea' | 'switch' | 'select' | 'autocomplete'
  | 'privateKey' | 'filePath' | 'color' | 'icon' | 'group' | 'profile' | 'serialPath' | 'proxy' | 'algorithms'
  | 'hops' | 'tunnels' | 'scripts' | 'triggers' | 'quickCommands' | 'terminalBackground' | 'watchers'

export interface Field {
  name: string
  type: FieldType
  /** i18n key (or literal text) */
  label: string
  required?: boolean
  options?: (string | number | { label: string, value: string | number })[]
  placeholder?: string
  /** help text under the field */
  extra?: string
  /** show only when this returns true for the current values */
  when?: (v: Partial<Bookmark>) => boolean
}

export interface FormTab {
  key: string
  label: string
  fields: Field[]
}

const f = (name: string, type: FieldType, label = name, extra: Partial<Field> = {}): Field => ({ name, type, label, ...extra })

const lang = [
  'zh_CN.GBK', 'C', 'POSIX', 'C.UTF-8', 'en_US.UTF-8', 'en_US', 'en_GB.UTF-8', 'fr_FR.UTF-8', 'de_DE.UTF-8',
  'es_ES.UTF-8', 'it_IT.UTF-8', 'pt_BR.UTF-8', 'pt_PT.UTF-8', 'zh_CN.UTF-8', 'zh_CN.GB2312', 'zh_TW.UTF-8',
  'zh_HK.UTF-8', 'zh_SG.UTF-8', 'ja_JP.UTF-8', 'ja_JP.eucJP', 'ko_KR.UTF-8', 'ru_RU.UTF-8', 'ar_SA.UTF-8'
]
const txLineEndings = [{ value: '\r', label: 'CR' }, { value: '\n', label: 'LF' }, { value: '\r\n', label: 'CR+LF' }]
const rxLineEndings = [{ value: 'none', label: 'None' }, { value: 'lf_to_crlf', label: 'LF→CRLF' }, { value: 'cr_to_crlf', label: 'CR→CRLF' }]
const isKey = (v: Partial<Bookmark>) => v.authType === 'privateKey'

const common = {
  title: f('title', 'input', 'title', { placeholder: 'e.g. My server' }),
  color: f('color', 'color', 'color'),
  icon: f('icon', 'icon', 'icon'),
  group: f('category', 'group', 'bookmarkGroup'),
  description: f('description', 'textarea', 'description'),
  host: f('host', 'input', 'host', { required: true, placeholder: 'e.g. example.com or 192.168.1.10' }),
  username: f('username', 'input', 'username', { placeholder: 'e.g. root' }),
  password: f('password', 'password', 'password'),
  term: f('term', 'autocomplete', 'terminalType', { options: terminalTypes }),
  fontFamily: f('fontFamily', 'input', 'fontFamily'),
  terminalBackground: f('terminalBackground', 'terminalBackground', 'terminalBackgroundImage'),
  fontSize: f('fontSize', 'number', 'fontSize'),
  keepaliveInterval: f('keepaliveInterval', 'number', 'keepaliveIntervalDesc'),
  startDirectoryLocal: f('startDirectoryLocal', 'input', 'startDirectoryLocal'),
  startDirectory: f('startDirectory', 'input', 'startDirectory'),
  setEnv: f('setEnv', 'input', 'SetEnv', { placeholder: 'e.g. SEC=xxx BEC=xxxx' }),
  envLang: f('envLang', 'autocomplete', 'ENV:LANG', { options: lang }),
  encode: f('encode', 'select', 'encode', { options: encodes.map(k => ({ label: k.toUpperCase(), value: k })) }),
  interactiveValues: f('interactiveValues', 'textarea', 'interactiveValues'),
  proxy: f('proxy', 'proxy', 'proxy', { placeholder: 'e.g. socks5://127.0.0.1:1080' }),
  txLineEnding: f('txLineEnding', 'select', 'TX line ending', { options: txLineEndings }),
  rxLineEnding: f('rxLineEnding', 'select', 'RX line ending', { options: rxLineEndings }),
  runScripts: f('runScripts', 'scripts', 'runScripts')
}

const sshAuth: Field[] = [
  common.host,
  f('port', 'number', 'port', { required: true }),
  common.username,
  f('authType', 'select', 'authType', { options: ['password', 'privateKey', 'profiles'] }),
  { ...common.password, when: v => !v.authType || v.authType === 'password' },
  f('privateKey', 'privateKey', 'privateKey', { when: isKey }),
  f('passphrase', 'password', 'passphrase', { when: isKey }),
  f('certificate', 'textarea', 'certificate', { when: isKey, placeholder: 'ssh-ed25519-cert-v01@openssh.com ...' }),
  f('profile', 'profile', 'profiles', { when: v => v.authType === 'profiles' }),
  common.title,
  common.group,
  common.color,
  common.icon,
  common.description
]

/** session options that most connections never touch: kept off the first tab */
const sshSession: Field[] = [
  f('useSshAgent', 'switch', 'useSshAgent'),
  f('sshAgent', 'input', 'SSH Agent Path', { when: v => !!v.useSshAgent, placeholder: '$SSH_AUTH_SOCK' }),
  f('agentIdentity', 'input', 'SSH agent identity', { when: v => !!v.useSshAgent, placeholder: 'OpenSSH public key or SHA256 fingerprint (optional)' }),
  f('agentForward', 'switch', 'agentForward'),
  common.runScripts,
  common.setEnv,
  common.startDirectoryLocal,
  common.startDirectory,
  common.envLang,
  common.encode
]

const quickCommandsTab: FormTab = { key: 'quickCommands', label: 'quickCommands', fields: [f('quickCommands', 'quickCommands', 'quickCommands')] }
const triggersTab: FormTab = { key: 'triggers', label: 'triggers', fields: [f('triggers', 'triggers', 'triggers')] }

export const forms: Record<ConnectionType, FormTab[]> = {
  ssh: [
    { key: 'auth', label: 'auth', fields: sshAuth },
    {
      key: 'advanced',
      label: 'advanced',
      fields: [
        ...sshSession,
        f('enableSsh', 'switch', 'SSH'),
        f('enableSftp', 'switch', 'SFTP'),
        f('disableRemoteMonitoring', 'switch', 'disableRemoteMonitoring'),
        f('ignoreKeyboardInteractive', 'switch', 'ignoreKeyboardInteractive'),
        common.interactiveValues,
        common.term,
        common.proxy,
        f('proxyCommand', 'input', 'ProxyCommand', { placeholder: 'netbird ssh proxy %h %p', extra: '%h (host), %p (port), %r (username). A configured proxy URL takes precedence.' }),
        common.fontFamily,
        common.fontSize, common.terminalBackground,
        common.keepaliveInterval,
        f('kex', 'algorithms', 'KEX'),
        f('cipher', 'algorithms', 'Cipher'),
        f('hmac', 'algorithms', 'HMAC'),
        f('serverHostKey', 'algorithms', 'Server host key'),
        f('compress', 'algorithms', 'Compress'),
        f('x11', 'switch', 'x11')
      ]
    },
    quickCommandsTab,
    triggersTab,
    { key: 'watchers', label: 'Watchers', fields: [f('watchers', 'watchers', 'Watchers')] },
    { key: 'sshTunnel', label: 'sshTunnel', fields: [f('sshTunnels', 'tunnels', 'sshTunnel')] },
    { key: 'connectionHopping', label: 'connectionHopping', fields: [f('connectionHoppings', 'hops', 'connectionHopping')] }
  ],
  telnet: [
    {
      key: 'auth',
      label: 'auth',
      fields: [
        common.group,
        common.title,
        common.color,
        common.icon,
        common.host,
        common.username,
        common.password,
        f('loginPrompt', 'input', 'loginPrompt', { placeholder: '/login[: ]*$/i' }),
        f('passwordPrompt', 'input', 'passwordPrompt', { placeholder: '/password[: ]*$/i' }),
        f('port', 'number', 'port', { required: true }),
        common.runScripts,
        common.description,
        common.startDirectoryLocal,
        common.encode
      ]
    },
    {
      key: 'advanced',
      label: 'advanced',
      fields: [common.term, common.proxy, common.fontFamily, common.fontSize, common.terminalBackground, common.txLineEnding, common.rxLineEnding]
    },
    quickCommandsTab,
    triggersTab
  ],
  ftp: [
    {
      key: 'auth',
      label: 'auth',
      fields: [
        common.group,
        common.title,
        common.color,
        common.icon,
        common.host,
        f('port', 'number', 'port', { required: true }),
        f('user', 'input', 'username'),
        common.password,
        f('secure', 'switch', 'secure'),
        common.encode,
        common.proxy,
        common.description
      ]
    }
  ],
  web: [
    {
      key: 'auth',
      label: 'auth',
      fields: [
        common.group,
        common.title,
        common.color,
        common.icon,
        f('url', 'input', 'URL', { required: true, placeholder: 'https://' }),
        common.description,
        f('useragent', 'input', 'useragent'),
        f('hideAddressBar', 'switch', 'hideAddressBar')
      ]
    }
  ],
  serial: [
    {
      key: 'auth',
      label: 'auth',
      fields: [
        common.group,
        common.title,
        common.color,
        common.icon,
        f('path', 'serialPath', 'path', { required: true }),
        f('baudRate', 'autocomplete', 'baudRate', { options: [110, 300, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 128000, 256000, 230400, 460800, 921600] }),
        f('dataBits', 'select', 'dataBits', { options: [8, 7, 6, 5] }),
        f('stopBits', 'select', 'stopBits', { options: [1, 2] }),
        f('parity', 'select', 'parity', { options: ['none', 'even', 'mark', 'odd', 'space'] }),
        f('rtscts', 'switch', 'rtscts'),
        f('xon', 'switch', 'xon'),
        f('xoff', 'switch', 'xoff'),
        f('xany', 'switch', 'xany'),
        common.txLineEnding,
        common.rxLineEnding,
        f('closeSequence', 'input', 'closeSequence', { placeholder: '\\x01ky' }),
        f('closeSequenceDelay', 'number', 'closeSequenceDelay'),
        common.runScripts,
        common.description,
        common.terminalBackground
      ]
    },
    triggersTab
  ],
  local: [
    {
      key: 'auth',
      label: 'auth',
      fields: [
        common.group,
        common.title,
        common.color,
        common.icon,
        common.description,
        common.runScripts,
        common.startDirectoryLocal
      ]
    },
    {
      key: 'advanced',
      label: 'advanced',
      fields: [
        common.term,
        common.fontFamily,
        common.fontSize, common.terminalBackground,
        f('execLinux', 'input', 'execLinux', { placeholder: 'bash' }),
        f('execMac', 'input', 'execMac', { placeholder: 'zsh' }),
        f('execWindows', 'input', 'execWindows', { placeholder: 'powershell.exe' })
      ]
    },
    triggersTab
  ]
}

export const defaults: Record<ConnectionType, Partial<Bookmark>> = {
  ssh: {
    port: 22, authType: 'password', enableSsh: true, enableSftp: true, useSshAgent: true, term: 'xterm-256color',
    envLang: 'en_US.UTF-8', encode: 'utf-8', sshTunnels: [], connectionHoppings: []
  },
  telnet: { port: 23, term: 'xterm-256color', encode: 'utf-8', txLineEnding: '\r', rxLineEnding: 'none' },
  serial: {
    baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', txLineEnding: '\r', rxLineEnding: 'none',
    closeSequence: '\\x01ky', closeSequenceDelay: 500
  },
  ftp: { port: 21, user: '', password: '', secure: false, encode: 'utf-8' },
  web: { url: '', hideAddressBar: false },
  local: {}
}
