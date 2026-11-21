// Coming over to a player: what counts as "there", and saying why not.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { GoalBeside, comeTo } from '../src/skills/players.js'

test('beside a player means close by and level with them (or a block up)', () => {
  const goal = new GoalBeside(new Vec3(0.5, -50, 0.5)) // e.g. on top of a pillar
  assert.equal(goal.isEnd(new Vec3(2, -50, 0)), true, 'level, two blocks away')
  assert.equal(goal.isEnd(new Vec3(1, -49, 0)), true, 'a block higher')
  assert.equal(goal.isEnd(new Vec3(1, -52, 0)), false, 'two blocks under them is not there yet')
  assert.equal(goal.isEnd(new Vec3(3, -50, 0)), false, 'too far to the side')
})

/** @param goto - what the fake pathfinder does when asked to go somewhere */
function fakeBot ({ me, them, goto, blocks = 0, inWater = false, world = () => 'air' }) {
  const bot = new EventEmitter()
  bot.entity = { position: me, onGround: !inWater, isInWater: inWater }
  bot.blockAt = (pos) => ({ name: world(pos) })
  bot.players = { Tester: { entity: { position: them } } }
  bot.trips = 0
  bot.pathfinder = {
    goto: async (goal) => { bot.trips++; await goto(goal) },
    movements: { countScaffoldingItems: () => blocks }
  }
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

test('says it needs blocks to build up to a player in the sky', async () => {
  const timeout = Object.assign(new Error('Took to long to decide path to goal!'), { name: 'Timeout' })
  const bot = fakeBot({ me: new Vec3(5.5, -60, 0.5), them: new Vec3(0.5, -30, 0.5), goto: async () => { throw timeout } })
  await assert.rejects(comeTo(bot, 'Tester'), /need some blocks/)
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
