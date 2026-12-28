// Pouring water out, and getting it back.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'
import { douse, fetchWater, hasWaterBucket, notePoured, waterLeft } from '../src/skills/buckets.js'
import { Reflexes } from '../src/survival/reflexes.js'

const registry = minecraftData(MC_VERSION)
const HERE = new Vec3(0.5, 64, 0.5)

/** On flat ground. Water poured here shows up `lag` ms later, like on a real server. */
function fakeBot ({ lag = 100, lava = null, dimension = 'overworld' } = {}) {
  const bot = Object.assign(new EventEmitter(), {
    registry,
    game: { dimension },
    health: 20,
    food: 20,
    oxygenLevel: 20,
    entity: { position: HERE.clone(), yaw: 0, height: 1.8, metadata: [0] },
    entities: {},
    nearestEntity: () => null,
    getEquipmentDestSlot: () => 45,
    water: null,
    bucket: 'water_bucket',
    inventory: { items: () => [{ name: bot.bucket, count: 1 }], slots: {}, emptySlotCount: () => 30 },
    pathfinder: { goto: async (goal) => { bot.entity.position = new Vec3(goal.x + 1.5, goal.y, goal.z + 0.5) } },
    equip: async () => {},
    look: async () => {},
    lookAt: async () => {},
    blockAt: (pos) => ({ position: pos, name: pos.y < 64 ? 'stone' : 'air', boundingBox: pos.y < 64 ? 'block' : 'empty' }),
    findBlock: ({ matching, maxDistance, point = bot.entity.position }) => {
      const found = matching === registry.blocksByName.water.id ? bot.water : lava
      return found && found.distanceTo(point) <= maxDistance ? { position: found } : null
    },
    activateItem: () => {
      if (bot.bucket === 'water_bucket') {
        const spot = bot.entity.position.floored()
        bot.bucket = 'bucket'
        setTimeout(() => { bot.water = spot }, lag)
      } else if (bot.water?.distanceTo(bot.entity.position) < 4.5) {
        bot.water = null
        bot.bucket = 'water_bucket'
      }
    }
  })
  const ticks = setInterval(() => bot.emit('physicsTick'), 10)
  ticks.unref()
  return bot
}

/** Some time after. */
const later = (t, ms) => t.mock.timers.enable({ apis: ['Date'], now: Date.now() + ms })

test("takes its water back up, though it doesn't see it at once (it looked too soon, and left it in the End)", async () => {
  const bot = fakeBot({ lag: 300 })
  await douse(bot, { done: () => bot.bucket === 'bucket' })
  assert.equal(hasWaterBucket(bot), true)
  assert.equal(bot.water, null)
})

test("no need for it any more by the time it has the bucket out: doesn't pour", async () => {
  const bot = fakeBot()
  assert.equal(await douse(bot, { done: () => true }), false)
  assert.equal(hasWaterBucket(bot), true)
})

test('called away before it could take its water back: goes back for it', async (t) => {
  const bot = fakeBot()
  notePoured(bot)
  bot.activateItem()
  await new Promise((resolve) => setTimeout(resolve, 150))
  bot.entity.position = new Vec3(12.5, 64, 0.5)
  const reflexes = new Reflexes(bot, { tasks: {}, log: () => {} })
  assert.equal(waterLeft(bot), null, 'not yet: whoever poured it is still at it')
  later(t, 4000)
  assert.equal(reflexes.mostUrgent()?.name, 'get my water back')
  assert.equal(await fetchWater(bot), true)
  assert.equal(hasWaterBucket(bot), true)
  assert.equal(reflexes.mostUrgent(), null)
})

test("leaves it where it holds lava off, in another dimension, or far away, and doesn't try for ever", async (t) => {
  const left = async (opts, change = () => {}) => {
    const bot = fakeBot(opts)
    notePoured(bot)
    bot.activateItem()
    await new Promise((resolve) => setTimeout(resolve, 150))
    change(bot)
    return bot
  }
  const byLava = await left({ lava: new Vec3(2, 64, 0) })
  const elsewhere = await left({}, (bot) => { bot.game.dimension = 'the_end' })
  const far = await left({}, (bot) => { bot.entity.position = new Vec3(60, 64, 0) })
  const stubborn = await left({}, (bot) => { bot.pathfinder.goto = async () => { throw new Error('No path') }; bot.entity.position = new Vec3(9.5, 64, 0.5) })
  later(t, 4000)
  assert.equal(waterLeft(byLava), null)
  assert.equal(waterLeft(elsewhere), null)
  assert.equal(waterLeft(far), null)
  let tries = 0
  while (waterLeft(stubborn) && tries < 10) { tries++; await fetchWater(stubborn).catch(() => {}) }
  assert.equal(tries, 3)
})
