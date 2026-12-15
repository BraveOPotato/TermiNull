import assert from 'node:assert/strict'
import { parseQuickConnect as p } from './quick-connect.ts'
import { commandLineTab as c } from './command-line.ts'

assert.deepEqual(p('root@h.com:2222'), { type: 'ssh', host: 'h.com', port: 2222, username: 'root', enableSsh: true, enableSftp: true, useSshAgent: true, term: 'xterm-256color', encode: 'utf-8' })
assert.equal(p('h.com')!.port, 22)
assert.equal(p('localhost:23344')!.port, 23344)
assert.equal(p('ssh://u:p%40ss@[::1]:22/')!.host, '::1')
assert.equal(p('ssh://u:p%40ss@h:22')!.password, 'p@ss')
assert.equal(p('telnet://h')!.port, 23)
assert.deepEqual(p('electerm://h:23?type=telnet&title=T'), { type: 'telnet', host: 'h', port: 23, title: 'T' })
assert.equal(p('terminull://h?type=bogus'), null)
assert.equal(p('https://x.com:8443/?a=1')!.url, 'https://x.com:8443?a=1')
assert.equal(p('http://x.com:80')!.url, 'http://x.com')
assert.equal(p('serial:///dev/ttyS0:115200')!.baudRate, 115200)
assert.equal(p('ftp://bob@h')!.user, 'bob')
assert.equal(p('not a host'), null)
assert.equal(p(''), null)
assert.deepEqual([p('[::1]:2022')!.host, p('[::1]:2022')!.port], ['::1', 2022])
assert.equal(p('myUser@'), null)
for (const [address, port] of [['myUser@[::1]', 22], ['myUser@[::1]:2022', 2022]] as const) {
  const { host, username, port: actualPort } = p(address)!
  assert.deepEqual({ host, username, port: actualPort }, { host: '::1', username: 'myUser', port })
}
// opts: raw json with & inside, dangerous fields and type/host dropped, other query kept
const o = p('ssh://h?opts={"term":"a&b","runScripts":[{"script":"rm"}],"host":"evil","type":"local","connectionHoppings":[{"host":"j","proxyCommand":"x"}]}&title=X')!
assert.equal(o.term, 'a&b'); assert.equal(o.host, 'h'); assert.equal(o.type, 'ssh'); assert.equal(o.title, 'X')
assert.equal(o.runScripts, undefined)
assert.deepEqual(o.connectionHoppings, [{ host: 'j' }])
assert.equal(p('ssh://h?opts=%7B%22encode%22%3A%22gbk%22%7D')!.encode, 'gbk')

assert.deepEqual(c(['--help']), { help: true })
assert.deepEqual(c(['-bo', '/w.json']), { batchOp: '/w.json' })
assert.equal(c([]), null)
assert.equal(c(['--some-electron-flag']), null)
const t1 = (c(['-l', 'me', '-P', '2200', '-pw', 'pw', '-t', 'Srv', '-se', 'A=1', 'x.com']) as any).tab
assert.deepEqual([t1.username, t1.port, t1.password, t1.title, t1.setEnv, t1.host], ['me', 2200, 'pw', 'Srv', 'A=1', 'x.com'])
const t2 = (c(['-i', '/k', '-so', 'u@x.com']) as any).tab
assert.deepEqual([t2.authType, t2.privateKeyPath, t2.enableSsh, t2.pane], ['privateKey', '/k', false, 'fileManager'])
const t3 = (c(['-tp', 'telnet', '-opts', '{"host":"1.2.3.4","port":23,"runScripts":[]}']) as any).tab
assert.deepEqual(t3, { type: 'telnet', host: '1.2.3.4', port: 23 })
assert.equal((c(['-tp', 'local', '--opts={"title":"L"}']) as any).tab.title, 'L')
assert.equal((c(['terminull://h?type=telnet']) as any).tab.type, 'telnet')
console.log('ok')
