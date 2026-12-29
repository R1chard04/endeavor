// Building a Nether portal, and making obsidian for it, in a small fake world
// built from real Minecraft blocks. No server needed.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { Vec3 } from 'vec3'
import { layout, chooseSite, obsidianFor, buildPortal, hasPortal } from '../src/skills/portal.js'
import { enterWorld, leaveWorld } from '../src/state.js'
import { castingSpot, castObsidian, castRatherThanMine, mineObsidianOverLava, lavaOnlyBelow } from '../src/skills/obsidian.js'
import { findStillWater } from '../src/skills/buckets.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const Block = blockLoader(registry)
const FLOOR = 63 // the top of the ground; we stand at y = 64

/**
 * A fake bot in a world of `ground` (below y = 64) and air, with `blocks`
 * placed on top. Digging, placing, buckets and flint and steel change the
 * world the way the game would.
 */
function fakeBot ({ ground = 'grass_block', blocks = {}, items = {}, at = new Vec3(0.5, 64, 0.5) } = {}) {
  const world = new Map(Object.entries(blocks))
  const nameAt = (p) => world.get(`${p.x},${p.y},${p.z}`) ?? (p.y <= FLOOR ? ground : 'air')
  const set = (p, name) => world.set(`${p.x},${p.y},${p.z}`, name)
  const inv = new Map(Object.entries(items))
  const give = (name, n = 1) => inv.set(name, (inv.get(name) ?? 0) + n)
  const take = (name) => inv.set(name, inv.get(name) - 1)
  const bot = new EventEmitter()
  Object.assign(bot, {
    registry,
    world,
    set,
    nameAt,
    held: null,
    looking: null,
    placed: [],
    entity: { position: at, height: 1.8, yaw: 0 },
    entities: {},
    inventory: { items: () => [...inv].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) },
    blockAt (pos) {
      const p = pos.floored()
      const name = nameAt(p)
      const block = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
      block.position = p
      if (name === 'lava' || name === 'water') block.getProperties = () => ({ level: 0 })
      return block
    },
    findBlocks ({ matching, maxDistance = 16, count = 1 }) {
      const found = []
      for (const [key, name] of world) {
        const pos = new Vec3(...key.split(',').map(Number))
        if ([matching].flat().includes(registry.blocksByName[name].id) && pos.distanceTo(bot.entity.position.floored()) <= maxDistance) found.push(pos)
      }
      return found.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count)
    },
    findBlock ({ matching, useExtraInfo, maxDistance = 16 }) {
      for (const [key, name] of world) {
        const block = bot.blockAt(new Vec3(...key.split(',').map(Number)))
        if (block.position.distanceTo(bot.entity.position.floored()) > maxDistance) continue
        if ([matching].flat().includes(registry.blocksByName[name].id) && (!useExtraInfo || useExtraInfo(block))) return block
      }
      return null
    },
    tool: { equipForBlock: async () => {} },
    pathfinder: { goto: async () => {} },
    async equip (item) { bot.held = item.name },
    async lookAt (point) { bot.looking = point },
    async dig (block) {
      if (block.name === 'obsidian') give('obsidian') // (picked up)
      set(block.position, 'air')
    },
    async placeBlock (against, face) {
      const pos = against.position.plus(face)
      assert.equal(nameAt(pos), 'air', `placing into a free cell at ${pos}`)
      assert.equal(against.boundingBox, 'block', `against something solid at ${against.position}`)
      set(pos, bot.held)
      take(bot.held)
      bot.placed.push([bot.held, pos])
    },
    async activateBlock (block, face) {
      assert.equal(bot.held, 'flint_and_steel')
      const fireAt = block.position.plus(face)
      lightIfFramed(bot, fireAt)
    },
    // Buckets: aim at a point; the bucket acts on the block there.
    activateItem () {
      const cell = bot.looking.floored()
      const name = nameAt(cell)
      if (bot.held === 'bucket' && (name === 'lava' || name === 'water')) {
        set(cell, 'air'); take('bucket'); give(`${name}_bucket`)
      } else if (bot.held === 'lava_bucket' || bot.held === 'water_bucket') {
        const liquid = bot.held.replace('_bucket', '')
        const into = nameAt(cell) === 'air' ? cell : cell.offset(0, 1, 0) // aimed at the floor: the cell above it
        set(into, liquid); take(bot.held); give('bucket')
        if (liquid === 'water') {
          for (const side of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const p = into.offset(side[0], 0, side[1])
            if (nameAt(p) === 'lava') set(p, 'obsidian') // still lava next to water
          }
        }
      }
    }
  })
  return bot
}

// Fire in a complete frame turns the inside into portal.
function lightIfFramed (bot, fireAt) {
  for (const facing of [new Vec3(1, 0, 0), new Vec3(0, 0, 1)]) {
    for (let shift = 0; shift < 2; shift++) {
      const across = new Vec3(-facing.z, 0, facing.x)
      const corner = fireAt.minus(across.scaled(1 + shift)).offset(0, -1, 0)
      const at = ([i, j]) => corner.plus(across.scaled(i)).offset(0, j, 0)
      const frame = [[1, 0], [2, 0], [0, 1], [0, 2], [0, 3], [3, 1], [3, 2], [3, 3], [1, 4], [2, 4]]
      const inside = [[1, 1], [2, 1], [1, 2], [2, 2], [1, 3], [2, 3]]
      if (frame.every((c) => bot.nameAt(at(c)) === 'obsidian') && inside.every((c) => bot.nameAt(at(c)) === 'air')) {
        for (const c of inside) bot.set(at(c), 'nether_portal')
        return
      }
    }
  }
}

const key = (p) => `${p.x},${p.y},${p.z}`

test('the frame stands two blocks ahead, its bottom row in the floor', () => {
  const site = layout(new Vec3(0, 64, 0), new Vec3(0, 0, 1))
  // Facing +z, the frame runs toward -x: the opening is right ahead of us and one to the side.
  assert.deepEqual(site.frame.slice(0, 2).map(key), ['0,63,2', '-1,63,2'], 'bottom row, replacing the floor')
  assert.deepEqual(site.frame.slice(-2).map(key), ['0,67,2', '-1,67,2'], 'top row')
  assert.deepEqual(site.inside.slice(0, 2).map(key), ['0,64,2', '-1,64,2'], 'walk-in level with us')
  assert.equal(site.frame.length, 10)
})

test('builds on open ground: digs only the two floor blocks under the bottom row', () => {
  const bot = fakeBot()
  const site = chooseSite(bot)
  assert.ok(site)
  assert.equal(site.digs, 2)
  assert.equal(obsidianFor(bot, site), 10)
})

test('faces away from a wall (less digging), and never into water or lava', () => {
  // A stone wall to the +x side, water to the -x side, lava to the +z side.
  const blocks = {}
  for (let y = 64; y <= 69; y++) {
    for (let z = -3; z <= 3; z++) blocks[`2,${y},${z}`] = 'stone'
  }
  blocks['-2,64,0'] = 'water'
  blocks['0,64,2'] = 'lava'
  const site = chooseSite(fakeBot({ blocks }))
  assert.deepEqual(site.facing, new Vec3(0, 0, -1))
})

test("won't build under sand or gravel (it would fall in)", () => {
  const blocks = {}
  for (const [dx, dz] of [[0, 2], [0, -2], [2, 0], [-2, 0]]) {
    for (let i = -2; i <= 2; i++) {
      const [x, z] = dx === 0 ? [i, dz] : [dx, i]
      blocks[`${x},68,${z}`] = 'gravel' // right above the top row
    }
  }
  assert.equal(chooseSite(fakeBot({ blocks })), null)
})

test('builds the frame bottom up, every block resting on or against another, and lights it', async () => {
  const bot = fakeBot({ items: { obsidian: 10, flint_and_steel: 1, dirt: 4 } })
  const inside = await buildPortal(bot)
  assert.equal(bot.nameAt(inside), 'nether_portal')
  assert.equal(bot.placed.filter(([name]) => name === 'obsidian').length, 10)
  assert.equal(bot.placed.filter(([name]) => name === 'dirt').length, 2, 'two top corners to hold the top row')
})

test('a portal it built counts from anywhere in that world, but not in another one it joins later', async () => {
  const elsewhere = Object.assign(fakeBot(), { findBlock: () => null })
  enterWorld('one')
  try {
    await buildPortal(fakeBot({ items: { obsidian: 10, flint_and_steel: 1, dirt: 4 } }))
    assert.equal(hasPortal(elsewhere), true)
    enterWorld('two')
    assert.equal(hasPortal(elsewhere), false)
    enterWorld('one')
    assert.equal(hasPortal(elsewhere), true)
  } finally {
    leaveWorld()
  }
})

test('uses obsidian already in the frame (e.g. a half-built one) and says how many it lacks', async () => {
  const site = layout(new Vec3(0, 64, 0), new Vec3(1, 0, 0))
  const blocks = Object.fromEntries(site.frame.slice(0, 4).map((p) => [key(p), 'obsidian']))
  const bot = fakeBot({ blocks, items: { obsidian: 3, flint_and_steel: 1, dirt: 4 } })
  const best = chooseSite(bot)
  assert.equal(obsidianFor(bot, best), 6)
  await assert.rejects(buildPortal(bot), /need 6 obsidian for the portal, and I have 3/)
})

test('a spot to make obsidian: open floor two blocks ahead, nothing that burns next to it', () => {
  assert.ok(castingSpot(fakeBot({ ground: 'stone' })))
  // Planks all around: lava would set them alight.
  const blocks = {}
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) if (Math.abs(x) + Math.abs(z) === 3) blocks[`${x},64,${z}`] = 'oak_planks'
  assert.equal(castingSpot(fakeBot({ ground: 'stone', blocks })), null)
})

test('makes obsidian: scoop lava, pour it ahead, water in front of it, take the water back, mine it', async () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '10,63,10': 'lava' }, items: { bucket: 1, water_bucket: 1, diamond_pickaxe: 1 } })
  assert.equal(await castObsidian(bot), true)
  const have = Object.fromEntries(bot.inventory.items().map((i) => [i.name, i.count]))
  assert.deepEqual(have, { bucket: 1, water_bucket: 1, diamond_pickaxe: 1, obsidian: 1 }, 'both buckets back, and one obsidian')
  assert.equal(bot.nameAt(new Vec3(10, 63, 10)), 'air', 'the lava came from the pool')
  assert.ok(![...bot.world.values()].includes('water'), 'no water left lying about')
})

test("skips lava it couldn't scoop up, and tries other lava", async () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '10,63,10': 'lava', '-12,63,4': 'lava' }, items: { bucket: 1, water_bucket: 1, diamond_pickaxe: 1 } })
  const scoop = bot.activateItem
  bot.activateItem = () => { if (!(bot.held === 'bucket' && bot.looking.floored().x === -12)) scoop() } // the nearer pool is out of reach
  const skip = new Set()
  await assert.rejects(castObsidian(bot, { skip }), /couldn't scoop up the lava/)
  assert.equal(await castObsidian(bot, { skip }), true)
  assert.equal(bot.nameAt(new Vec3(10, 63, 10)), 'air', 'used the other pool')
})

test("won't make obsidian with lava close by (the water it pours pushes it back, into the lava)", () => {
  assert.equal(castingSpot(fakeBot({ ground: 'stone', blocks: { '-2,64,0': 'lava' } })), null)
  assert.ok(castingSpot(fakeBot({ ground: 'stone', blocks: { '-9,64,0': 'lava' } })), 'far enough off')
})

test("fills a bucket from water open to the sky, not water under the ground it can't reach", () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '2,62,0': 'water', '4,63,0': 'water' } }) // the first is buried
  assert.deepEqual(findStillWater(bot).position, new Vec3(4, 63, 0))
  assert.equal(findStillWater(bot, 48, new Set(['(4, 63, 0)'])), null, 'and skips water that already failed')
})

test('makes obsidian from lava in sight rather than walking off to natural obsidian, unless that is right here', () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '10,63,10': 'lava' }, items: { bucket: 1, water_bucket: 1 } })
  const natural = (x) => ({ position: new Vec3(x, 64, 0) })
  assert.equal(castRatherThanMine(bot, natural(20)), true, 'natural obsidian 20 blocks off: make it instead')
  assert.equal(castRatherThanMine(bot, null), true)
  assert.equal(castRatherThanMine(bot, natural(3)), false, 'right here: just mine it')
  const noBuckets = fakeBot({ ground: 'stone', blocks: { '10,63,10': 'lava' } })
  assert.equal(castRatherThanMine(noBuckets, natural(20)), false, 'without both buckets, natural it is')
})

test('scoops lava it can get at: by the bank of its pool, not lava behind a wall or under a ceiling', async () => {
  const { findLavaToScoop } = await import('../src/skills/obsidian.js')
  // Closest lava, (3, 63, 0), has stone over it; the next, (6, 63, 0), is out
  // in the open with stone ground beside it.
  const bot = fakeBot({ ground: 'stone', blocks: { '3,63,0': 'lava', '3,64,0': 'stone', '6,63,0': 'lava' } })
  const found = findLavaToScoop(bot)
  assert.deepEqual(found.lava.position, new Vec3(6, 63, 0))
  assert.equal(bot.blockAt(found.stand.offset(0, -1, 0)).name, 'stone', 'standing on the bank')
  assert.equal(found.stand.y, 64)
})

test('obsidian over lava: water on top first, mine it, take the water back', async () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '2,63,0': 'obsidian', '2,62,0': 'lava' }, items: { water_bucket: 1, diamond_pickaxe: 1 } })
  const block = bot.blockAt(new Vec3(2, 63, 0))
  assert.equal(lavaOnlyBelow(bot, block.position), true)
  const poured = []
  const use = bot.activateItem
  bot.activateItem = () => { poured.push(`${bot.held} at ${bot.looking.floored()}`); use() }
  assert.equal(await mineObsidianOverLava(bot, block), true)
  assert.equal(poured[0], 'water_bucket at (2, 64, 0)', 'water on top of it before digging')
  const have = Object.fromEntries(bot.inventory.items().map((i) => [i.name, i.count]))
  assert.equal(have.obsidian, 1)
  assert.equal(have.water_bucket, 1, 'and the water back')
})

test('obsidian with lava beside it is still left alone (the lava would pour in)', () => {
  const bot = fakeBot({ ground: 'stone', blocks: { '2,63,0': 'obsidian', '2,62,0': 'lava', '3,63,0': 'lava' } })
  assert.equal(lavaOnlyBelow(bot, new Vec3(2, 63, 0)), false)
})
