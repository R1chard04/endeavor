// What the bot throws away when its inventory fills up. No server needed.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { junkToToss } from '../src/skills/inventory.js'

const stacks = (...pairs) => pairs.map(([name, count]) => ({ name, count }))

test('throws away stone it has no use for', () => {
  const toss = junkToToss(stacks(['granite', 25], ['diorite', 8], ['raw_iron', 8]))
  assert.deepEqual(toss, [{ name: 'granite', count: 25 }, { name: 'diorite', count: 8 }])
})

test('keeps a working supply of cobblestone and dirt, tosses the rest', () => {
  const toss = junkToToss(stacks(['cobblestone', 64], ['cobblestone', 28], ['dirt', 10]))
  assert.deepEqual(toss, [{ name: 'cobblestone', count: 28 }])
})

test('never throws away tools, food or ores', () => {
  const toss = junkToToss(stacks(['iron_pickaxe', 1], ['cooked_beef', 8], ['raw_iron', 30], ['coal', 12], ['torch', 9]))
  assert.deepEqual(toss, [])
})

test('keeps flint (for flint and steel), throws away cave clutter', () => {
  const toss = junkToToss([{ name: 'flint', count: 3 }, { name: 'moss_block', count: 13 }, { name: 'leaf_litter', count: 22 }])
  assert.deepEqual(toss.map((t) => t.name).sort(), ['leaf_litter', 'moss_block'])
})

test('throws away tools it has outgrown (with iron or better of the same kind), arrows and lapis', () => {
  const names = (items) => junkToToss(items.map((name) => ({ name, count: 1 }))).map((t) => t.name).sort()
  assert.deepEqual(names(['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'stone_sword', 'iron_sword', 'bone', 'lapis_lazuli']),
    ['bone', 'lapis_lazuli', 'stone_pickaxe', 'stone_sword', 'wooden_pickaxe'])
  assert.deepEqual(names(['wooden_pickaxe', 'stone_pickaxe', 'stone_axe']), [], 'nothing better yet: keep them')
})

test('throws junk away before the inventory is anywhere near full', async () => {
  const { needsTidying } = await import('../src/skills/inventory.js')
  const bot = (free) => ({ inventory: { emptySlotCount: () => free, items: () => [{ name: 'granite', count: 5 }] } })
  assert.equal(needsTidying(bot(10)), true, '10 slots free, and some granite: out it goes')
  assert.equal(needsTidying(bot(20)), false, 'plenty of room: no need yet')
  assert.equal(needsTidying(bot(6), { busy: true }), false, "but no stopping work for it (it did every 30 seconds, for one bit of tuff)")
  assert.equal(needsTidying(bot(1), { busy: true }), true, 'unless there is hardly any room left')
})

test('what it brought back from the Nether goes too, but not what it needs or builds with', () => {
  const toss = junkToToss(stacks(['soul_sand', 7], ['nether_brick_fence', 5], ['warped_roots', 9], ['warped_nylium', 2], ['nether_bricks', 87], ['blaze_rod', 7], ['ender_pearl', 12], ['string', 11], ['bow', 1]))
  assert.deepEqual(toss.map((t) => `${t.count} ${t.name}`), ['7 soul_sand', '5 nether_brick_fence', '9 warped_roots', '2 warped_nylium', '23 nether_bricks'])
})

test('throws junk behind it, back the way it came', async () => {
  const { tossJunk } = await import('../src/skills/inventory.js')
  const looks = []
  const bot = {
    entity: { yaw: 0 },
    registry: { itemsByName: { tuff: { id: 1 } } },
    inventory: { items: () => [{ name: 'tuff', count: 3 }] },
    look: async (yaw) => { looks.push(yaw) },
    toss: async () => {}
  }
  assert.equal(await tossJunk(bot, { behind: true }), 3)
  assert.equal(looks[0], Math.PI)
})

test('keeps netherrack to build with (up to a stack): in the Nether it is the blocks there are', async () => {
  const { junkToToss } = await import('../src/skills/inventory.js')
  assert.deepEqual(junkToToss([{ name: 'netherrack', count: 40 }]), [])
  assert.deepEqual(junkToToss([{ name: 'netherrack', count: 64 }, { name: 'netherrack', count: 20 }]), [{ name: 'netherrack', count: 20 }])
})
