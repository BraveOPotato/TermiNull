import assert from 'node:assert/strict'
import { fitCrumbs, pathCrumbs } from './fs-utils.ts'

const c = pathCrumbs('/home/user/projects/app', 'local')
assert.deepEqual(c.map(x => x.name), ['/', 'home', 'user', 'projects', 'app'])
assert.equal(c[4].path, '/home/user/projects/app')
assert.deepEqual(pathCrumbs('/', 'local').map(x => x.path), ['/'])
// everything fits
assert.deepEqual(fitCrumbs(c, 100).hidden, [])
assert.deepEqual(fitCrumbs(pathCrumbs('/a/b', 'local'), 100).hidden, [])
// only the tail fits: whole ancestors are hidden, root and last stay
const f = fitCrumbs(c, 20)
assert.deepEqual(f.shown.map(x => x.name), ['/', 'projects', 'app'])
assert.deepEqual(f.hidden.map(x => x.name), ['home', 'user'])
assert.deepEqual(fitCrumbs(c, 1).shown.map(x => x.name), ['/', 'projects', 'app'])
// pixel widths: one more ancestor fits when it is narrow
assert.deepEqual(fitCrumbs(c, 60, x => x.name.length * 5, 10, 20).shown.map(x => x.name), ['/', 'projects', 'app'])
assert.deepEqual(fitCrumbs(c, 125, x => x.name === 'user' ? 4 : x.name === 'home' ? 50 : x.name.length * 5, 10, 20).shown.map(x => x.name), ['/', 'user', 'projects', 'app'])
console.log('fs-utils ok')
