// Coming over to a player: what counts as "there", and saying why not.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { GoalBeside, comeTo } from '../src/skills/players.js'

const BIG = 256 // what comeTo pretends to carry, to see how many blocks a route takes
const placing = (n) => Array.from({ length: n }, () => ({ toPlace: [{ x: 0 }] })) // a route that puts down n blocks

test('beside a player means close by and level with them (or a block up)', () => {
  const goal = new GoalBeside(new Vec3(0.5, -50, 0.5)) // e.g. on top of a pillar
  assert.equal(goal.isEnd(new Vec3(2, -50, 0)), true, 'level, two blocks away')
  assert.equal(goal.isEnd(new Vec3(1, -49, 0)), true, 'a block higher')
  assert.equal(goal.isEnd(new Vec3(1, -52, 0)), false, 'two blocks under them is not there yet')
  assert.equal(goal.isEnd(new Vec3(3, -50, 0)), false, 'too far to the side')
})

/**
 * @param goto - what the fake pathfinder does when asked to go somewhere
 * @param plan - what it works out, given how many blocks it may use
 */
function fakeBot ({ me, them, goto, blocks = 0, inWater = false, world = () => 'air', plan = () => ({ status: 'success', path: [] }), items = [] }) {
  const bot = new EventEmitter()
  bot.entity = { position: me, onGround: !inWater, isInWater: inWater }
  bot.blockAt = (pos) => ({ name: world(pos) })
  bot.players = { Tester: { entity: { position: them } } }
  bot.trips = 0
  bot.plans = []
  bot.pathfinder = {
    goto: async (goal) => { bot.trips++; await goto(goal) },
    movements: { countScaffoldingItems: () => bot.blocks, emptyBlocks: new Set() },
    getPathFromTo: function * (movements, start, goal, { startMove }) {
      const usable = startMove?.remainingBlocks ?? bot.blocks
      bot.plans.push(usable)
      yield { result: plan(usable) }
    }
  }
  bot.blocks = blocks
  bot.inventory = { items: () => items.map((name) => ({ name, count: 1 })) }
  return bot
}

test('does not go anywhere when already next to the player', async () => {
  const bot = fakeBot({ me: new Vec3(1.5, 64, 0.5), them: new Vec3(0.5, 64, 0.5), goto: async () => {} })
  await comeTo(bot, 'Tester')
  assert.equal(bot.trips, 0)
})

test("doesn't claim to be there when the pathfinder gave up without moving", async () => {
  // The pathfinder resolves without moving when the best it can do is stay put.
  const bot = fakeBot({ me: new Vec3(10.5, 64, 0.5), them: new Vec3(0.5, 64, 0.5), blocks: 10, goto: async () => {} })
  await assert.rejects(comeTo(bot, 'Tester'), /can't find a way to you/)
})

test('says it needs a block when stuck in water', async () => {
  const noPath = Object.assign(new Error('No path to the goal!'), { name: 'NoPath' })
  const bot = fakeBot({ me: new Vec3(0.5, 61.3, 8.5), them: new Vec3(0.5, 63, 0.5), inWater: true, goto: async () => { throw noPath } })
  await assert.rejects(comeTo(bot, 'Tester'), /climb out of the water.*block/)
})

// Needs `need` blocks: no way with fewer.
const needs = (need) => (usable) => usable >= need ? { status: 'success', path: placing(need) } : { status: 'noPath', path: [] }

test("doesn't set off when there's no way at all, not even with blocks", async () => {
  const bot = fakeBot({ me: new Vec3(5.5, 64, 0.5), them: new Vec3(0.5, 64, 40.5), blocks: 10, plan: () => ({ status: 'noPath', path: [] }), goto: async () => {} })
  await assert.rejects(comeTo(bot, 'Tester'), /can't find a way to you/)
  assert.equal(bot.trips, 0, 'never moved (it used to jump into the water under a player out of reach)')
  assert.deepEqual(bot.plans, [10, BIG])
})

test('says how many blocks it takes to a player in the sky, when it has too few', async () => {
  const bot = fakeBot({ me: new Vec3(5.5, -60, 0.5), them: new Vec3(0.5, -30, 0.5), blocks: 3, plan: needs(30), goto: async () => {} })
  await assert.rejects(comeTo(bot, 'Tester'), /need 30 building blocks to get to you, and I have 3/)
  assert.equal(bot.trips, 0)
})

test('mines the blocks it is short of first (dirt by hand), then goes', async () => {
  const mined = []
  const them = new Vec3(0.5, -30, 0.5)
  const bot = fakeBot({
    me: new Vec3(5.5, -60, 0.5),
    them,
    blocks: 3,
    plan: needs(30),
    goto: async () => { bot.entity.position = new Vec3(1.5, -30, 0.5) }
  })
  const mine = async (bot_, gather, items, count) => { mined.push([items, count]); bot.blocks += count }
  const gather = { sources: new Map([['dirt', ['dirt']], ['cobblestone', ['stone']]]) }
  await comeTo(bot, 'Tester', { gather, mine })
  assert.deepEqual(mined, [[['dirt'], 29]], '27 short, and two spare')
  assert.equal(bot.trips, 1)
})

test('with a pickaxe, mines stone for blocks too', async () => {
  const mined = []
  const bot = fakeBot({ me: new Vec3(5.5, -60, 0.5), them: new Vec3(0.5, -30, 0.5), plan: needs(5), items: ['stone_pickaxe'], goto: async () => { bot.entity.position = new Vec3(1.5, -30, 0.5) } })
  const gather = { sources: new Map([['dirt', ['dirt']], ['cobblestone', ['stone']], ['cobbled_deepslate', ['deepslate']]]) }
  await comeTo(bot, 'Tester', { gather, mine: async (b, g, items, count) => { mined.push(items); bot.blocks += count } })
  assert.deepEqual(mined, [['dirt', 'cobblestone', 'cobbled_deepslate']])
})

test("in the water and short of blocks, says so (there's nothing to mine while swimming)", async () => {
  const bot = fakeBot({ me: new Vec3(0.5, 61.3, 8.5), them: new Vec3(0.5, 63, 0.5), inWater: true, plan: needs(1), goto: async () => {} })
  await assert.rejects(comeTo(bot, 'Tester', { gather: { sources: new Map() } }), /need 1 building block to get out of the water/)
})

test('goes again if the player walked off while it was on the way', async () => {
  const them = new Vec3(0.5, 64, 0.5)
  const bot = fakeBot({
    me: new Vec3(20.5, 64, 0.5),
    them,
    goto: async (goal) => {
      bot.entity.position = new Vec3(goal.x + 1.5, goal.y, goal.z + 0.5) // arrive next to where they were...
      if (bot.trips === 1) them.x = -10.5 // ...but they've moved on
    }
  })
  await comeTo(bot, 'Tester')
  assert.equal(bot.trips, 2)
})

test('passes on being stopped', async () => {
  const stopped = Object.assign(new Error('Path was stopped'), { name: 'PathStopped' })
  const bot = fakeBot({ me: new Vec3(10.5, 64, 0.5), them: new Vec3(0.5, 64, 0.5), goto: async () => { throw stopped } })
  await assert.rejects(comeTo(bot, 'Tester'), /Path was stopped/)
})

test('swims to the surface above a player who is under water', async () => {
  const lake = (pos) => (pos.y <= 62 ? 'water' : 'air') // surface block at y = 62
  const goals = []
  const bot = fakeBot({
    me: new Vec3(12.5, 62.3, 0.5),
    them: new Vec3(0.5, 57.2, 0.5), // diving, five blocks down
    inWater: true,
    world: lake,
    goto: async (goal) => {
      goals.push(goal)
      bot.entity.position = new Vec3(goal.x + 2.5, 62.6, goal.z + 0.5)
    }
  })
  await comeTo(bot, 'Tester')
  assert.equal(bot.trips, 1, 'one trip, and that counts as there')
  assert.equal(goals[0].y, 62, 'aims for the surface, not down where they are')
})
