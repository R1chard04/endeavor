// Digging times once the block data is fixed: the right pickaxe speeds up
// ores and obsidian, a pickaxe too weak to mine them doesn't.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { fixRegistry } from '../src/registry.js'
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
