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
