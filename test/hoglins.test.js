// Food in the Nether: hunting hoglins. Fake bot, no server.

import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { huntHoglins, hoglinNear } = await import('../src/nether/hoglins.js')
const { rememberPlace, rememberPortal } = await import('../src/nether/travel.js')
const registry = minecraftData(MC_VERSION)

beforeEach(() => rmSync(process.env.ENDEAVOR_STATE, { force: true }))

const hoglin = (id, x) => ({ id, name: 'hoglin', position: new Vec3(x, 64, 0), metadata: [], isValid: true })

function fakeBot (hoglins = []) {
  const items = [{ name: 'iron_sword', count: 1 }]
  const bot = {
    registry,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(0, 64, 0) },
    entities: Object.fromEntries(hoglins.map((h) => [h.id, h])),
    inventory: { items: () => items },
    on () {},
    removeListener () {},
    findBlock: () => null,
    walked: [],
    pathfinder: { setGoal () {}, goto: async (goal) => { bot.walked.push(goal.x) } },
    get: (name, count) => items.push({ name, count })
  }
  return bot
}

test('goes up to the nearest one first (from afar it only stood waiting for it), and tries another if it cannot get at it', async () => {
  const bot = fakeBot([hoglin(1, 25), hoglin(2, 30)])
  assert.equal(hoglinNear(bot).id, 1)
  const fought = []
  const fight = async (b, prey) => {
    fought.push(prey.id)
    if (prey.id === 1) return false
    bot.get('porkchop', 3)
    return true
  }
  await huntHoglins(bot, {}, {}, { fight })
  assert.deepEqual(fought, [1, 2])
  assert.deepEqual(bot.walked, [25, 30])
})

test('none about, and no crimson forest that it knows of, or home is nearer: says so', async () => {
  const bot = fakeBot()
  await assert.rejects(huntHoglins(bot, {}), /don't know of a crimson forest/)
  rememberPlace(bot, 'crimson forest', new Vec3(500, 64, 0))
  rememberPortal(bot, new Vec3(100, 64, 0))
  await assert.rejects(huntHoglins(bot, {}), /home is nearer/)
  assert.deepEqual(bot.walked, [])
})
