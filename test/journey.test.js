// Long walks: a stretch at a time, going round what's in the way, picking up
// where it left off, and saying where it is and where it's going.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'
import { journeyTo, onTheWayTo, detour, GoalCloser } from '../src/skills/journey.js'
import { whereTo, at } from '../src/util.js'

const registry = minecraftData(MC_VERSION)

/** A bot that goes straight to whatever goal it's given, unless `wall(from, to)` says there's no way. */
function walker ({ from = new Vec3(0.5, 64, 0.5), wall = () => false, dimension = 'overworld', items = [], findBlocks = () => [] } = {}) {
  const bot = { registry, game: { dimension }, entity: { position: from.clone() }, inventory: { items: () => items }, goals: [], findBlocks, blockAt: () => null }
  bot.pathfinder = {
    setGoal () {},
    goto: async (goal) => {
      const me = bot.entity.position
      const d = Math.hypot(goal.x - me.x, goal.z - me.z)
      const go = d - (goal instanceof GoalCloser ? goal.left : 0)
      const to = me.offset((goal.x - me.x) / d * go, 0, (goal.z - me.z) / d * go)
      bot.goals.push({ goal, to })
      if (wall(me, to)) throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' })
      bot.entity.position = to
    }
  }
  return bot
}

test('walks a long way one stretch at a time, saying where it is and where to', async () => {
  const bot = walker()
  const lines = []
  await journeyTo(bot, new Vec3(-288, 35, 0), { what: 'the portal', near: 16, log: (l) => lines.push(l) })
  assert.ok(Math.abs(bot.entity.position.x + 272) < 1.5, `16 blocks short of it: at ${bot.entity.position}`)
  assert.equal(bot.goals.length, 9, 'about 32 blocks each, and no detours')
  assert.equal(lines[0], 'Going to the portal at (-288, 35, 0), 289 blocks to the west, 29 down')
  assert.equal(lines[1], "On my way to the portal at (-288, 35, 0): I'm at (0, 64, 0), it's 289 blocks to the west, 29 down")
  assert.equal(onTheWayTo(bot), null, 'there')
})

test("does nothing when it's already close", async () => {
  const bot = walker()
  await journeyTo(bot, new Vec3(10, 100, 5), { near: 16 })
  assert.equal(bot.goals.length, 0)
})

test("goes round what's in the way, further to the side each time", async () => {
  // A lava lake across the way at x = 50, open from z = 20 on.
  const bot = walker({ wall: (a, b) => a.x < 50 && b.x >= 50 && b.z < 20 })
  const lines = []
  await journeyTo(bot, new Vec3(200, 64, 0), { near: 16, log: (l) => lines.push(l) })
  assert.ok(bot.entity.position.distanceTo(new Vec3(200, 64, 0)) < 17)
  assert.ok(lines.some((l) => /^No way straight on from \(33, 64, 0\): going round by/.test(l)), lines.join('\n'))
})

test('gives up when every way round is blocked, saying where it got stuck', async () => {
  const bot = walker({ wall: (a, b) => b.x >= 50 })
  await assert.rejects(journeyTo(bot, new Vec3(200, 64, 0), { what: 'the blaze spawner' }),
    /I can't find a way to the blaze spawner \(I'm at \(\d+, 64, -?\d+\), and it's \d+ blocks to the/)
})

test('carries on with the way round after an interruption', async () => {
  const to = new Vec3(200, 64, 0)
  const stop = new AbortController()
  const bot = walker({ wall: (a, b) => b.x >= 50 })
  const goto = bot.pathfinder.goto
  let detours = 0
  bot.pathfinder.goto = async (goal, opts) => {
    if (!(goal instanceof GoalCloser) && ++detours === 1) stop.abort(new Error('a blaze')) // interrupted on its first way round
    return goto(goal, opts)
  }
  const said = []
  await assert.rejects(journeyTo(bot, to, { signal: stop.signal, say: (l) => said.push(l) }), /a blaze/)
  const first = bot.goals.at(-1).goal
  await assert.rejects(journeyTo(bot, to, { say: (l) => said.push(l) }), /can't find a way/)
  const second = bot.goals.find((g) => !(g.goal instanceof GoalCloser) && g.goal !== first).goal
  assert.ok(Math.sign(second.z) !== Math.sign(first.z), 'the other side next, not the same one again')
  assert.equal(said.length, 1, 'and says where it is off to only once')
})

test('out of blocks on a bridge: back to solid ground for more, then on', async () => {
  // Netherrack up to x = 10 and from x = 100 on; a lava sea between them, one block of ours per step across.
  const ground = (x) => x <= 10 || x >= 100
  let blocks = 40
  const bot = walker({ dimension: 'the_nether' })
  bot.inventory.items = () => [{ name: 'iron_pickaxe', count: 1 }, ...(blocks > 0 ? [{ name: 'netherrack', count: blocks }] : [])]
  bot.blockAt = (p) => ({ name: p.y < 64 && ground(p.x) ? 'netherrack' : 'air', boundingBox: p.y < 64 && ground(p.x) ? 'block' : 'empty', type: 1, position: p })
  bot.findBlocks = ({ count }) => Array.from({ length: count }, (_, i) => new Vec3(i, 60, 0))
  const dug = []
  bot.collectBlock = { collect: async (found) => { dug.push(Math.round(bot.entity.position.x)); blocks += found.length } }
  const scaffolding = [1, 2]
  bot.pathfinder.movements = { safeToBreak: () => true, scafoldingBlocks: scaffolding }
  let bridged = 10
  bot.pathfinder.goto = async (goal) => {
    const me = bot.entity.position
    if (goal.constructor.name === 'GoalSolidGround') {
      assert.deepEqual(bot.pathfinder.movements.scafoldingBlocks, [], 'without building')
      bot.entity.position = new Vec3(10, 64, 0)
      return
    }
    const to = goal instanceof GoalCloser ? goal.x - goal.left : me.x
    let x = me.x
    while (x < to) {
      const next = Math.min(to, x + 1)
      if (!ground(next) && next > bridged) {
        if (blocks === 0) break
        blocks--
        bridged = next
      }
      x = next
    }
    bot.entity.position = new Vec3(x, 64, 0)
  }
  const lines = []
  await journeyTo(bot, new Vec3(140, 64, 0), { log: (l) => lines.push(l) })
  assert.ok(bot.entity.position.x >= 123, `at ${bot.entity.position}`)
  assert.ok(lines.some((l) => /Out of blocks to build with at .*: back to solid ground for 128 more/.test(l)), lines.join('\n'))
  assert.ok(dug.every(ground), `dug at ${dug}`)
  assert.equal(bot.pathfinder.movements.scafoldingBlocks, scaffolding, 'and can build again')
})

test('stocks up on blocks before a long trip through the Nether', async () => {
  let blocks = 40
  const bot = walker({ dimension: 'the_nether' })
  bot.inventory.items = () => [{ name: 'netherrack', count: blocks }]
  bot.blockAt = (p) => ({ name: p.y < 64 ? 'netherrack' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', type: 1, position: p })
  bot.findBlocks = ({ count }) => Array.from({ length: count }, (_, i) => new Vec3(i, 60, 0))
  bot.collectBlock = { collect: async (found) => { blocks += found.length } }
  bot.pathfinder.movements = { safeToBreak: () => true }
  await journeyTo(bot, new Vec3(100, 64, 0))
  assert.equal(blocks, 40, 'enough for a short one')
  await journeyTo(bot, new Vec3(-200, 64, 0))
  assert.equal(blocks, 128)
})

test('tells where it is headed while on the way', async () => {
  const bot = walker()
  let during
  const goto = bot.pathfinder.goto
  bot.pathfinder.goto = async (goal, opts) => { during ??= onTheWayTo(bot); return goto(goal, opts) }
  await journeyTo(bot, new Vec3(0, 64, 100), { what: 'the portal' })
  assert.deepEqual(during, { what: 'the portal', to: new Vec3(0, 64, 100), left: 100 })
})

test('ways round alternate sides and get longer', () => {
  const from = new Vec3(0, 64, 0)
  const to = new Vec3(100, 64, 0)
  assert.deepEqual([0, 1, 2].map((n) => detour(from, to, n)), [new Vec3(0, 64, 32), new Vec3(0, 64, -64), new Vec3(0, 64, 96)])
})

test('says which way things are, by the compass', () => {
  const me = new Vec3(192.5, 37, 8.5)
  assert.equal(whereTo(me, new Vec3(-130, 69, -268)), '425 blocks to the north-west, 32 up')
  assert.equal(whereTo(me, me.offset(0, 0, 10)), '10 blocks to the south')
  assert.equal(whereTo(me, me.offset(1, -3, 0)), '1 block to the east, 3 down')
  assert.equal(whereTo(me, me.offset(0, 5, 0)), '5 up')
  assert.equal(whereTo(me, me), 'right here')
  assert.equal(at(new Vec3(-0.5, 64.2, 3.9)), '(-1, 64, 3)')
})

test("never digs away the ledge it's standing on to get blocks", async () => {
  const { stockUpBlocks } = await import('../src/skills/cover.js')
  // A netherrack ledge two thick over a lava sea, with a netherrack wall beside it.
  const solid = (p) => (p.y < 64 && p.y >= 62) || (p.x === 5 && p.y >= 64 && p.y < 67)
  const spots = [new Vec3(0, 63, 0), new Vec3(1, 63, 0), new Vec3(5, 64, 0), new Vec3(5, 65, 0)]
  const bot = {
    registry,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [] },
    findBlocks: () => spots,
    blockAt: (p) => ({ name: solid(p) ? 'netherrack' : 'lava', boundingBox: solid(p) ? 'block' : 'empty', position: p }),
    pathfinder: { movements: { safeToBreak: () => true } },
    collectBlock: { collect: async (blocks) => { bot.dug = blocks.map((b) => b.position) } }
  }
  await stockUpBlocks(bot, 20)
  assert.deepEqual(bot.dug, [new Vec3(5, 64, 0), new Vec3(5, 65, 0)], 'the wall, not the ledge')
})
