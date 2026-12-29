// What the bot remembers, for each world separately. The state file goes to a
// temp folder, not the real .endeavor/.

import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { worldId, enterWorld, leaveWorld, currentWorld, loadState, saveState } = await import('../src/state.js')
const { endState, noteEnd } = await import('../src/nether/travel.js')

const FILE = process.env.ENDEAVOR_STATE
const onFile = () => JSON.parse(readFileSync(FILE, 'utf8'))

beforeEach(() => {
  leaveWorld()
  rmSync(FILE, { force: true })
})

test('tells worlds apart by the fingerprint of their seed, or by address when the server gives none', () => {
  // (As the protocol library hands it over: a pair of numbers that's worth a bigint.)
  const long = (value) => Object.assign([0, 0], { valueOf: () => value })
  assert.equal(worldId({ worldState: { hashedSeed: long(8699417508658626091n) } }, 'here:1'), '78ba8a21f4693e2b')
  assert.equal(worldId({ worldState: { hashedSeed: long(-2n) } }, 'here:1'), 'fffffffffffffffe')
  assert.equal(worldId({ hashedSeed: 10n }, 'here:1'), '000000000000000a')
  assert.equal(worldId({ worldState: { hashedSeed: long(0n) } }, 'here:1'), 'here:1')
  assert.equal(worldId(undefined, 'here:1'), 'here:1')
})

test('beat the game in one world: in a new one it starts from the beginning, and back in the old one it still knows', () => {
  assert.equal(enterWorld('old'), false)
  noteEnd({ open: true, slain: true })
  saveState({ ...loadState(), bed: { x: 1, y: 2, z: 3 } })

  assert.equal(enterWorld('new'), false)
  assert.equal(currentWorld(), 'new')
  assert.deepEqual(loadState(), {})
  assert.equal(endState().slain, undefined)
  noteEnd({ thrown: true })

  assert.equal(enterWorld('old'), true)
  assert.deepEqual(loadState(), { end: { open: true, slain: true }, bed: { x: 1, y: 2, z: 3 } })
  assert.equal(enterWorld('new'), true)
  assert.deepEqual(loadState(), { end: { thrown: true } })
})

test('a new world from the same seed: younger than when we last wrote something down, so it is not the one we knew', () => {
  let age = 100
  enterWorld('seed', () => age)
  age = 90_000
  noteEnd({ slain: true })
  age = 95_000
  assert.equal(enterWorld('seed', () => age), true)
  assert.equal(endState().slain, true)
  age = 400
  assert.equal(enterWorld('seed', () => age), false)
  assert.deepEqual(loadState(), {})
  age = 500
  assert.equal(enterWorld('seed', () => age), true, 'and from then on it is that one')
})

test('no telling how old the world is: goes by the seed', () => {
  enterWorld('seed', () => 5000)
  noteEnd({ slain: true })
  assert.equal(enterWorld('seed', () => null), true)
  assert.equal(endState().slain, true)
})

test('what it knew from before it told worlds apart goes to the first world it joins, and only there', () => {
  const before = { portals: { overworld: { x: 1, y: 2, z: 3 } }, end: { slain: true } }
  writeFileSync(FILE, JSON.stringify(before))
  assert.equal(enterWorld('first', () => 1000), true)
  assert.deepEqual(loadState(), before)
  assert.deepEqual(onFile(), { worlds: { first: { age: 1000, state: before } } })
  assert.equal(enterWorld('second', () => 1000), false)
  assert.deepEqual(loadState(), {})
})
