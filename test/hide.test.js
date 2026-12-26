// Getting out of sight of mobs that shoot.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { blocked, inSightOf, hideFrom, GoalOutOfSight } from '../src/skills/hide.js'

const FULL = [[0, 0, 0, 1, 1, 1]]
const blaze = (x, y, z) => ({ name: 'blaze', position: new Vec3(x, y, z), height: 1.8, isValid: true })

/** Flat ground at y 63, a wall at x = 3 (`wall`: what it's made of) for z >= 0. */
function botAt (position, wall = { boundingBox: 'block', shapes: FULL }) {
  const bot = {
    entity: { position },
    blockAt: (p) => (p.y < 64 ? { boundingBox: 'block', shapes: FULL } : p.x === 3 && p.z >= 0 && p.y < 68 ? wall : { boundingBox: 'empty', shapes: [] }),
    pathfinder: {
      setGoal () {},
      goto: async (goal) => { // the nearest spot that will do
        for (let r = 0; r < 12; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
          const node = position.floored().offset(x, 0, z)
          if (node.x !== 3 && goal.isEnd(node)) { bot.entity.position = node.offset(0.5, 0, 0.5); return }
        }
        throw Object.assign(new Error('No path'), { name: 'NoPath' })
      }
    }
  }
  return bot
}

test('sees along a line until something solid is in the way', () => {
  const wall = (x) => x === 3
  assert.equal(blocked(wall, new Vec3(0.5, 65, 0.5), new Vec3(6.5, 65, 4.5)), true)
  assert.equal(blocked(wall, new Vec3(6.5, 65, 4.5), new Vec3(0.5, 65, 0.5)), true)
  assert.equal(blocked(wall, new Vec3(0.5, 65, 0.5), new Vec3(2.5, 69, -7.5)), false)
  assert.equal(blocked(() => true, new Vec3(0.2, 65, 0.5), new Vec3(0.8, 65.5, 0.5)), false, 'within one block')
})

test('a wall hides us from a blaze, a fence does not', () => {
  const us = new Vec3(0.5, 64, 2.5)
  assert.equal(inSightOf(botAt(us), blaze(8.5, 65, 2.5)), false)
  assert.equal(inSightOf(botAt(us, { boundingBox: 'block', shapes: [[0.375, 0, 0.375, 0.625, 1.5, 0.625]] }), blaze(8.5, 65, 2.5)), true)
  assert.equal(inSightOf(botAt(us), blaze(8.5, 65, -6.5)), true, 'past the end of the wall')
})

test('hides behind the wall, out of sight of all of them', async () => {
  const bot = botAt(new Vec3(0.5, 64, -3.5))
  const blazes = [blaze(8.5, 65, -3.5), blaze(8.5, 65, 2.5)]
  assert.equal(await hideFrom(bot, blazes), true)
  assert.ok(blazes.every((b) => !inSightOf(bot, b)), `at ${bot.entity.position}`)
})

test('stays put when none of them can see us, and says when there is nowhere to hide', async () => {
  const hidden = botAt(new Vec3(0.5, 64, 2.5))
  assert.equal(await hideFrom(hidden, [blaze(8.5, 65, 2.5)]), true)
  assert.deepEqual(hidden.entity.position, new Vec3(0.5, 64, 2.5))
  const open = botAt(new Vec3(0.5, 64, 2.5), { boundingBox: 'empty', shapes: [] })
  assert.equal(await hideFrom(open, [blaze(8.5, 65, 2.5)]), false)
})

test('a place to hide has to be out of sight of every one', () => {
  const bot = botAt(new Vec3(0.5, 64, 2.5))
  const goal = new GoalOutOfSight(bot, [blaze(8.5, 65, 2.5), blaze(-8.5, 65, 2.5)])
  assert.equal(goal.isEnd({ x: 0, y: 64, z: 2 }), false)
})
