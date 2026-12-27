// Swimming tests with a fake bot: floating, and what's out of reach under water.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { keepAfloat, isSubmerged, reachableInWater, waterFlow, upstreamYaw, keysToward, upstreamSource, dryLand, getAshore, digOut } from '../src/skills/swimming.js'

// A world with water up to (not including) y = 63, like a lake whose surface is at 63.
const SURFACE = 63
function fakeBot ({ y = SURFACE - 0.5, inWater = true, moving = false } = {}) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0, y, 0), isInWater: inWater, height: 1.8 }
  bot.pathfinder = { isMoving: () => moving }
  bot.isSleeping = false
  bot.controls = []
  bot.setControlState = (control, on) => bot.controls.push(`${control}:${on}`)
  bot.blockAt = (pos) => ({ name: pos.y < SURFACE ? 'water' : 'air' })
  return bot
}

const mob = (y, height = 1.95) => ({ position: new Vec3(2, y, 0), height })

test('floats (holds jump) when idle in water', () => {
  const bot = fakeBot()
  keepAfloat(bot)
  bot.emit('physicsTick')
  assert.deepEqual(bot.controls, ['jump:true'])
})

test('keeps floating while the pathfinder pauses mid-route', () => {
  // The pathfinder lets go of every control whenever it stops to replan.
  const bot = fakeBot({ moving: true })
  keepAfloat(bot)
  bot.emit('physicsTick')
  assert.deepEqual(bot.controls, ['jump:true'])
})

test('lets go of jump once out of the water', () => {
  const bot = fakeBot()
  keepAfloat(bot)
  bot.emit('physicsTick')
  bot.entity.isInWater = false
  bot.emit('physicsTick')
  bot.emit('physicsTick')
  assert.deepEqual(bot.controls, ['jump:true', 'jump:false'], 'released once, then left alone')
})

test('a drowned at the bottom of the lake is out of reach', () => {
  const bot = fakeBot()
  const deep = mob(SURFACE - 6)
  assert.equal(isSubmerged(bot, deep), true)
  assert.equal(reachableInWater(bot, deep), false)
})

test('a zombie swimming at the surface can be hit', () => {
  const bot = fakeBot()
  assert.equal(reachableInWater(bot, mob(SURFACE - 1)), true)
})

test('a mob on land is never "out of reach under water"', () => {
  const bot = fakeBot({ y: 70, inWater: false })
  assert.equal(reachableInWater(bot, mob(68)), true)
})

test("doesn't hop about in shallow water (no grip, and a current carries it off)", () => {
  const bot = fakeBot()
  // Water one block deep, on stone: feet in water, head out.
  bot.blockAt = (pos) => pos.y >= 63 ? { name: 'air', boundingBox: 'empty' } : pos.y === 62 ? { name: 'water', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' }
  keepAfloat(bot)
  bot.emit('physicsTick')
  assert.deepEqual(bot.controls, [])
})

// Water with a level (0 still, 1-7 flowed that far), as the fake world sees it.
const water = (level) => ({ name: 'water', boundingBox: 'empty', getProperties: () => ({ level }) })

test('works out which way water flows: from higher water toward lower', () => {
  // A stream running toward +x: still at x = -1, then flowing further and further.
  const levels = { '-1': 0, 0: 1, 1: 2 }
  const bot = { blockAt: (pos) => pos.y === 62 && pos.z === 0 && levels[pos.x] !== undefined ? water(levels[pos.x]) : { name: 'stone', boundingBox: 'block' } }
  const flow = waterFlow(bot, new Vec3(0, 62, 0))
  assert.ok(flow.x > 0.99 && Math.abs(flow.z) < 0.01, `flows +x: ${flow}`)
  assert.equal(waterFlow({ blockAt: () => ({ name: 'stone' }) }, new Vec3(0, 62, 0)).x, 0, 'no water, no flow')
})

test('steers a little upstream to cross a current', () => {
  // Wants to go +z (yaw pi), current flowing +x: aim toward -x a bit.
  const yaw = upstreamYaw(Math.PI, new Vec3(1, 0, 0))
  const heading = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
  assert.ok(heading.x < -0.3 && heading.z > 0.5, `heading ${heading.x.toFixed(2)}, ${heading.z.toFixed(2)}`)
  assert.equal(upstreamYaw(1.2, new Vec3(0, 0, 0)), 1.2, 'still water: straight on')
})

test('holding its place: picks the keys that walk it back, whichever way it faces', () => {
  // Facing north (-z, yaw 0): back to the east (+x) is to the right, south (+z) is behind.
  assert.deepEqual(keysToward(0, { x: 1, z: 0 }), ['right'])
  assert.deepEqual(keysToward(0, { x: 0, z: 1 }), ['back'])
  // Facing west (-x): east is behind, north is to the right.
  assert.deepEqual(keysToward(Math.PI / 2, { x: 1, z: -1 }), ['back', 'right'])
  assert.deepEqual(keysToward(0, { x: 0.05, z: -0.05 }), [], 'close enough: stand still')
})

test('stuck against a current: finds the water it comes from, upstream and in reach', () => {
  // Current flowing +x; still water at x = -3 (upstream) and x = 3 (downstream).
  const sources = { '-3': 0, 3: 0 }
  const bot = {
    entity: { position: new Vec3(0.5, 62, 0.5) },
    blockAt: (pos) => pos.y === 62 && pos.z === 0 && sources[pos.x] !== undefined ? water(0) : { name: 'stone', boundingBox: 'block' }
  }
  assert.deepEqual(upstreamSource(bot, new Vec3(1, 0, 0)), new Vec3(-3, 62, 0))
  assert.equal(upstreamSource(bot, new Vec3(0, 0, 1)), null, 'none up a current flowing the other way')
})

// A lake (surface at y = 63) with its bank at x >= 6, one block higher.
function lakeBot ({ bank = 6 } = {}) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0.5, 62.6, 0.5), isInWater: true }
  bot.blockAt = (p) => {
    if (p.x >= bank) return p.y <= 63 ? { name: 'grass_block', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }
    if (p.y < 55) return { name: 'dirt', boundingBox: 'block' }
    return p.y <= 62 ? { name: 'water', boundingBox: 'empty' } : { name: 'air', boundingBox: 'empty' }
  }
  bot.went = []
  bot.pathfinder = { goto: async (goal) => { bot.went.push(goal) } }
  return bot
}

test('in the water at bedtime, it swims to the nearest bank', async () => {
  const bot = lakeBot()
  assert.deepEqual(dryLand(bot)[0], new Vec3(6, 64, 0))
  await getAshore(bot)
  assert.equal(bot.went.length, 1)
  assert.ok(bot.went[0].isEnd(new Vec3(6, 64, 0)))
  assert.ok(!bot.went[0].isEnd(new Vec3(3, 62, 0)), 'not the water')
})

test('with no land in sight it says so, and on dry land it stays put', async () => {
  await assert.rejects(getAshore(lakeBot({ bank: 100 })), /no land in sight/)
  const bobbing = lakeBot() // at the top of a bob: out of the water for a moment
  Object.assign(bobbing.entity, { isInWater: false, onGround: false, position: new Vec3(0.5, 63.2, 0.5) })
  await getAshore(bobbing)
  assert.equal(bobbing.went.length, 1)
  const dry = lakeBot({ bank: 0 })
  Object.assign(dry.entity, { isInWater: false, onGround: true, position: new Vec3(0.5, 64, 0.5) })
  await getAshore(dry)
  assert.equal(dry.went.length, 0)
})

test('floating in a flooded hole with rock all round and overhead: digs a ledge to climb out onto (it had no moves at all)', async () => {
  const dug = []
  const key = (p) => `${p.x},${p.y},${p.z}`
  // One block of water at y = 10, air at 11, rock everywhere else; to the east, the way is lava.
  const nameAt = (p) => (dug.includes(key(p)) ? 'air' : p.x === 0 && p.z === 0 && (p.y === 9 || p.y === 10) ? 'water' : p.x === 0 && p.z === 0 && p.y === 11 ? 'air' : 'deepslate')
  const bot = {
    entity: { position: new Vec3(0.5, 10.2, 0.5), isInWater: true, height: 1.8 },
    blockAt: (p) => ({ name: nameAt(p), position: p, boundingBox: nameAt(p) === 'deepslate' ? 'block' : 'empty' }),
    pathfinder: { bestHarvestTool: () => null, movements: { safeToBreak: (b) => b.position.x !== 1 } },
    dig: async (b) => { dug.push(key(b.position)) }
  }
  assert.equal(await digOut(bot), true)
  assert.deepEqual(dug, ['0,12,0', '-1,11,0', '-1,12,0'], 'over our head, then room on the west bank')
  // A lake over the roof: digging would let it in on us.
  dug.length = 0
  const { blockAt } = bot
  bot.blockAt = (p) => (p.y === 13 ? { name: 'water', position: p, boundingBox: 'empty' } : blockAt(p))
  assert.equal(await digOut(bot), false)
  assert.deepEqual(dug, [])
  bot.blockAt = blockAt
  bot.entity.isInWater = false
  bot.entity.onGround = true
  assert.equal(await digOut(bot), false, 'on dry land: nothing to do')
})
