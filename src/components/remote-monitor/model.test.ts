// Self-check: node src/components/remote-monitor/model.test.ts
import assert from 'node:assert/strict'
import {
  barItems, commandName, formatBytes, formatDuration, infoPanelItems, networkRates, parseActivities, parseCpu,
  parseDisks, parseMemory, parseNetwork, parseSysInfo, parseUptime, parseUsers, primaryInterface, sortDisks,
  unsupported, usageLevel, type Exec
} from './model.ts'

const out = (stdout: string, exitCode: number | null = 0): Exec => ({ stdout, stderr: '', exitCode, timedOut: false })

// cpu: 3 busy of 207 ticks
const cpu = parseCpu(out('cpu  17454404 1472042 7185878 1681583514 315080 1631563 611913 0 0 0\n' +
  'cpu  17454407 1472042 7185879 1681583718 315080 1631563 611913 0 0 0\n'))!
assert.ok(Math.abs(cpu - 400 / 208) < 0.01, String(cpu))
assert.equal(parseCpu(out('cpu 1 2 3 4\n', 1)), null)

const mem = parseMemory(out('MemTotal:       32289560 kB\nMemFree:         5145064 kB\nMemAvailable:   14980828 kB\nSwapTotal: 100 kB\nSwapFree: 40 kB\n'))!
assert.equal(mem.totalBytes, 32289560 * 1024)
assert.equal(mem.usedBytes, (32289560 - 14980828) * 1024)
assert.equal(mem.swapUsedBytes, 60 * 1024)

assert.deepEqual(parseUptime(out('966643.37 16815837.72\n'), 1_000_000_000), { seconds: 966643.37, bootTime: 1_000_000_000 - 966643370 })

assert.deepEqual(parseSysInfo(out('Linux box 6.1.0 x86_64\n'), out('PRETTY_NAME="Debian GNU/Linux 12"\n')),
  { os: 'Debian GNU/Linux 12', sysname: 'Linux', hostname: 'box', kernel: '6.1.0', arch: 'x86_64' })

const disks = parseDisks(out('Filesystem 1024-blocks Used Available Capacity Mounted on\n' +
  '/dev/nvme0n1p2 499337264 421655132 77682132 85% /\n' +
  'devtmpfs 4096 0 4096 0% /dev\n' +
  '/dev/mapper/a-very-long-name\n      1000 500 500 50% /my\\040disk\n'))!
assert.deepEqual(disks.map(d => [d.filesystem, d.mount, d.percent]), [['/dev/nvme0n1p2', '/', 85], ['/dev/mapper/a-very-long-name', '/my disk', 50]])
assert.deepEqual(sortDisks([{ ...disks[1] }, { ...disks[0] }]).map(d => d.mount), ['/', '/my disk'])

const users = parseUsers(out('abdullah pts/0        2026-12-08 12:48 (:0)\nroot tty1 2026-12-01 10:00\nabdullah pts/2 2026-12-03 06:32 (10.0.0.2)\n'))!
assert.deepEqual(users.users, ['abdullah', 'root'])
assert.equal(users.sessions[2].source, '10.0.0.2')

const ps = parseActivities(out(' 404806 abdullah  6.4 513836 node /x/y.js --a\n 2 root 9.0 0 [kworker/0:1]\n'))!
assert.deepEqual(ps.map(p => [p.pid, p.cpu, p.memBytes]), [[2, 9, 0], [404806, 6.4, 513836 * 1024]])
assert.equal(commandName(ps[1].cmd), 'node')
assert.equal(commandName('[kworker/0:1]'), '[kworker/0:1]')

const net1 = parseNetwork(out('default\teth0\niface\teth0\tstate=up\tipv4=10.0.0.5/24\trx=1000\ttx=500\niface\twlan0\tstate=down\tipv4=\trx=\ttx=\n'))!
assert.equal(primaryInterface(net1)!.ipv4, '10.0.0.5')
const net2 = parseNetwork(out('default\teth0\niface\teth0\tstate=up\tipv4=10.0.0.5/24\trx=3000\ttx=1500\n'))!
const first = networkRates(null, net1, 1000)
assert.equal(first.interfaces[0].rxRate, null)
const rates = networkRates(first, net2, 3000)
assert.deepEqual([rates.interfaces[0].rxRate, rates.interfaces[0].txRate], [1000, 500])

assert.ok(unsupported({ stdout: '', stderr: 'sh: who: command not found', exitCode: 127, timedOut: false }))
assert.equal(usageLevel(85), 'warning')
assert.equal(usageLevel(82, 'critical'), 'warning')
assert.equal(usageLevel(76, 'warning'), 'warning')
assert.equal(formatBytes(1536), '1.5 KiB')
assert.equal(formatDuration(90061), '1d 01h 01m 01s')
assert.equal(formatDuration(90061, true), '1d 01h')
assert.deepEqual(infoPanelItems(['mem', 'cpu']), ['hostname', 'cpu', 'memory'])
assert.deepEqual(barItems(['cpu', 'nope']).filter(i => i.enabled).map(i => i.id), ['cpu'])
assert.equal(barItems(undefined).every(i => i.enabled), true)
console.log('remote monitor model ok')
