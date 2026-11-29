// Fixes for library problems: digging times once the block data is fixed,
// and picking a tool when there is none that can do the job.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { EventEmitter } from 'node:events'
import toolPlugin from 'mineflayer-tool'
import { fixRegistry, fixToolPlugin } from '../src/fixes.js'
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
