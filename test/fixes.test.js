// Fixes for library problems: digging times once the block data is fixed,
// and picking a tool when there is none that can do the job.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { EventEmitter } from 'node:events'
import toolPlugin from 'mineflayer-tool'
import { Vec3 } from 'vec3'
import chunkLoader from 'prismarine-chunk'
import { fixRegistry, fixToolPlugin, fixBlockSearch, fixWallCollisions, fixHangingOverEdge, stepBack } from '../src/fixes.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
fixRegistry(registry)
const Block = blockLoader(registry)
const digTime = (block, tool) => Block.fromStateId(registry.blocksByName[block].defaultState, 0)
  .digTime(tool && registry.itemsByName[tool].id, false, false, false, [], {})

test('obsidian takes 9.4 seconds with a diamond pickaxe (it was 75)', () => {
  assert.equal(digTime('obsidian', 'diamond_pickaxe'), 9400)
})

test('a pickaxe too weak for it is no faster than bare hands, as in the game', () => {
  assert.equal(digTime('obsidian', 'iron_pickaxe'), digTime('obsidian', null))
  assert.equal(digTime('iron_ore', 'wooden_pickaxe'), digTime('iron_ore', null))
})

test('ores dig at pickaxe speed', () => {
  assert.equal(digTime('iron_ore', 'stone_pickaxe'), 1150)
  assert.equal(digTime('diamond_ore', 'iron_pickaxe'), 750)
  assert.equal(digTime('stone', 'iron_pickaxe'), 400, 'blocks that were right stay as they were')
})

test('asking for a tool that can mine a block, with none in the inventory, says so (it used to retry until it ran out of memory)', { timeout: 5000 }, async () => {
  const bot = new EventEmitter()
  bot.registry = registry
  bot.inventory = { items: () => [{ name: 'oak_planks', type: registry.itemsByName.oak_planks.id, count: 4 }], emptySlotCount: () => 30 }
  bot.heldItem = null
  bot.loadPlugin = () => {}
  toolPlugin.plugin(bot)
  fixToolPlugin(bot)
  const ironOre = Block.fromStateId(registry.blocksByName.iron_ore.defaultState, 0)
  // The collectblock plugin asks exactly this way.
  await assert.rejects(bot.tool.equipForBlock(ironOre, { requireHarvest: true, getFromChest: true, maxTools: 2 }), /harvestable tool/)
})

test('collecting checks for a tool that can mine the block first', async () => {
  const { canHarvest } = await import('../src/skills/collect.js')
  const ironOre = Block.fromStateId(registry.blocksByName.iron_ore.defaultState, 0)
  const holding = (...names) => ({ inventory: { items: () => names.map((n) => ({ name: n, type: registry.itemsByName[n].id })) } })
  assert.equal(canHarvest(holding('wooden_pickaxe'), ironOre), false)
  assert.equal(canHarvest(holding('stone_pickaxe'), ironOre), true)
  assert.equal(canHarvest(holding(), Block.fromStateId(registry.blocksByName.dirt.defaultState, 0)), true, 'dirt needs no tool')
})

test("a stop while the bot isn't going anywhere doesn't kill the next route (it used to: PathStopped before a step)", async () => {
  const { fixPathfinderStop } = await import('../src/fixes.js')
  const { EventEmitter } = await import('node:events')
  // Like mineflayer-pathfinder: stop() only sets a flag, which the next setGoal acts on.
  const bot = new EventEmitter()
  let stopPathing = false
  let moving = false
  bot.pathfinder = {
    setGoal (goal) {
      if (stopPathing) { stopPathing = false; bot.emit('path_stop'); return }
      moving = Boolean(goal)
    },
    stop () { stopPathing = true },
    isMoving: () => moving,
    isMining: () => false,
    isBuilding: () => false
  }
  fixPathfinderStop(bot)
  let stopped = 0
  bot.on('path_stop', () => stopped++)
  bot.pathfinder.stop() // idle: nothing to stop
  bot.pathfinder.setGoal({ to: 'the portal' })
  assert.equal(stopped, 0, 'the walk to the portal goes ahead')
  assert.equal(moving, true)
  bot.pathfinder.stop() // under way: this one counts
  bot.pathfinder.setGoal({ to: 'elsewhere' })
  assert.equal(stopped, 1)
})

test("pillaring up, it waits to have risen clear before putting the block where its feet were (the server refuses it otherwise)", async () => {
  const { fixTowerPlacement, inTheWay } = await import('../src/fixes.js')
  const { Vec3 } = await import('vec3')
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0.5, 64.2, 0.5), height: 1.8 } // just off the ground, after jumping from y = 64
  const placedAt = []
  bot.placeBlock = async (ref, face) => { placedAt.push(bot.entity.position.y) }
  fixTowerPlacement(bot)
  const rising = setInterval(() => { bot.entity.position = bot.entity.position.offset(0, 0.2, 0); bot.emit('physicsTick') }, 5)
  try {
    const dest = new Vec3(0, 64, 0)
    assert.equal(inTheWay(bot, dest), true)
    await bot.placeBlock({ position: new Vec3(0, 63, 0) }, new Vec3(0, 1, 0))
    assert.ok(placedAt[0] >= 65, `placed once clear, at y ${placedAt[0]}`)
  } finally {
    clearInterval(rising)
  }
})

test('a block well away from us goes down straight away', async () => {
  const { inTheWay } = await import('../src/fixes.js')
  const { Vec3 } = await import('vec3')
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 } }
  assert.equal(inTheWay(bot, new Vec3(1, 64, 0)), false, 'beside us')
  assert.equal(inTheWay(bot, new Vec3(0, 63, 0)), false, 'under us')
  assert.equal(inTheWay(bot, new Vec3(0, 65, 0)), true, 'at head height')
})

test('a route asked for in mid-air starts where it will land, not where it is', async () => {
  const { fixPathStartInAir, landingSpot } = await import('../src/fixes.js')
  const { Vec3 } = await import('vec3')
  let start = null
  const bot = {
    entity: { position: new Vec3(0.5, 66.3, 0.5), onGround: false }, // jumping, over the block at y 63
    blockAt: (p) => ({ boundingBox: p.y <= 63 ? 'block' : 'empty' }),
    pathfinder: { getPathFromTo (movements, from, goal, options) { start = options.startMove; return 'route' } }
  }
  assert.deepEqual(landingSpot(bot), new Vec3(0, 64, 0))
  fixPathStartInAir(bot)
  bot.pathfinder.getPathFromTo({ countScaffoldingItems: () => 10 }, bot.entity.position, {}, {})
  assert.equal(start.y, 64)
  bot.entity.onGround = true
  start = 'unset'
  bot.pathfinder.getPathFromTo({ countScaffoldingItems: () => 10 }, bot.entity.position, {}, {})
  assert.equal(start, undefined, 'on the ground: as before')
})

// Searching for blocks: three chunks by the origin, y 0-127.
function searchBot (blocks) {
  const Chunk = chunkLoader(registry)
  const columns = new Map()
  for (const cx of [-1, 0, 1]) columns.set(`${cx},0`, new Chunk({ minY: 0, worldHeight: 128 }))
  const bot = {
    registry,
    game: { minY: 0, height: 128 },
    entity: { position: new Vec3(8.5, 40, 8.5) },
    asked: [],
    world: { getColumn: (x, z) => columns.get(`${x},${z}`) },
    findBlocks: (options) => { bot.asked.push(options); return [] }
  }
  for (const [name, x, y, z] of blocks) {
    columns.get(`${x >> 4},${z >> 4}`).setBlockStateId(new Vec3(x & 15, y, z & 15), registry.blocksByName[name].defaultState)
  }
  fixBlockSearch(bot)
  return bot
}
const idOf = (name) => registry.blocksByName[name].id

test('searching for blocks: nearest first, within the distance, no more than asked for', () => {
  const bot = searchBot([['spawner', 8, 70, 8], ['spawner', -10, 40, 3], ['spawner', 9, 42, 8], ['netherrack', 8, 41, 8]])
  const find = (options) => bot.findBlocks({ matching: idOf('spawner'), ...options }).map(String)
  assert.deepEqual(find({ maxDistance: 64, count: 10 }), ['(9, 42, 8)', '(-10, 40, 3)', '(8, 70, 8)'])
  assert.deepEqual(find({ maxDistance: 64 }), ['(9, 42, 8)'])
  assert.deepEqual(find({ maxDistance: 64, count: 1.5 }), ['(9, 42, 8)', '(-10, 40, 3)'], 'a fraction too (that crashed it)')
  assert.deepEqual(find({ maxDistance: 20, count: 10 }), ['(9, 42, 8)', '(-10, 40, 3)'])
  assert.deepEqual(find({ maxDistance: 64, point: new Vec3(8, 80, 8) }), ['(8, 70, 8)'])
  assert.deepEqual(bot.findBlocks({ matching: [idOf('netherrack'), idOf('spawner')], maxDistance: 64, count: 2 }).map(String), ['(8, 41, 8)', '(9, 42, 8)'])
  assert.equal(bot.asked.length, 0)
})

test("searching for blocks doesn't go through parts of the world that are all something else", () => {
  const bot = searchBot([['spawner', 9, 42, 8]])
  let looked = 0
  const { sections } = bot.world.getColumn(1, 0)
  for (const section of sections) {
    const get = section.data.get.bind(section.data)
    section.data.get = (i) => { looked++; return get(i) }
  }
  assert.deepEqual(bot.findBlocks({ matching: idOf('warped_nylium'), maxDistance: 64 }), [])
  assert.equal(looked, 0)
})

test('searches with a function of their own still go to mineflayer', () => {
  const bot = searchBot([])
  bot.findBlocks({ matching: () => true })
  bot.findBlocks({ matching: idOf('spawner'), useExtraInfo: true })
  assert.equal(bot.asked.length, 2)
})

test("right up against a wall, it still counts as a wall (rounding put the bot a hair inside it, and it walked in)", async () => {
  const { createRequire } = await import('node:module')
  const AABB = createRequire(createRequire(import.meta.url).resolve('mineflayer'))('prismarine-physics/lib/aabb.js')
  const block = (x, y, z) => new AABB(x, y, z, x + 1, y + 1, z + 1)
  const bot = (x, y, z) => new AABB(x - 0.3, y, z - 0.3, x + 0.3, y + 1.8, z + 0.3)
  const wall = block(10, 99, 1)
  const against = bot(10.2, 99, 2 + 0.3) // where the physics itself puts it when it hits this wall
  assert.ok(against.minZ < 2, 'the rounding')
  assert.equal(wall.computeOffsetZ(against, -0.1), -0.1, 'before: straight into the wall')
  fixWallCollisions()
  assert.ok(Math.abs(wall.computeOffsetZ(against, -0.1)) < 1e-9, 'now it stops there')
  assert.equal(wall.computeOffsetZ(against, 0.1), 0.1, 'and can still walk away')
  assert.equal(block(9, 99, 1).computeOffsetX(against, -0.1), -0.1, 'and along it, without catching on the next block')
  assert.equal(block(10, 98, 2).computeOffsetY(against, -0.08), 0, 'the floor holds')
  assert.ok(Math.abs(wall.computeOffsetZ(bot(10.2, 99, 2.5), -0.5) + 0.2) < 1e-9, 'stops at the wall from further off')
})

// On the end of a bridge along x (blocks up to x = -135, at y = 63), over nothing.
function bridgeEnd (x, { y = 64, building = false, moving = false } = {}) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(x, y, -268.5), velocity: new Vec3(-0.03, -0.08, 0), onGround: true, isInWater: false }
  bot.blockAt = (p) => ({ boundingBox: p.y === 63 && p.x >= -135 && p.z === -269 ? 'block' : 'empty' })
  bot.pathfinder = { isBuilding: () => building, isMoving: () => moving }
  return bot
}

test('left leaning out over the end of a bridge, it steps back onto it (before the pathfinder centers it on thin air)', () => {
  const bot = bridgeEnd(-135.25)
  let seen = null
  bot.on('physicsTick', () => { seen = bot.entity.position.x }) // the pathfinder's own step, added first
  fixHangingOverEdge(bot)
  bot.emit('physicsTick')
  assert.equal(Math.floor(seen), -135, 'back over the block')
  assert.ok(Math.abs(seen + 135.25) <= 0.35, 'only a small step')
  assert.equal(bot.entity.velocity.x, 0)
})

test('it leans out as far as it needs while it puts a block down, and is left alone on solid ground and in the air', () => {
  const x = (bot) => { fixHangingOverEdge(bot); bot.emit('physicsTick'); return bot.entity.position.x }
  assert.equal(x(bridgeEnd(-135.25, { building: true })), -135.25)
  assert.equal(x(bridgeEnd(-135.25, { moving: true })), -135.25, 'walking off it, on its route: a step down')
  assert.equal(x(bridgeEnd(-134.9)), -134.9)
  const falling = bridgeEnd(-135.25)
  falling.entity.onGround = false
  assert.equal(x(falling), -135.25)
  assert.equal(stepBack(bridgeEnd(-140)), null, 'nothing near to step back to')
})

test('puts back the steps the pathfinder left out: a drop right beside us, for the step after it (it stood there for ever)', async () => {
  const { skippedSteps } = await import('../src/fixes.js')
  const from = new Vec3(-779.7, 6, 193.5)
  const [drop, up, on] = [new Vec3(-778.5, 3, 193.5), new Vec3(-777.5, 4, 192.5), new Vec3(-777.5, 4, 191.5)]
  assert.deepEqual(skippedSteps(from, [drop, up, on], up), [drop])
  assert.deepEqual(skippedSteps(from, [drop, up, on], drop), [], 'nothing left out')
  assert.deepEqual(skippedSteps(new Vec3(-777.4, 4, 193.2), [drop, up, on], up), [], 'past it already')
  assert.deepEqual(skippedSteps(new Vec3(-700, 6, 193.5), [drop, up, on], up), [], 'nowhere near the route: leave it be')
})
