// Up to the surface for animals and trees, and exploring that gets somewhere.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'
import { groundAt, underground, wayUp, goUp, GoalUpTo } from '../src/skills/surface.js'
import { explore, nextLeg } from '../src/skills/explore.js'
import { hunt } from '../src/skills/hunt.js'

const registry = minecraftData(MC_VERSION)

/** Stone up to y = 69, air above; `at(x, y, z)` can name a block to be something else. */
function fakeBot ({ y = -46, dimension = 'overworld', at = () => null, noWay = () => false } = {}) {
  const bot = {
    registry,
    game: { dimension, minY: -64, height: 384 },
    entity: { position: new Vec3(0.5, y, 0.5) },
    inventory: { items: () => [], emptySlotCount: () => 20 },
    goals: [],
    nearestEntity: () => null,
    blockAt (pos) {
      const name = at(pos.x, pos.y, pos.z) ?? (pos.y < 70 ? 'stone' : 'air')
      return { name, position: pos, boundingBox: ['air', 'water', 'cave_air'].includes(name) ? 'empty' : 'block' }
    }
  }
  bot.pathfinder = {
    setGoal () {},
    stop () {},
    goto: async (goal) => {
      bot.goals.push(goal)
      if (noWay(goal)) throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' })
      const me = bot.entity.position
      if (!(goal instanceof GoalUpTo)) { bot.entity.position = new Vec3(goal.x + 0.5, me.y, goal.z + 0.5); return }
      const way = goal.to.minus(me)
      bot.entity.position = me.plus(way.scaled(Math.max(0, 1 - goal.left / way.norm())))
    }
  }
  return bot
}

test('knows a cave from the open air', () => {
  assert.equal(underground(fakeBot({ y: -46 })), true)
  assert.equal(underground(fakeBot({ y: 70 })), false, 'on the ground')
  assert.equal(underground(fakeBot({ y: 63 })), false, 'in a cellar: up is close by, and exploring gets it out')
  assert.equal(underground(fakeBot({ y: 70, at: (x, y) => (y >= 73 && y < 80 ? 'oak_leaves' : null) })), false, 'under a tree')
  assert.equal(underground(fakeBot({ y: 40, dimension: 'the_nether' })), false, 'not in the Nether')
  const ravine = (x, y) => (Math.abs(x) < 4 && y >= 30 ? 'air' : null)
  assert.equal(underground(fakeBot({ y: 30, at: ravine })), true, 'open sky above, but 40 blocks down')
  assert.equal(wayUp(fakeBot({ y: 30, at: ravine })).y, 70, 'and the way up is out of it, not further along the bottom')
})

test('the ground is what we could stand on: not a treetop, and water is no place to come up', () => {
  const bot = fakeBot({ at: (x, y) => (x === 3 && y >= 74 && y < 78 ? 'oak_leaves' : x === 5 && y >= 60 && y < 70 ? 'water' : null) })
  assert.deepEqual(groundAt(bot, 0, 0), { y: 70, dry: true })
  assert.deepEqual(groundAt(bot, 3, 0), { y: 70, dry: true })
  assert.equal(groundAt(bot, 5, 0).dry, false)
})

test('comes up on dry land, with no lake or lava pocket on the way', () => {
  const lake = (x, y) => (x > -9 && y >= 55 && y < 70 ? 'water' : null)
  assert.ok(wayUp(fakeBot({ at: lake })).x <= -10, 'past the shore')
  const pocket = (x, y) => (Math.abs(x) < 5 && y === 10 ? 'lava' : null)
  assert.ok(Math.abs(wayUp(fakeBot({ at: pocket })).x) >= 6, 'beside the lava')
  assert.deepEqual(wayUp(fakeBot()), new Vec3(0, 70, 0), 'else straight up')
})

test('climbs up a stretch at a time', async () => {
  const bot = fakeBot()
  const lines = []
  assert.equal(await goUp(bot, { what: 'sheep', log: (l) => lines.push(l) }), true)
  assert.ok(bot.entity.position.y > 68, `all the way: ${bot.entity.position}`)
  assert.ok(bot.goals.length >= 8, `${bot.goals.length} stretches`)
  assert.match(lines[0], /^No sheep down here at \(0, -46, 0\): up to the surface at \(0, 70, 0\)/)
  assert.equal(await goUp(bot), false, 'there already')
})

test('no way up here: tries another, and says so if there is none', async () => {
  const bot = fakeBot({ noWay: (goal) => goal.to.x === 0 && goal.to.z === 0 })
  assert.equal(await goUp(bot), true)
  assert.ok(Math.abs(bot.entity.position.x) + Math.abs(bot.entity.position.z) > 3)
  assert.equal(await goUp(fakeBot({ noWay: () => true })), false)
})

test('goes up before it looks for sheep (it dug about for them at y = -46)', async () => {
  const bot = fakeBot()
  await assert.rejects(hunt(bot, ['sheep'], ['white_wool'], 3), /couldn't find any sheep/)
  assert.ok(bot.goals[0] instanceof GoalUpTo)
  const first = bot.goals.findIndex((g) => !(g instanceof GoalUpTo))
  assert.equal(bot.goals.slice(first).some((g) => g instanceof GoalUpTo), false, 'then it explores up there')
  assert.equal(bot.goals.length - first, 6)
})

test('sheep up on the grass, 20 blocks over its cave: goes up there first; one in the cave with it is fair game', async () => {
  const seen = (y) => {
    const bot = fakeBot({ y: 45 })
    const sheep = { id: 1, name: 'sheep', position: new Vec3(5, y, 0), metadata: [] }
    let asked = 0
    bot.nearestEntity = (match) => { if (asked++ > 3) throw new Error('enough'); return match(sheep) ? sheep : null }
    return { bot, run: () => hunt(bot, ['sheep'], ['white_wool'], 1) }
  }
  const above = seen(70)
  await assert.rejects(above.run())
  assert.ok(above.bot.goals[0] instanceof GoalUpTo)
  const beside = seen(45)
  await assert.rejects(beside.run())
  assert.equal(beside.bot.goals.some((g) => g instanceof GoalUpTo), false)
})

test('a sheep it could not get to: one more try before it goes off exploring', async () => {
  const bot = fakeBot({ y: 70 })
  // (Out of reach under water: attack() turns it down at once.)
  const { blockAt } = bot
  bot.blockAt = (p) => (p.x > 3 && p.x < 8 ? { name: 'water', position: p, boundingBox: 'empty' } : blockAt(p))
  const sheep = { id: 1, name: 'sheep', position: new Vec3(5, 60, 0), height: 1.3, metadata: [] }
  const tries = []
  bot.nearestEntity = (match) => { if (!match(sheep)) return null; tries.push(bot.goals.length); return sheep }
  await assert.rejects(hunt(bot, ['sheep'], ['white_wool'], 1), /couldn't find any sheep/)
  assert.deepEqual(tries, [0, 0], 'twice, both before exploring')
})

test('stopped while exploring: carries on to the same spot afterwards', async () => {
  const bot = fakeBot({ y: 70 })
  const stop = new AbortController()
  const { goto } = bot.pathfinder
  bot.pathfinder.goto = async (goal) => { bot.goals.push(goal); bot.entity.position = new Vec3(5, 70, 5); stop.abort(new Error('eat')); throw new Error('stopped') }
  await assert.rejects(explore(bot, { signal: stop.signal }), /eat/)
  bot.pathfinder.goto = goto
  await explore(bot)
  assert.deepEqual([bot.goals[1].x, bot.goals[1].z], [bot.goals[0].x, bot.goals[0].z])
})

test('keeps going roughly the same way, so that it gets somewhere', async () => {
  for (let run = 0; run < 20; run++) {
    const bot = fakeBot({ y: 70 })
    await explore(bot)
    const first = bot.entity.position.clone()
    await explore(bot)
    assert.ok(Math.hypot(bot.entity.position.x, bot.entity.position.z) > Math.hypot(first.x, first.z) + 15)
  }
})

test('blocked: picks any other way next time', async () => {
  const bot = fakeBot({ y: 70, noWay: () => true })
  await explore(bot)
  const { leg } = nextLeg(bot, 48, () => 0.5)
  assert.deepEqual(leg, { x: -47, z: 1 }, 'half a turn from nothing, not from the way it was going')
})
