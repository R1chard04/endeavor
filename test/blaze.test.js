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
const { findBlazeSpawner } = await import('../src/nether/blaze.js')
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
