// Who's a threat, in the Nether especially: every mob's rule, gold armor and
// piglins, angry endermen and zombified piglin groups, not sweeping onto
// bystanders, ghasts and their fireballs. Fake bot, no server.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { alwaysHostile, isThreat, hurtBy, worthChasing, bystandersNear, chargingGhast, incomingFireball, wearingGold } from '../src/skills/mobs.js'
import { nearestHostile, attack } from '../src/skills/combat.js'
import { wearBestGear } from '../src/skills/equipment.js'
import { douse, waterWorks } from '../src/skills/buckets.js'
import { canCastObsidian } from '../src/skills/obsidian.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const SLOT = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 }

let nextId = 1
/** A mob at x (blocks east of the bot), with metadata flags by name. */
function mob (name, x, flags = {}, z = 0) {
  const keys = registry.entitiesByName[name].metadataKeys
  const metadata = []
  for (const [key, value] of Object.entries(flags)) metadata[keys.indexOf(key)] = value
  const type = registry.entitiesByName[name].type
  return { id: nextId++, name, type, position: new Vec3(x, 64, z), height: 1.9, isValid: true, metadata, velocity: new Vec3(0, 0, 0) }
}

function fakeBot ({ mobs = [], armor = {}, items = [], dimension = 'the_nether' } = {}) {
  const bot = new EventEmitter()
  const slots = {}
  for (const [slot, name] of Object.entries(armor)) slots[SLOT[slot]] = { name }
  Object.assign(bot, {
    registry,
    game: { dimension },
    entity: { position: new Vec3(0, 64, 0), height: 1.8 },
    entities: Object.fromEntries(mobs.map((m) => [m.id, m])),
    getEquipmentDestSlot: (slot) => SLOT[slot],
    inventory: { slots, items: () => items.map((name) => ({ name, count: 1, type: registry.itemsByName[name].id })) },
    nearestEntity (match) {
      return Object.values(bot.entities).filter((e) => match(e))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null
    }
  })
  return bot
}

test('always hostile in the Nether: blazes, ghasts, wither skeletons, magma cubes, hoglins, zoglins, piglin brutes', () => {
  for (const name of ['blaze', 'ghast', 'wither_skeleton', 'magma_cube', 'hoglin', 'zoglin', 'piglin_brute']) {
    assert.equal(alwaysHostile(mob(name, 5)), true, name)
  }
  for (const name of ['enderman', 'zombified_piglin', 'piglin', 'strider']) assert.equal(alwaysHostile(mob(name, 5)), false, name)
})

test('piglins leave you alone while you wear gold, and attack otherwise (babies never)', () => {
  const piglin = mob('piglin', 5)
  assert.equal(isThreat(fakeBot({ armor: { feet: 'iron_boots' } }), piglin), true, 'no gold: hostile')
  const golden = fakeBot({ armor: { feet: 'golden_boots', torso: 'iron_chestplate' } })
  assert.equal(wearingGold(golden), true)
  assert.equal(isThreat(golden, piglin), false, 'golden boots: neutral')
  assert.equal(isThreat(fakeBot(), mob('piglin', 5, { baby: true })), false, 'a baby piglin')
})

test('endermen: only once they scream (stared at, or hit)', () => {
  assert.equal(isThreat(fakeBot(), mob('enderman', 5)), false)
  assert.equal(isThreat(fakeBot(), mob('enderman', 5, { creepy: true })), true)
})

test('zombified piglins: one hits us, and its whole group turns, but not ones far off', () => {
  const hitter = mob('zombified_piglin', 3)
  const friend = mob('zombified_piglin', 8)
  const faraway = mob('zombified_piglin', 40)
  const bot = fakeBot({ mobs: [hitter, friend, faraway] })
  assert.equal(isThreat(bot, hitter), false, 'calm to start with')
  hurtBy(bot, hitter)
  assert.equal(isThreat(bot, hitter), true)
  assert.equal(isThreat(bot, friend), true, 'its group')
  assert.equal(isThreat(bot, faraway), false)
})

test('fights only what threatens us, and never chases ghasts', () => {
  const bot = fakeBot({ mobs: [mob('zombified_piglin', 2), mob('ghast', 6), mob('enderman', 3)] })
  assert.equal(nearestHostile(bot, 16), null)
  bot.entities[99] = Object.assign(mob('magma_cube', 7), { id: 99 })
  assert.equal(nearestHostile(bot, 16).name, 'magma_cube')
  assert.equal(worthChasing(mob('ghast', 6)), false)
})

test("won't start a fight with a calm neutral mob, unless told to (pearl hunting)", async () => {
  const enderman = mob('enderman', 2)
  const bot = fakeBot({ mobs: [enderman] })
  let hits = 0
  Object.assign(bot, {
    pathfinder: { setGoal () {} },
    lookAt: async () => {},
    attack: () => { hits++; enderman.isValid = false },
    activateItem () {},
    deactivateItem () {},
    blockAt: () => ({ name: 'air' })
  })
  bot.inventory.items = () => []
  assert.equal(await attack(bot, enderman, { swingEveryMs: 10 }), false)
  assert.equal(hits, 0)
  await attack(bot, enderman, { swingEveryMs: 10, provoke: true })
  assert.equal(hits, 1)
})

test("a calm zombified piglin by the target is a bystander: don't sweep onto it", () => {
  const target = mob('magma_cube', 2)
  const near = mob('zombified_piglin', 3.2)
  const angry = mob('zombified_piglin', 2.5, {}, 1)
  const bot = fakeBot({ mobs: [target, near, angry] })
  hurtBy(bot, angry)
  // hurtBy angered the whole group (both are within 16), so neither is a bystander now
  assert.deepEqual(bystandersNear(bot, target), [])
  const calmBot = fakeBot({ mobs: [target, near] })
  assert.deepEqual(bystandersNear(calmBot, target).map((e) => e.name), ['zombified_piglin'])
})

test('swings short of full strength (no sweep) with a bystander beside the target', async () => {
  let did
  const swingTimes = async (withBystander) => {
    did = []
    const target = mob('magma_cube', 2)
    const mobs = withBystander ? [target, mob('zombified_piglin', 3)] : [target]
    const bot = fakeBot({ mobs })
    const times = []
    Object.assign(bot, {
      pathfinder: { setGoal () {} },
      lookAt: async () => {},
      attack: () => { did.push('hit'); times.push(Date.now()); if (times.length >= 4) target.isValid = false },
      swingArm: () => did.push('air'),
      activateItem () {},
      deactivateItem () {},
      blockAt: () => ({ name: 'air' }),
      heldItem: { name: 'iron_sword' } // (only swords sweep)
    })
    bot.inventory.items = () => [{ name: 'iron_sword' }]
    await attack(bot, target, { swingEveryMs: 200, tickMs: 5 })
    const gaps = times.slice(1).map((t, i) => t - times[i])
    return gaps.reduce((a, b) => a + b, 0) / gaps.length
  }
  const full = await swingTimes(false)
  const short = await swingTimes(true)
  assert.ok(full >= 195, `full-strength swings every ${full.toFixed(0)}ms`)
  assert.ok(short < 180, `short swings every ${short.toFixed(0)}ms`)
  assert.equal(did[0], 'air', 'the first one, fully charged, is not at the target')
})

test('a ghast about to fire, and its fireball coming at us', () => {
  const ghast = mob('ghast', 20, { is_charging: true })
  const fireball = Object.assign(mob('ghast', 3), { name: 'fireball', velocity: new Vec3(-1, 0, 0) })
  const away = Object.assign(mob('ghast', 3), { name: 'fireball', velocity: new Vec3(1, 0, 0) })
  const small = Object.assign(mob('ghast', 3), { name: 'small_fireball', velocity: new Vec3(-1, 0, 0) })
  assert.equal(chargingGhast(fakeBot({ mobs: [ghast] })), ghast)
  assert.equal(chargingGhast(fakeBot({ mobs: [mob('ghast', 20)] })), null, 'not charging')
  assert.equal(incomingFireball(fakeBot({ mobs: [fireball] })), fireball)
  assert.equal(incomingFireball(fakeBot({ mobs: [away] })), null, 'flying away')
  assert.equal(incomingFireball(fakeBot({ mobs: [small] })), null, "a blaze's: the shield takes those")
})

test('wears golden boots in the Nether, iron ones back home', async () => {
  const equipped = []
  const dress = async (dimension) => {
    const bot = fakeBot({ dimension, armor: { feet: 'iron_boots' }, items: ['golden_boots', 'iron_boots'] })
    bot.equip = async (item, slot) => { equipped.push(`${item.name}@${slot}`); bot.inventory.slots[SLOT[slot]] = { name: item.name } }
    await wearBestGear(bot)
  }
  await dress('the_nether')
  assert.deepEqual(equipped, ['golden_boots@feet'])
  equipped.length = 0
  await dress('overworld')
  assert.deepEqual(equipped, [], 'iron boots stay on')
})

test('no water in the Nether: no pouring it, no making obsidian with it', async () => {
  const bot = fakeBot({ items: ['water_bucket', 'bucket'] })
  assert.equal(waterWorks(bot), false)
  assert.equal(await douse(bot), false)
  bot.findBlock = () => ({ position: new Vec3(3, 63, 0) })
  assert.equal(canCastObsidian(bot), false)
  assert.equal(waterWorks(fakeBot({ dimension: 'overworld' })), true)
})

test('a baby zombified piglin that has turned on us is a threat (it killed the bot, which never hit back)', () => {
  const bot = fakeBot()
  const baby = mob('zombified_piglin', 1, { baby: true })
  assert.equal(isThreat(bot, baby), false, 'left alone, it leaves us alone')
  bot.entities = { [baby.id]: baby }
  hurtBy(bot, baby)
  assert.equal(isThreat(bot, baby), true)
})
