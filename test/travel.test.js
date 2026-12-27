// Going through portals and finding the way home, with a fake bot. The state
// file goes to a temp folder, not the real .endeavor/.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { rememberPortal, rememberedPortal, findPortal, travelThroughPortal, goHome, rememberPlace, recallPlace } = await import('../src/nether/travel.js')
const { loadState } = await import('../src/state.js')
const registry = minecraftData(MC_VERSION)

/** A bot by a portal at (5, 64, 0); stepping into it takes it to `to`, arriving at (1, 70, 1). */
function fakeBot ({ dimension = 'overworld', portalInSight = true, to = 'the_nether' } = {}) {
  const bot = new EventEmitter()
  const ticker = setInterval(() => bot.emit('physicsTick'), 10).unref()
  Object.assign(bot, {
    registry,
    game: { dimension },
    entity: { position: new Vec3(0.5, 64, 0.5) },
    stop: () => clearInterval(ticker),
    findBlock: () => (portalInSight ? { position: new Vec3(5, 64, 0) } : null),
    blockAt: (pos) => ({ name: pos.y < 64 ? 'stone' : 'air', boundingBox: pos.y < 64 ? 'block' : 'empty', type: 0 }),
    pathfinder: {
      goto: async () => {},
      setGoal (goal) {
        if (goal && goal.x === 5) setTimeout(() => { bot.game.dimension = to; bot.entity.position = new Vec3(1.5, 70, 1.5) }, 30)
      }
    }
  })
  return bot
}

test('remembers the portal used in each dimension', () => {
  rememberPortal(fakeBot({ dimension: 'overworld' }), new Vec3(5, 64, 0))
  rememberPortal(fakeBot({ dimension: 'the_nether' }), new Vec3(1, 70, 1))
  assert.deepEqual(rememberedPortal(fakeBot({ dimension: 'overworld' })), new Vec3(5, 64, 0))
  assert.deepEqual(rememberedPortal(fakeBot({ dimension: 'the_nether' })), new Vec3(1, 70, 1))
  assert.deepEqual(loadState().portals.the_nether, { x: 1, y: 70, z: 1 }, 'kept in the state file, for after a restart')
})

test("finds the way home from memory when no portal's in sight", () => {
  rememberPortal(fakeBot({ dimension: 'the_nether' }), new Vec3(40, 70, -8))
  assert.deepEqual(findPortal(fakeBot({ dimension: 'the_nether', portalInSight: false })), new Vec3(40, 70, -8))
  assert.deepEqual(findPortal(fakeBot({ dimension: 'the_nether' })), new Vec3(5, 64, 0), 'one in sight comes first')
})

test('goes for the bottom of the portal, not the top block it sees first from above', () => {
  const bot = fakeBot()
  const portal = registry.blocksByName.nether_portal.id
  bot.findBlock = () => ({ position: new Vec3(5, 66, 0) })
  bot.blockAt = (p) => (p.x === 5 && p.z === 0 && p.y >= 64 && p.y <= 66 ? { type: portal, name: 'nether_portal' } : { type: 0, name: 'air' })
  assert.deepEqual(findPortal(bot), new Vec3(5, 64, 0))
  bot.stop()
})

test('a portal far off: walks most of the way in stretches, then through it', async () => {
  rememberPortal(fakeBot({ dimension: 'the_nether' }), new Vec3(5, 64, 0))
  const bot = fakeBot({ dimension: 'the_nether', to: 'overworld' })
  bot.entity.position = new Vec3(293.5, 64, 0.5)
  bot.inventory = { items: () => [{ name: 'netherrack', count: 64 }] }
  bot.findBlocks = () => []
  bot.findBlock = () => (bot.entity.position.x < 60 ? { position: new Vec3(5, 64, 0) } : null)
  const steps = []
  bot.pathfinder.goto = async (goal) => {
    const x = goal.x + (goal.left ?? goal.range ?? 1)
    steps.push(bot.entity.position.x - x)
    bot.entity.position = new Vec3(x, 64, 0.5)
  }
  const lines = []
  try {
    await goHome(bot, { log: (l) => lines.push(l) })
    assert.equal(bot.game.dimension, 'overworld')
    assert.ok(steps.length >= 9 && steps.every((s) => s <= 34), `steps of ${steps.map(Math.round)}`)
    assert.ok(lines.some((l) => l.startsWith('Going to the portal at (5, 64, 0), 289 blocks to the west')), lines.join('\n'))
  } finally {
    bot.stop()
  }
})

test('walks into the portal, arrives on the other side, and remembers both ends', async () => {
  const bot = fakeBot()
  try {
    assert.equal(await travelThroughPortal(bot), 'the_nether')
    assert.deepEqual(rememberedPortal(bot), new Vec3(1, 70, 1), 'where it came out')
    assert.deepEqual(loadState().portals.overworld, { x: 5, y: 64, z: 0 }, 'and where it went in')
  } finally {
    bot.stop()
  }
})

test("says so if the portal doesn't take it anywhere", async () => {
  const bot = fakeBot()
  bot.pathfinder.setGoal = () => {} // never arrives
  try {
    await assert.rejects(travelThroughPortal(bot, { timeLimit: 200 }), /didn't take me anywhere/)
  } finally {
    bot.stop()
  }
})

test('home is only from the Nether', async () => {
  const end = fakeBot({ dimension: 'the_end' })
  try {
    await assert.rejects(goHome(end), /way home from the_end/)
  } finally {
    end.stop()
  }
  const home = fakeBot({ dimension: 'overworld' })
  await goHome(home) // already home: nothing to do
  home.stop()
})

test('remembers places by dimension (a spawner found before, to go back to)', () => {
  rememberPlace(fakeBot({ dimension: 'the_nether' }), 'blaze spawner', new Vec3(181, 76, 18))
  assert.deepEqual(recallPlace(fakeBot({ dimension: 'the_nether' }), 'blaze spawner'), new Vec3(181, 76, 18))
  assert.equal(recallPlace(fakeBot({ dimension: 'overworld' }), 'blaze spawner'), null)
  assert.ok(loadState().portals, 'portals kept alongside')
})
