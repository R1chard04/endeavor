// Throwing junk away so that it stays away, in the open, in tunnels and in
// shafts, on a small fake world built from real Minecraft blocks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import Move from 'mineflayer-pathfinder/lib/move.js'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'
import { createMovements } from '../src/movement.js'
import { landing, bestThrow, pocketFor } from '../src/skills/throwing.js'
import { tossJunk, tidyUp } from '../src/skills/inventory.js'
import { dropsNear, isOurJunk } from '../src/skills/drops.js'
import { Reflexes } from '../src/survival/reflexes.js'

const registry = minecraftData(MC_VERSION)
const Block = blockLoader(registry)
const PICKED_UP = 1.425 // blocks to the side: any nearer, and we'd have it again

/** Endeavor at (0.5, 64, 0.5), in a world where `world(x, y, z)` names the blocks. */
function fakeBot (world, items = [['tuff', 9], ['granite', 4]], { free = 10 } = {}) {
  const dug = new Set()
  const bot = Object.assign(new EventEmitter(), {
    registry,
    game: { minY: -64, dimension: 'overworld' },
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: false, effects: {} },
    entities: {},
    dug,
    events: [],
    inventory: {
      items: () => items.map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })),
      emptySlotCount: () => free
    },
    blockAt (pos) {
      const p = pos.floored()
      const block = Block.fromStateId(registry.blocksByName[dug.has(p.toString()) ? 'air' : world(p.x, p.y, p.z)].defaultState, 0)
      block.position = p
      return block
    },
    look: async (yaw, pitch) => { Object.assign(bot.entity, { yaw, pitch }); bot.events.push('look') },
    dig: async (block) => { dug.add(block.position.toString()); bot.events.push(`dig ${block.position}`) },
    toss: async (type, _, count) => {
      bot.events.push(`toss ${count} ${registry.items[type].name}`)
      const i = items.findIndex(([name]) => registry.itemsByName[name].id === type)
      const [[name]] = items.splice(i, 1)
      const id = 100 + bot.events.length
      const item = { id, name: 'item', isValid: true, position: bot.entity.position.offset(0, 1.32, 0), getDroppedItem: () => ({ name, count }) }
      bot.entities[id] = item
      bot.emit('itemDrop', item)
      item.position = endOf(bot) // (and there it lies)
    }
  })
  bot.tool = { equipForBlock: async () => {} }
  bot.pathfinder = { bestHarvestTool: () => null }
  bot.pathfinder.movements = createMovements(bot)
  return bot
}

const what = (bot) => (x, y, z) => {
  const { name, boundingBox } = bot.blockAt(new Vec3(x, y, z))
  return name === 'lava' || name === 'water' ? name : boundingBox === 'block' ? 'solid' : 'open'
}
const endOf = (bot, yaw = bot.entity.yaw, pitch = bot.entity.pitch) => {
  const { x, y, z } = landing(what(bot), bot.entity.position, yaw, pitch)
  return new Vec3(x, y, z)
}
const aside = (p) => Math.max(Math.abs(p.x - 0.5), Math.abs(p.z - 0.5))

const plain = (x, y) => (y < 64 ? 'stone' : 'air')
const shaft = (x, y, z) => (x === 0 && z === 0 && y >= 64 ? 'air' : 'tuff')
// Two high, along x.
const tunnel = (x, y, z) => (z === 0 && (y === 64 || y === 65) ? 'air' : 'stone')
const PICK = ['iron_pickaxe', 1]

test('knows where a throw lands: four blocks off in the open, at our feet against a wall', () => {
  const open = endOf(fakeBot(plain), 0, 0.6)
  assert.equal(open.y, 64, 'on the ground')
  assert.ok(aside(open) > 3.5 && aside(open) < 5.5, `${open}`)
  assert.ok(open.z < 0, 'that way (yaw 0 is north)')
  assert.ok(aside(endOf(fakeBot(shaft), 0, 0.6)) < PICKED_UP, 'in a shaft it drops at our feet')
})

test('in a tunnel it throws along it, not at the wall, and not ahead', () => {
  const bot = fakeBot(tunnel)
  const way = bestThrow(bot, { toward: new Vec3(30, 64, 0) })
  const end = endOf(bot, way.yaw, way.pitch)
  assert.ok(end.x < 0.5 - PICKED_UP, `back the way it came: ${end}`)
})

test('at the end of a dead-end tunnel, facing the wall: throws it the open way', async () => {
  const bot = fakeBot((x, y, z) => (x <= 0 ? tunnel(x, y, z) : 'stone'))
  bot.entity.yaw = Math.PI / 2 // (facing west: "behind" is the wall it just dug at)
  assert.equal(await tossJunk(bot), 13)
  assert.ok(Object.values(bot.entities).every((e) => e.position.x < 0.5 - PICKED_UP))
})

test('in a shaft with room to spare it keeps its junk, instead of dropping it at its feet', async () => {
  const bot = fakeBot(shaft, [['tuff', 9], PICK], { free: 10 })
  const lines = []
  await tidyUp(bot, (line) => lines.push(line))
  assert.deepEqual(bot.events, [])
  assert.deepEqual(lines, [])
})

test('in a shaft and nearly out of room: digs a pocket two deep at head height, and throws it in there', async () => {
  const bot = fakeBot(shaft, [['tuff', 9], ['granite', 4], PICK], { free: 3 })
  const lines = []
  await tidyUp(bot, (line) => lines.push(line))
  assert.equal(bot.dug.size, 2)
  assert.ok([...bot.dug].every((p) => p.includes(', 65, ')), [...bot.dug].join(' '))
  assert.deepEqual(lines, ['Threw away 13 junk'])
  for (const e of Object.values(bot.entities)) assert.ok(aside(e.position) > PICKED_UP, `out of reach: ${e.position}`)
})

test('the turn goes out before the throw does (the first stack went where it was looking before)', async () => {
  const bot = fakeBot(plain)
  let turnedAt = 0
  const { look, toss } = bot
  bot.look = async (...args) => { turnedAt = Date.now(); return look(...args) }
  let waited = null
  bot.toss = async (...args) => { waited ??= Date.now() - turnedAt; return toss(...args) }
  await tossJunk(bot)
  assert.ok(waited >= 50, `a tick at least, not ${waited} ms`)
})

test('no two throws go quite the same: none of them drops short of the pocket', () => {
  const bot = fakeBot(shaft, [['tuff', 9], PICK])
  // Standing about anywhere in the shaft, with the floor dug out from under the pocket's near end.
  for (const [dx, dz] of [[0, 0], [0.2, 0], [-0.2, 0.2], [0, -0.2]]) {
    bot.dug.clear()
    bot.entity.position = new Vec3(0.5 + dx, 64, 0.5 + dz)
    const { blocks, yaw } = pocketFor(bot)
    for (const p of blocks) bot.dug.add(p.toString())
    const { pitch } = bestThrow(bot, { yaws: [yaw] })
    for (const lift of [-0.1, -0.07, -0.03, 0, 0.03, 0.07, 0.1]) {
      for (const faster of [-0.02, 0, 0.02]) {
        const end = landing(what(bot), bot.entity.position, yaw, pitch, [lift, faster])
        const far = Math.max(Math.abs(end.x - bot.entity.position.x), Math.abs(end.z - bot.entity.position.z))
        assert.ok(far > PICKED_UP, `${far.toFixed(2)} off, from ${dx},${dz} with ${lift},${faster}`)
      }
    }
  }
})

test('no pocket next to lava or under water, none in a built wall, and none without a pickaxe', () => {
  const pick = [['tuff', 9], PICK]
  assert.ok(pocketFor(fakeBot(shaft, pick)))
  assert.equal(pocketFor(fakeBot((x, y, z) => (y === 66 && (x || z) ? 'lava' : shaft(x, y, z)), pick)), null, 'lava over it')
  assert.equal(pocketFor(fakeBot((x, y, z) => (y === 66 && (x || z) ? 'water' : shaft(x, y, z)), pick)), null, 'water over it')
  assert.equal(pocketFor(fakeBot((x, y, z) => (shaft(x, y, z) === 'tuff' ? 'stone_bricks' : 'air'), pick)), null, "someone's wall")
  assert.equal(pocketFor(fakeBot(shaft, [['tuff', 9]])), null, 'by hand it takes for ever')
})

test('straight down, near enough: the pocket goes on the side away from where it is going (its next step went right by it)', () => {
  const bot = fakeBot(shaft, [['tuff', 9], PICK])
  for (const [x, z] of [[1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5]]) {
    const { yaw } = pocketFor(bot, { toward: new Vec3(0.5 + x, 40, 0.5 + z) })
    assert.ok(-Math.sin(yaw) * x - Math.cos(yaw) * z < -1, `going to ${x},${z}`)
  }
})

test('the pocket is never on the side where we are going', () => {
  const bot = fakeBot(shaft, [['tuff', 9], PICK])
  for (const [x, z] of [[20, 0], [-20, 0], [0, 20], [0, -20]]) {
    const [first] = pocketFor(bot, { toward: new Vec3(x, 40, z) }).blocks
    assert.ok(first.x * x + first.z * z <= 0, `going to ${x},${z}: ${first}`)
  }
})

test('into lava is as good as gone, however near', () => {
  // A one-block step to a pool on the east side, walls all round otherwise.
  const bot = fakeBot((x, y, z) => (x === 1 && z === 0 && y === 63 ? 'lava' : x === 1 && z === 0 && (y === 64 || y === 65) ? 'air' : shaft(x, y, z)))
  const way = bestThrow(bot)
  assert.ok(way.far >= 4)
  assert.equal(landing(what(bot), bot.entity.position, way.yaw, way.pitch).burned, true)
})

test('it has to go (no slot for what we are making): throws it even so', async () => {
  const bot = fakeBot((x, y, z) => (shaft(x, y, z) === 'tuff' ? 'bedrock' : 'air'), [['tuff', 9]])
  assert.equal(await tossJunk(bot, { dig: true }), 0)
  assert.equal(await tossJunk(bot, { dig: true, force: true }), 9)
})

test('called off while digging a pocket: stops, with the junk still on it', async () => {
  const bot = fakeBot(shaft, [['tuff', 9], PICK], { free: 1 })
  const controller = new AbortController()
  const { dig } = bot
  bot.dig = async (block) => { await dig(block); controller.abort(new Error('a creeper')) }
  await assert.rejects(tidyUp(bot, () => {}, { signal: controller.signal }), /a creeper/)
  assert.equal(bot.events.filter((e) => e.startsWith('toss')).length, 0)
})

test('remembers what it threw away: never goes to pick that up, and walks round it', async (t) => {
  const bot = fakeBot(plain, [['tuff', 9]])
  await tossJunk(bot)
  const [junk] = Object.values(bot.entities)
  assert.equal(isOurJunk(bot, junk), true)
  const other = { ...junk, id: 7 }
  bot.entities[7] = other
  assert.deepEqual(dropsNear(bot, junk.position, 3), [other], 'tuff that dropped somewhere else is fine')

  // (It had just looked, before the throw: that's no good any more.)
  const cost = (from, to) => bot.pathfinder.movements.getNeighbors(new Move(from.x, from.y, from.z, 0, 0)).find((m) => m.x === to.x && m.y === to.y && m.z === to.z).cost
  // (Without waiting for it to land, or a fresh start: the way on is planned at once.)
  const by = junk.position.floored()
  const far = by.offset(0, 0, -10)
  const more = cost(by.offset(0, 0, -2), by.offset(0, 0, -1)) - cost(far.offset(0, 0, -2), far.offset(0, 0, -1))
  assert.ok(more >= 5, `a step past it costs ${more} more`)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 5000 })
  assert.ok(cost(by.offset(0, 0, -2), by.offset(0, 0, -1)) - cost(far.offset(0, 0, -2), far.offset(0, 0, -1)) >= 5, 'and still, once it lies there')
  delete bot.entities[junk.id] // gone
  t.mock.timers.setTime(Date.now() + 5000)
  assert.equal(cost(by.offset(0, 0, -2), by.offset(0, 0, -1)), cost(far.offset(0, 0, -2), far.offset(0, 0, -1)))
})

test('standing about with nothing to do, it digs no holes for its junk; out on a job it may', () => {
  const dug = async (busy) => {
    const bot = fakeBot(shaft, [['tuff', 9], PICK], { free: 1 })
    const reflexes = new Reflexes(bot, { tasks: { busy }, log: () => {} })
    Object.assign(bot, { health: 20, food: 20, oxygenLevel: 20, nearestEntity: () => null, findBlock: () => null, getEquipmentDestSlot: () => 45 })
    bot.entity.metadata = [0]
    const need = reflexes.mostUrgent()
    assert.equal(need.name, 'throw away junk')
    reflexes.tasks.busy = true // (it's a job itself, once it runs)
    await need.run()
    return bot.dug.size
  }
  return Promise.all([dug(false), dug(true)]).then((holes) => assert.deepEqual(holes, [0, 2]))
})
