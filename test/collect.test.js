// Which block to go for next when collecting, on a small fake world built
// from real Minecraft blocks, with the bot's real pathfinder rules.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { Vec3 } from 'vec3'
import { createMovements } from '../src/movement.js'
import { findNearest, hasOpenSide, collect } from '../src/skills/collect.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const Block = blockLoader(registry)

// Stone below y = 64, air above, plus `blocks`. The bot stands at (0, 64, 0).
function fakeBot (blocks) {
  const nameAt = (p) => blocks[`${p.x},${p.y},${p.z}`] ?? (p.y < 64 ? 'stone' : 'air')
  const bot = {
    registry,
    game: { minY: -64 },
    entity: { position: new Vec3(0.5, 64, 0.5), effects: {} },
    entities: {},
    inventory: { items: () => [], emptySlotCount: () => 10 },
    look: async () => {},
    toss: async () => {},
    blockAt (pos) {
      const p = pos.floored()
      const block = Block.fromStateId(registry.blocksByName[nameAt(p)].defaultState, 0)
      block.position = p
      return block
    },
    // Like mineflayer's: the nearest matching blocks first.
    findBlocks ({ matching, maxDistance, count }) {
      const ids = [matching].flat()
      const found = []
      const r = Math.min(maxDistance, 8)
      for (let x = -r; x <= r; x++) {
        for (let y = -r; y <= r; y++) {
          for (let z = -r; z <= r; z++) {
            const p = new Vec3(x, 64 + y, z)
            if (ids.includes(registry.blocksByName[nameAt(p)].id) && p.distanceTo(bot.entity.position.floored()) <= maxDistance) found.push(p)
          }
        }
      }
      found.sort((a, b) => a.distanceTo(bot.entity.position.floored()) - b.distanceTo(bot.entity.position.floored()))
      return found.slice(0, count)
    }
  }
  bot.pathfinder = { movements: createMovements(bot), bestHarvestTool: () => null }
  return bot
}

const gravel = [registry.blocksByName.gravel.id]

test('goes for the top of a gravel pile, not the gravel under it (it would fall)', () => {
  // A pile two high right next to us, and a single gravel a little further off.
  const bot = fakeBot({ '1,64,0': 'gravel', '1,65,0': 'gravel', '4,64,0': 'gravel' })
  const first = findNearest(bot, gravel)
  assert.deepEqual(first.position, new Vec3(1, 65, 0), 'the top one, though the bottom one is nearer')
})

test('skips gravel it may not break, rather than going for it and giving up at once', () => {
  // Only buried-under gravel nearby: nothing to go for.
  const bot = fakeBot({ '1,64,0': 'gravel', '1,65,0': 'sand' })
  assert.equal(findNearest(bot, gravel), null)
})

test('a block with something open beside it can be seen; one buried in stone has to be dug to', () => {
  const bot = fakeBot({ '3,60,0': 'iron_ore' })
  assert.equal(hasOpenSide(bot, new Vec3(3, 60, 0)), false, 'buried')
  assert.equal(hasOpenSide(bot, new Vec3(3, 63, 0)), true, 'top layer of the ground, open to the sky')
  assert.ok(findNearest(bot, [registry.blocksByName.iron_ore.id]), 'buried ore is still worth going for')
})

test('with the inventory full and nothing to throw away, says so instead of failing on every block in sight', async () => {
  const bot = fakeBot({ '1,64,0': 'oak_log' })
  bot.inventory.emptySlotCount = () => 0
  bot.inventory.items = () => [{ name: 'iron_pickaxe', count: 1 }]
  const gather = { sources: new Map([['oak_log', ['oak_log']]]), groups: new Map(), logs: ['oak_log'], depths: new Map() }
  await assert.rejects(collect(bot, gather, ['oak_log'], 1), /inventory is full/)
})

test("picking up drops gives up on one it can't get to (the collect plugin would wait for ever)", async () => {
  const { pickUpDrops } = await import('../src/skills/drops.js')
  const { Vec3 } = await import('vec3')
  let stopped = false
  const targets = new Set(['x'])
  const bot = {
    entities: { 1: { name: 'item', position: new Vec3(1, 64, 0) } },
    collectBlock: { collect: () => new Promise(() => {}), targets: { clear: () => targets.clear() } },
    pathfinder: { stop: () => { stopped = true } }
  }
  const started = Date.now()
  assert.equal(await pickUpDrops(bot, new Vec3(0, 64, 0), { timeLimit: 100 }), false)
  assert.ok(Date.now() - started < 2000)
  assert.ok(stopped && targets.size === 0, 'and the plugin stops')
})
