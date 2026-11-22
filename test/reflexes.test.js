// When the survival reflexes step in, with a fake bot.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { Reflexes, retreatAt } from '../src/survival/reflexes.js'
import { isHissing, shieldFrom } from '../src/skills/combat.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)

const ON_FIRE = 0x01 // entity flag

function fakeBot ({ feet = 'air', burning = false, items = [], waterNearby = false, inWater = false, mobs = [], offHand = null } = {}) {
  const bot = new EventEmitter()
  bot.entity = { position: new Vec3(0.5, 64, 0.5), isInWater: inWater, isInLava: false, metadata: [burning ? ON_FIRE : 0] }
  bot.registry = registry
  bot.health = 20
  bot.food = 20
  bot.oxygenLevel = 20
  bot.nearestEntity = (match) => mobs.find(match) ?? null
  bot.getEquipmentDestSlot = () => 45
  bot.calls = []
  bot.pathfinder = { setGoal: () => {} }
  bot.clearControlStates = () => {}
  bot.lookAt = async (pos) => { bot.calls.push(`look at ${pos.x},${pos.z}`) }
  bot.activateItem = (offHand) => bot.calls.push(offHand ? 'raise shield' : 'use item')
  bot.deactivateItem = () => bot.calls.push('lower shield')
  bot.blockAt = (pos) => ({ name: pos.y === 64 ? feet : pos.y < 64 ? 'grass_block' : 'air', position: pos })
  bot.inventory = { items: () => items.map((name) => ({ name, count: 1 })), slots: { 45: offHand && { name: offHand } } }
  bot.findBlock = () => (waterNearby ? { position: new Vec3(5, 63, 5) } : null)
  return bot
}

const reflexes = (bot) => new Reflexes(bot, { tasks: {}, log: () => {} })

test('gets out of flames on the ground, bucket or not', () => {
  assert.equal(reflexes(fakeBot({ feet: 'fire', burning: true })).shouldPutOutFire(), true)
})

test('puts itself out with a water bucket when burning', () => {
  assert.equal(reflexes(fakeBot({ burning: true, items: ['water_bucket'] })).shouldPutOutFire(), true)
})

test('runs for water when burning with no bucket', () => {
  assert.equal(reflexes(fakeBot({ burning: true, waterNearby: true })).shouldPutOutFire(), true)
})

test('leaves it be when burning with no way to put it out (it goes out by itself)', () => {
  assert.equal(reflexes(fakeBot({ burning: true })).shouldPutOutFire(), false)
})

test('nothing to do once in the water', () => {
  assert.equal(reflexes(fakeBot({ burning: true, inWater: true, items: ['water_bucket'] })).shouldPutOutFire(), false)
})

test("doesn't keep interrupting the job if putting the fire out didn't work", () => {
  const r = reflexes(fakeBot({ burning: true, items: ['water_bucket'] }))
  r.fireTriedAt = Date.now()
  assert.equal(r.shouldPutOutFire(), false)
})

// Creeper metadata: swell_dir is 1 while it hisses, -1 otherwise.
const SWELL = registry.entitiesByName.creeper.metadataKeys.indexOf('swell_dir')
function creeper (x, hissing) {
  const metadata = []
  metadata[SWELL] = hissing ? 1 : -1
  return { name: 'creeper', type: 'hostile', position: new Vec3(x, 64, 0.5), height: 1.7, isValid: true, metadata }
}

test('tells a hissing creeper from a calm one', () => {
  const bot = fakeBot()
  assert.equal(isHissing(bot, creeper(3, true)), true)
  assert.equal(isHissing(bot, creeper(3, false)), false)
  assert.equal(isHissing(bot, { name: 'zombie', metadata: [] }), false)
})

test('a hissing creeper: shield up if we have one, run if not, even with a sword', () => {
  const shielded = fakeBot({ mobs: [creeper(3, true)], items: ['iron_sword'], offHand: 'shield' })
  assert.equal(reflexes(shielded).mostUrgent()?.name, 'shield from creeper')
  const armed = fakeBot({ mobs: [creeper(3, true)], items: ['iron_sword'] })
  assert.equal(reflexes(armed).mostUrgent()?.name, 'run from creeper')
})

test('a creeper that is not hissing yet is fought as usual when armed', () => {
  const bot = fakeBot({ mobs: [creeper(5, false)], items: ['iron_sword'] })
  assert.equal(reflexes(bot).mostUrgent()?.name, 'fight creeper')
})

test('holds the shield up facing the creeper until it blows up', async () => {
  const bot = fakeBot()
  const mob = creeper(3, true)
  setTimeout(() => { mob.isValid = false }, 120) // boom
  await shieldFrom(bot, mob)
  assert.equal(bot.calls[0], 'look at 3,0.5')
  assert.equal(bot.calls[1], 'raise shield')
  assert.equal(bot.calls.at(-1), 'lower shield')
  assert.equal(bot.calls.filter((c) => c === 'raise shield').length, 1)
})

test('backs off from archers sooner, unless it has a shield to face them with', () => {
  const skeleton = { name: 'skeleton' }
  assert.equal(retreatAt(fakeBot(), skeleton), 10)
  assert.equal(retreatAt(fakeBot({ offHand: 'shield' }), skeleton), 6)
  assert.equal(retreatAt(fakeBot(), { name: 'zombie' }), 6)
})
