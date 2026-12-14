// Self-check: node src/components/remote-monitor/watchers.test.ts
import assert from 'node:assert/strict'
import { barSummary, normalizeWatchers, parseCommand } from './watchers.ts'

assert.deepEqual(parseCommand("watch -n 2 'nvidia-smi -i 0'"), { command: 'nvidia-smi -i 0', interval: 2 })
assert.deepEqual(parseCommand('watch -d -n1 date'), { command: 'date', interval: 1 })
assert.deepEqual(parseCommand('while true; do uptime; sleep 3; done'), { command: 'uptime', interval: 3 })
assert.deepEqual(parseCommand('df -h | head'), { command: 'df -h | head', interval: null })
assert.deepEqual(parseCommand('watch'), { command: 'watch', interval: null })

const ws = normalizeWatchers([
  { id: 'a', command: 'watch -n 0.25 /usr/bin/date' },
  { id: 'a', command: 'dup' },
  { id: 'b', name: ' GPU ', command: 'nvidia-smi', interval: 99999, enabled: false },
  { id: 'c', command: '  ' },
  'junk'
])
assert.deepEqual(ws, [
  { id: 'a', name: 'date', command: '/usr/bin/date', interval: 1, enabled: true },
  { id: 'b', name: 'GPU', command: 'nvidia-smi', interval: 3600, enabled: false }
])
assert.equal(barSummary(ws[0], { status: 'ready', output: '\n  Tue Dec 9\nmore', error: null, updatedAt: 1 }), 'date: Tue Dec 9')
assert.equal(barSummary(ws[0]), 'date: —')
console.log('watchers ok')
