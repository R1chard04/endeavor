// When the survival reflexes step in, with a fake bot.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { Reflexes, retreatAt } from '../src/survival/reflexes.js'
import { isHissing, shieldFrom } from '../src/skills/combat.js'
import { leaveAlone } from '../src/skills/mobs.js'
import { journeyTo } from '../src/skills/journey.js'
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
  bot.inventory = { items: () => items.map((name) => ({ name, count: 1 })), slots: { 45: offHand && { name: offHand } }, emptySlotCount: () => 30 }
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

test('badly hurt by blazes or an enderman: walls itself in to heal (with blocks), rather than run', () => {
  const blaze = { id: 1, name: 'blaze', type: 'hostile', position: new Vec3(5, 65, 0.5), isValid: true, metadata: [] }
  const bot = fakeBot({ mobs: [blaze], items: Array(10).fill('cobblestone'), offHand: 'shield' })
  bot.health = 9
  assert.equal(reflexes(bot).mostUrgent().name, 'take cover from blaze')
  const noBlocks = fakeBot({ mobs: [blaze], offHand: 'shield' })
  noBlocks.health = 9
  assert.equal(reflexes(noBlocks).mostUrgent().name, 'run from blaze', 'no blocks: run after all')
})

test('an enderman right at us: fights on, however hurt (walling in, it stood there and took three hits)', () => {
  const keys = registry.entitiesByName.enderman.metadataKeys
  const enderman = { id: 7, name: 'enderman', type: 'hostile', position: new Vec3(2, 64, 0.5), isValid: true, metadata: [] }
  enderman.metadata[keys.indexOf('creepy')] = true
  const items = ['iron_sword', ...Array(20).fill('cobblestone')] // (enough to wall itself in with)
  for (const health of [20, 12, 6, 3]) {
    const bot = fakeBot({ mobs: [enderman], items })
    bot.health = health
    assert.equal(reflexes(bot).mostUrgent().name, 'fight enderman', `at ${health}`)
  }
})

test('leaves an enderman the job is trapping alone (its own fighting would walk into its reach)', async () => {
  const { handle, release } = await import('../src/skills/mobs.js')
  const keys = registry.entitiesByName.enderman.metadataKeys
  const enderman = { id: 7, name: 'enderman', type: 'hostile', position: new Vec3(3, 64, 0.5), isValid: true, metadata: [] }
  enderman.metadata[keys.indexOf('creepy')] = true // angry
  const bot = fakeBot({ mobs: [enderman], items: ['iron_sword'] })
  assert.equal(reflexes(bot).mostUrgent().name, 'fight enderman')
  handle(bot, enderman)
  assert.equal(reflexes(bot).mostUrgent(), null)
  bot.health = 5
  assert.equal(reflexes(bot).mostUrgent(), null, 'badly hurt too: the job is already fighting it')
  release(bot, enderman)
})

test('badly hurt by a blaze shooting from well off (they hang back): takes cover, not a stroll in the open', () => {
  const blaze = { id: 1, name: 'blaze', type: 'hostile', position: new Vec3(24, 66, 0.5), isValid: true, metadata: [] }
  const bot = fakeBot({ mobs: [blaze], items: Array(10).fill('cobblestone'), offHand: 'shield' })
  bot.health = 9
  const r = reflexes(bot)
  assert.equal(r.mostUrgent(), null, "24 blocks off and not shooting: it isn't after us")
  r.lastHurtAt = Date.now()
  r.lastAttacker = blaze
  assert.equal(r.mostUrgent().name, 'take cover from blaze')
})

test('after a standoff with a blaze it cannot reach, leaves all quiet ones alone for a while (the job needs a look in)', () => {
  const blaze = (id, x, y) => ({ id, name: 'blaze', type: 'hostile', position: new Vec3(x, y, 0.5), isValid: true, metadata: [] })
  const a = blaze(1, 4, 69) // 5 up: out of reach
  const b = blaze(2, 5, 70)
  const bot = fakeBot({ mobs: [a, b], items: ['iron_sword'], offHand: 'shield' })
  const r = reflexes(bot)
  assert.equal(r.mostUrgent().name, 'fight blaze')
  r.fliersQuietUntil = Date.now() + 30_000 // (what fight() sets after a standoff)
  assert.equal(r.mostUrgent(), null, 'not the next one up there either')
  const low = blaze(3, 6, 65)
  bot.nearestEntity = (match) => [a, b, low].find(match) ?? null
  assert.equal(r.mostUrgent().name, 'fight blaze', 'one level with us it still goes for')
  bot.nearestEntity = (match) => [a, b].find(match) ?? null
  r.lastHurtAt = Date.now()
  r.lastAttacker = b
  assert.equal(r.mostUrgent().name, 'fight blaze', 'one shooting at us is fought again')
})

test('badly hurt by a ghast it has no way to hit back: walls itself in', () => {
  const ghast = { id: 3, name: 'ghast', type: 'mob', position: new Vec3(0.5, 80, 25), isValid: true, metadata: [] }
  const bot = fakeBot({ mobs: [ghast], items: Array(10).fill('cobblestone'), offHand: 'shield' })
  bot.nearestEntity = (match) => [ghast].find(match) ?? null
  const r = reflexes(bot)
  r.lastHurtAt = Date.now()
  r.lastAttacker = ghast
  assert.notEqual(r.mostUrgent()?.name, 'take cover from ghast', 'not at full health')
  bot.health = 11
  assert.equal(r.mostUrgent().name, 'take cover from ghast')
})

test("walking away from the blazes at a spawner, it doesn't turn back to fight, but still takes cover when hurt", () => {
  const blaze = { id: 3, name: 'blaze', type: 'hostile', position: new Vec3(4.5, 65, 0.5), height: 1.8, isValid: true, metadata: [] }
  const bot = fakeBot({ mobs: [blaze], items: Array(12).fill('cobblestone'), offHand: 'shield' })
  const r = reflexes(bot)
  assert.equal(r.mostUrgent()?.name, 'fight blaze')
  leaveAlone(bot, 'blaze', 1000)
  assert.equal(r.mostUrgent(), null)
  bot.health = 10
  assert.equal(r.mostUrgent()?.name, 'take cover from blaze')
  bot.health = 20
  leaveAlone(bot, 'blaze', 0)
  assert.equal(r.mostUrgent()?.name, 'fight blaze')
})

test('gets out of lava with only its side just in it (it stood there burning until it died)', () => {
  const bot = fakeBot()
  bot.entity.isInLava = false // our own physics only notices 0.1 blocks in
  const blocks = bot.blockAt
  bot.blockAt = (pos) => (pos.x === -16 && pos.y === 45 ? { name: 'lava', position: pos, boundingBox: 'empty', getProperties: () => ({ level: '6' }) } : { ...blocks(pos), name: pos.y < 45 ? 'netherrack' : 'air' })
  bot.entity.position = new Vec3(-14.75, 45, -202.19) // our side reaches 0.05 into the next block
  assert.equal(reflexes(bot).mostUrgent()?.name, 'escape lava')
  bot.entity.position = new Vec3(-14.6, 45, -202.5)
  assert.notEqual(reflexes(bot).mostUrgent()?.name, 'escape lava', 'clear of it')
  bot.entity.position = new Vec3(-14.75, 45.5, -202.5)
  assert.notEqual(reflexes(bot).mostUrgent()?.name, 'escape lava', 'over the top of it: it has flowed 6 blocks, so it is shallow')
})

// A crowd of blazes.
const blaze = (id, x) => ({ id, name: 'blaze', type: 'hostile', position: new Vec3(x, 65, 0.5), height: 1.8, width: 0.6, isValid: true, metadata: [] })
function crowdBot (n, { items = ['iron_sword'], offHand = 'shield' } = {}) {
  const mobs = Array.from({ length: n }, (_, i) => blaze(i + 1, 5 + i))
  const bot = fakeBot({ mobs, items, offHand })
  bot.game = { dimension: 'the_nether' }
  bot.entities = Object.fromEntries(mobs.map((m) => [m.id, m]))
  return bot
}

test('a crowd of blazes: keeps killing them (backing off, more piled up: 13 of them, and it took twice as long)', () => {
  for (const n of [1, 5, 9]) assert.equal(reflexes(crowdBot(n)).mostUrgent()?.name, 'fight blaze', `${n} of them`)
})

test("hurt by blazes with nothing to wall itself in with: gets out of their sight, doesn't run in the open", async () => {
  const bot = crowdBot(1)
  bot.health = 8
  const r = reflexes(bot)
  assert.equal(r.mostUrgent()?.name, 'run from blaze')
  const lines = []
  r.log = (l) => lines.push(l)
  let goal = null
  bot.pathfinder.goto = async (g) => { goal ??= g }
  bot.pathfinder.setGoal = () => {}
  await r.flee(bot.entities[1], AbortSignal.timeout(1000)).catch(() => {}) // (nowhere to hide on this flat ground: it runs after all)
  assert.equal(goal?.constructor.name, 'GoalOutOfSight')
  assert.match(lines[0], /^Hiding from the blaze at \(5, 65, 0\), 5 blocks to the east, 1 up \(I'm at \(0, 64, 0\), health 8, 0 blocks to wall myself in with\)/)
  assert.match(lines[1], /nowhere to hide/)
})

test('hurt and unarmed by an enderman in a boat: a few steps away, not walling itself in beside it', () => {
  const boat = { name: 'oak_boat', position: new Vec3(2, 64, 0.5), isValid: true }
  const enderman = { id: 7, name: 'enderman', type: 'hostile', position: new Vec3(2, 64, 0.5), isValid: true, metadata: [], vehicle: boat }
  enderman.metadata[registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')] = true
  const bot = fakeBot({ mobs: [enderman], items: Array(20).fill('cobblestone') })
  bot.health = 10
  assert.equal(reflexes(bot).mostUrgent().name, 'get clear of the enderman in the boat')
  boat.position = new Vec3(5, 64, 0.5)
  assert.equal(reflexes(bot).mostUrgent(), null, 'out of its reach: nothing to run from')
})

test('its sword gone, it still stands up to an enderman with the pickaxe', () => {
  const enderman = { id: 7, name: 'enderman', type: 'hostile', position: new Vec3(2, 64, 0.5), isValid: true, metadata: [] }
  enderman.metadata[registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')] = true
  const bot = fakeBot({ mobs: [enderman], items: ['diamond_pickaxe', ...Array(20).fill('cobblestone')] })
  bot.health = 10
  assert.equal(reflexes(bot).mostUrgent().name, 'fight enderman')
})

test("a spider up on the wall it couldn't get at: leaves it be until it's really in reach (it went back to it every time)", () => {
  const spider = { id: 9, name: 'spider', type: 'hostile', position: new Vec3(1.5, 69, 0.5), width: 1.4, height: 0.9, isValid: true, metadata: [] }
  const bot = fakeBot({ mobs: [spider], items: ['iron_sword'] })
  const r = reflexes(bot)
  assert.equal(r.mostUrgent().name, 'fight spider')
  r.unreachable.set(spider.id, Date.now() + 30_000) // (as after giving up on it)
  assert.equal(r.mostUrgent(), null, '5 blocks up')
  spider.position = new Vec3(1.5, 67.8, 0.5)
  assert.equal(r.mostUrgent()?.name, 'fight spider', 'down to where it can hit it')
})

test("the dragon's breath: out of it before anything else, a fight too (one in there killed it)", () => {
  const cloud = { id: 9, name: 'area_effect_cloud', isValid: true, position: new Vec3(1, 64, 1), metadata: [] }
  const enderman = { id: 10, name: 'enderman', type: 'hostile', position: new Vec3(3, 64, 0.5), height: 2.9, isValid: true, metadata: [] }
  const bot = fakeBot({ items: ['iron_sword'], mobs: [enderman] })
  bot.entities = { 9: cloud, 10: enderman }
  bot.game = { dimension: 'the_end' }
  const r = reflexes(bot)
  r.lastHurtAt = Date.now()
  r.lastAttacker = enderman
  assert.equal(r.mostUrgent()?.name, "get out of the dragon's breath")
  cloud.position = new Vec3(20, 64, 1)
  assert.notEqual(r.mostUrgent()?.name, "get out of the dragon's breath")
})

test("up on a tower, an angry enderman on the ground isn't worth coming down for", () => {
  const angry = []
  angry[registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')] = true
  const enderman = { id: 10, name: 'enderman', type: 'hostile', position: new Vec3(3, 64, 0.5), height: 2.9, isValid: true, metadata: angry }
  const bot = fakeBot({ items: ['iron_sword'], mobs: [enderman] })
  bot.entities = { 10: enderman }
  bot.game = { dimension: 'the_end' }
  const r = reflexes(bot)
  assert.equal(r.mostUrgent()?.name, 'fight enderman')
  bot.entity.position = new Vec3(0.5, 69, 0.5)
  assert.equal(r.mostUrgent(), null)
})

test('badly hurt with more than one angry enderman about: walls itself in while none is right at it', () => {
  const angry = []
  angry[registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')] = true
  const enderman = (id, x) => ({ id, name: 'enderman', type: 'hostile', position: new Vec3(60 + x, 64, 0.5), height: 2.9, isValid: true, metadata: angry })
  const [near, far] = [enderman(1, 7), enderman(2, 12)]
  const bot = fakeBot({ items: ['iron_sword'], mobs: [near, far] })
  const blocks = { name: 'cobblestone', count: 64 }
  const items = bot.inventory.items
  bot.inventory.items = () => [...items(), blocks]
  bot.game = { dimension: 'the_end' }
  bot.entity.position = new Vec3(60.5, 64, 0.5)
  bot.entities = { 1: near }
  assert.equal(retreatAt(bot, near), 0, 'just the one: fight on')
  bot.entities[2] = far
  assert.ok(retreatAt(bot, near) >= 6)
  near.position = new Vec3(62, 64, 0.5)
  assert.equal(retreatAt(bot, near), 0, 'right at us: hit back')
  // By the middle of the island, the dragon's head comes through the walls.
  bot.entity.position = new Vec3(2.5, 64, 7.5)
  assert.equal(retreatAt(bot, far), 0)
})

// Magma cubes: slow, and nothing we want. (It turned off to fight one 8 blocks
// to the side on its way to the warped forest, and was knocked into the lava sea.)
const cubeAt = (x) => ({ id: 7, name: 'magma_cube', type: 'mob', position: new Vec3(x, 64, 0.5), width: 1, height: 1, isValid: true, metadata: [] })
const hitBy = (r, mob) => { r.lastAttacker = mob; r.lastHurtAt = Date.now() }
const CLIFF = (p) => (p.y < 64 && p.x < 1 ? { name: 'netherrack', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p })

test('a magma cube near by is no reason to stop; one hitting it, it hits back', () => {
  const cube = cubeAt(5)
  const r = reflexes(fakeBot({ mobs: [cube], items: ['iron_sword'] }))
  assert.equal(r.mostUrgent(), null, 'not even one close by')
  cube.position = new Vec3(1.8, 64, 0.5)
  assert.equal(r.mostUrgent(), null, 'nor one right here that has not touched us')
  hitBy(r, cube)
  assert.equal(r.mostUrgent()?.name, 'fight magma_cube')
})

test('with a drop right beside it, it does not stand and fight a magma cube', () => {
  const cube = cubeAt(-0.8)
  const bot = fakeBot({ mobs: [cube], items: ['iron_sword'] })
  bot.blockAt = CLIFF
  const r = reflexes(bot)
  hitBy(r, cube)
  assert.equal(r.mostUrgent()?.name, 'get away from magma_cube')
})

test('hit by a magma cube on its way somewhere, it walks on (running from it could be over the edge)', async () => {
  const cube = cubeAt(-0.8)
  const bot = fakeBot({ mobs: [cube], items: ['iron_sword'] })
  bot.blockAt = CLIFF
  bot.game = { dimension: 'overworld' }
  const stop = new AbortController()
  bot.pathfinder = { setGoal: () => {}, goto: () => new Promise((resolve, reject) => stop.signal.addEventListener('abort', () => reject(stop.signal.reason))), stop: () => {} }
  const r = reflexes(bot)
  const trip = journeyTo(bot, new Vec3(200, 64, 0), { signal: stop.signal }).catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 5))
  hitBy(r, cube)
  assert.equal(r.mostUrgent(), null)
  stop.abort()
  await trip
})

// Its own reckoning of the fall runs ahead of the server: the portal has taken it already.
const overPortal = () => (pos) => ({
  position: pos, boundingBox: 'empty', getProperties: () => ({ level: 0 }),
  name: pos.x === 0 && pos.z === 0 ? (pos.y === 62 ? 'end_portal' : pos.y === 60 ? 'lava' : 'air') : 'stone_bricks'
})

test("dropping through the End portal isn't falling into the lava under it (it poured its water out, in the End)", (t) => {
  const bot = fakeBot({ items: ['water_bucket'] })
  bot.blockAt = overPortal()
  bot.entity.position = new Vec3(0.5, 60.3, 0.5)
  const r = reflexes(bot)
  assert.equal(r.mostUrgent(), null)
  r.lastHurtAt = Date.now()
  assert.equal(r.mostUrgent(), null, 'not even if it singes us')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2000 })
  assert.equal(r.mostUrgent()?.name, 'escape lava', 'still in it after two seconds, though: out')
  bot.entity.position = new Vec3(0.5, 64, 0.5)
  assert.equal(r.mostUrgent(), null)
  bot.entity.position = new Vec3(0.5, 60.3, 0.5)
  assert.equal(r.mostUrgent(), null, 'starts counting afresh the next time')
})

test('lava with no portal over it is lava', () => {
  const bot = fakeBot({ items: ['water_bucket'] })
  const at = overPortal()
  bot.blockAt = (pos) => { const b = at(pos); return b.name === 'end_portal' ? { ...b, name: 'air' } : b }
  bot.entity.position = new Vec3(0.5, 60.3, 0.5)
  assert.equal(reflexes(bot).mostUrgent()?.name, 'escape lava')
})
