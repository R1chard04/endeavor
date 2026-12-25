// Finding the blaze spawner, with a fake bot. The state file goes to a temp folder.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { findBlazeSpawner, leaveSpawner } = await import('../src/nether/blaze.js')
const { scoutFor, startHeading } = await import('../src/nether/scout.js')
const { isLeftAlone } = await import('../src/skills/mobs.js')
const { rememberPlace, recallPlace } = await import('../src/nether/travel.js')
const registry = minecraftData(MC_VERSION)

const fakeBot = ({ blockAt = () => null, spawnerInSight = null } = {}) => ({
  registry,
  game: { dimension: 'the_nether' },
  entity: { position: new Vec3(0, 40, 0) },
  blockAt,
  findBlock: ({ matching }) => (spawnerInSight && [matching].flat().includes(registry.blocksByName.spawner.id) ? { position: spawnerInSight } : null)
})

test("goes back to the spawner it found before, even when it's out of sight (from under the fortress, say)", async () => {
  const bot = fakeBot()
  rememberPlace(bot, 'blaze spawner', new Vec3(-130, 69, -268))
  assert.deepEqual(await findBlazeSpawner(bot), new Vec3(-130, 69, -268))
})

test('one in sight comes first, and is remembered', async () => {
  const bot = fakeBot({ spawnerInSight: new Vec3(10, 70, 10) })
  assert.deepEqual(await findBlazeSpawner(bot), new Vec3(10, 70, 10))
  assert.deepEqual(recallPlace(bot, 'blaze spawner'), new Vec3(10, 70, 10))
})

test("forgets a remembered spawner that isn't there any more (and looks again)", async () => {
  const bot = fakeBot({ blockAt: (pos) => ({ name: 'air', position: pos }) })
  rememberPlace(bot, 'blaze spawner', new Vec3(5, 70, 5))
  // Nothing in sight to find: the search fails, but it has forgotten the old one.
  bot.pathfinder = { goto: async () => {}, setGoal () {} }
  await assert.rejects(findBlazeSpawner(bot, { }), /couldn't find Nether fortress: I can't get anywhere from here/, 'looked, and (stuck here) said so')
  assert.equal(recallPlace(bot, 'blaze spawner'), null)
})

const blaze = { id: 9, name: 'blaze', type: 'hostile' }

test('with its rods, it walks well away from the spawner, and leaves the blazes be until it is clear', async () => {
  const bot = fakeBot()
  bot.entity.position = new Vec3(3, 70, 0)
  rememberPlace(bot, 'blaze spawner', new Vec3(0, 70, 0))
  let whileLeaving = null
  let goal = null
  bot.pathfinder = {
    setGoal () {},
    goto: async (g) => { goal = g; whileLeaving = isLeftAlone(bot, blaze); bot.entity.position = new Vec3(40, 70, 0) }
  }
  await leaveSpawner(bot)
  assert.equal(whileLeaving, true)
  assert.equal(goal.isEnd(new Vec3(3, 70, 0)), false)
  assert.equal(goal.isEnd(new Vec3(40, 70, 0)), true)
  assert.equal(isLeftAlone(bot, blaze), false, 'clear of it: those still after us are fought')
  goal = null
  await leaveSpawner(bot)
  assert.equal(goal, null, 'nowhere near it: nothing to do')
})

test('interrupted on the way out (to take cover, say), it still leaves the blazes be when it carries on', async () => {
  const bot = fakeBot()
  bot.entity.position = new Vec3(3, 70, 0)
  rememberPlace(bot, 'blaze spawner', new Vec3(0, 70, 0))
  const stop = new AbortController()
  bot.pathfinder = {
    setGoal () {},
    goto: async () => { bot.entity.position = new Vec3(12, 70, 0); stop.abort(new Error('reflex')); throw new Error('stopped') }
  }
  await assert.rejects(leaveSpawner(bot, { signal: stop.signal }), /reflex/)
  assert.equal(isLeftAlone(bot, blaze), true)
})

test('scouting sets off away from the blazes, and an interrupted search carries on the same way', async () => {
  // (1 is +z, 2 is -x)
  assert.equal(startHeading(new Vec3(0, 70, 20), new Vec3(5, 70, 0)), 1)
  assert.equal(startHeading(new Vec3(-20, 70, 0), new Vec3(0, 70, 3)), 2)
  const bot = fakeBot()
  bot.entity.position = new Vec3(-10, 70, 0)
  const targets = []
  for (let i = 0; i < 6; i++) {
    const stop = new AbortController()
    bot.pathfinder = {
      setGoal () {},
      goto: async (g) => { targets.push(g.x - bot.entity.position.x); bot.entity.position = bot.entity.position.offset(-5, 0, 0); stop.abort(new Error('reflex')); throw new Error('stopped') }
    }
    await assert.rejects(scoutFor(bot, () => null, { signal: stop.signal, what: 'warped forest', awayFrom: new Vec3(0, 70, 0) }), /reflex/)
  }
  assert.deepEqual(targets, Array(6).fill(-48))
})

test('blocked while scouting, it tries all four ways before giving up', async () => {
  const bot = fakeBot()
  const ways = []
  bot.pathfinder = { setGoal () {}, goto: async (g) => { ways.push(`${Math.sign(g.x)},${Math.sign(g.z)}`); throw new Error('no path') } }
  bot.entity.position = new Vec3(0, 70, 0)
  await assert.rejects(scoutFor(bot, () => null, { what: 'a way out', awayFrom: new Vec3(-5, 70, 0) }), /can't get anywhere/)
  assert.deepEqual(ways.slice(0, 4), ['1,0', '0,1', '0,-1', '-1,0'])
  assert.equal(new Set(ways.slice(4)).size, 4)
})
