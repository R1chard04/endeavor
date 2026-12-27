// attack() with a fake bot: it should keep fighting a mob that gets knocked
// back after every hit or approaches slowly, and give up only when the
// pathfinder says there's no way to reach it.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { attack, reachTo } from '../src/skills/combat.js'
import { boxIn, canTakeCover, COVER_BLOCKS } from '../src/skills/cover.js'
import { nearDrop, firmGround } from '../src/skills/footing.js'
import { fightFor, isLeftAlone } from '../src/skills/mobs.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)

// Fast timings so the tests run in well under a second.
const FAST = { noRouteMs: 60, swingEveryMs: 10 }

/** @param pathStatus - what the fake pathfinder reports while following, e.g. 'noPath' */
function fakeBot ({ onHit = () => {}, pathStatus = null, shield = false } = {}) {
  const bot = new EventEmitter()
  let reporting = null
  Object.assign(bot, {
    entity: { position: new Vec3(0, 64, 0) },
    inventory: { items: () => [], slots: { 45: shield ? { name: 'shield' } : null } },
    heldItem: null,
    getEquipmentDestSlot: () => 45,
    pathfinder: {
      setGoal (goal) {
        clearInterval(reporting)
        if (goal && pathStatus) reporting = setInterval(() => bot.emit('path_update', { status: pathStatus }), 10)
      }
    },
    blockAt: () => ({ name: 'air' }),
    lookAt: async () => {},
    activateItem (offHand) { bot.calls.push(offHand ? 'raise' : 'use') },
    deactivateItem () { bot.calls.push('lower') },
    calls: [],
    hits: 0
  })
  bot.attack = (mob) => { bot.hits++; bot.calls.push('hit'); onHit(mob) }
  return bot
}

const mobAt = (x, name = 'skeleton') => ({ name, position: new Vec3(x, 64, 0), height: 1.99, isValid: true })

test('keeps fighting a mob that is knocked back out of reach after every hit', async () => {
  // Like a skeleton: each hit knocks it 4.5 blocks away, then it comes back within reach.
  const mob = mobAt(2.5)
  let ticks = 0
  const bot = fakeBot({
    pathStatus: 'success',
    onHit: (m) => {
      m.position = new Vec3(4.5, 64, 0)
      if (bot.hits >= 8) m.isValid = false // dies after 8 hits
    }
  })
  const comeBack = setInterval(() => { if (++ticks % 3 === 0) mob.position = new Vec3(2.5, 64, 0) }, 10)
  try {
    const killed = await attack(bot, mob, { ...FAST, giveUpAfterMs: 5000 })
    assert.equal(killed, true, 'it should not give up mid-fight')
    assert.equal(bot.hits, 8)
  } finally {
    clearInterval(comeBack)
  }
})

test('a slow approach is not a dead end (shield raised, skeleton backing off)', async () => {
  // Never gets closer, but the pathfinder keeps finding a route: keep at it
  // until the overall time limit.
  const bot = fakeBot({ pathStatus: 'partial' })
  const started = Date.now()
  const killed = await attack(bot, mobAt(8), { ...FAST, giveUpAfterMs: 300 })
  assert.equal(killed, false)
  assert.ok(Date.now() - started >= 290, 'kept trying until the overall limit')
})

test('gives up when the pathfinder finds no way to the mob', async () => {
  const bot = fakeBot({ pathStatus: 'noPath' }) // e.g. across a ravine
  const started = Date.now()
  const killed = await attack(bot, mobAt(12, 'zombie'), { ...FAST, giveUpAfterMs: 5000 })
  assert.equal(killed, false)
  assert.equal(bot.hits, 0)
  assert.ok(Date.now() - started < 1000, 'gave up quickly rather than at the overall time limit')
})

test('gives up straight away on a mob deep under water', async () => {
  const bot = fakeBot()
  bot.blockAt = (pos) => ({ name: pos.y < 70 ? 'water' : 'air' }) // bot floating at the surface
  bot.entity.position = new Vec3(0, 69.5, 0)
  const killed = await attack(bot, { name: 'drowned', position: new Vec3(2, 63, 0), height: 1.95, isValid: true }, FAST)
  assert.equal(killed, false)
  assert.equal(bot.hits, 0)
})

// --- the shield -------------------------------------------------------------

test('with a shield: blocks between swings, and lowers it for every swing', async () => {
  const zombie = mobAt(2, 'zombie')
  const bot = fakeBot({ shield: true, pathStatus: 'success', onHit: (m) => { if (bot.hits >= 3) m.isValid = false } })
  assert.equal(await attack(bot, zombie, { ...FAST, swingEveryMs: 150, tickMs: 5 }), true)
  const { calls } = bot
  for (let i = 0; i < calls.length; i++) {
    if (calls[i] !== 'hit') continue
    const before = calls.slice(0, i).filter((c) => c !== 'hit')
    assert.notEqual(before.at(-1), 'raise', `shield down for hit ${i}`)
  }
  const between = calls.join(' ').split('hit').slice(1, -1)
  assert.ok(between.every((gap) => gap.includes('raise')), `shield back up between hits: ${calls.join(' ')}`)
  assert.equal(calls.filter((c) => c !== 'hit').at(-1), 'lower', 'and not left up at the end')
})

test('walks up to an archer behind the shield', async () => {
  const bot = fakeBot({ shield: true, pathStatus: 'partial' })
  await attack(bot, mobAt(10, 'skeleton'), { ...FAST, giveUpAfterMs: 80 })
  assert.equal(bot.calls[0], 'raise')
})

test("keeps the shield down while a melee mob is still far off (it's slow to walk with)", async () => {
  const bot = fakeBot({ shield: true, pathStatus: 'partial' })
  await attack(bot, mobAt(10, 'zombie'), { ...FAST, giveUpAfterMs: 80 })
  assert.ok(!bot.calls.includes('raise'))
})

test('no shield, nothing to raise', async () => {
  const bot = fakeBot({ pathStatus: 'success', onHit: (m) => { m.isValid = false } })
  await attack(bot, mobAt(2, 'zombie'), FAST)
  assert.deepEqual(bot.calls, ['hit'])
})

// Blazes: they hang back and shoot, so go to them behind the shield.
function blazeBot ({ blazes, health = 20 }) {
  const bot = fakeBot({ shield: true })
  bot.registry = registry
  bot.health = health
  bot.entities = Object.fromEntries(blazes.map((b, i) => [i, b]))
  bot.goals = []
  let walking = null
  bot.pathfinder.setGoal = (goal) => {
    clearInterval(walking)
    bot.goals.push(goal?.entity?.id ?? (goal ? 'spawner' : null))
    if (!goal) return
    // The fake pathfinder walks straight at the mob, half a block per step, until it's right under it.
    walking = setInterval(() => {
      const p = bot.entity.position
      const to = goal.entity?.position ?? goal
      const dx = to.x - p.x
      const dz = to.z - p.z
      const d = Math.hypot(dx, dz)
      if (d > 1) bot.entity.position = p.offset(dx / d * 0.5, 0, dz / d * 0.5)
    }, 5)
  }
  bot.stopWalking = () => clearInterval(walking)
  return bot
}
const blazeAt = (id, x, y = 65, z = 0) => ({ id, name: 'blaze', position: new Vec3(x, y, z), width: 0.6, height: 1.8, isValid: true, metadata: [] })
const FLAGS = registry.entitiesByName.blaze.metadataKeys.indexOf('flags')

test('goes up to a blaze hanging back out of reach, shield up, and hits it there', async () => {
  const blaze = blazeAt(1, 7)
  const bot = blazeBot({ blazes: [blaze] })
  let hits = 0
  bot.attack = (mob) => { bot.calls.push('hit'); if (++hits >= 4) { mob.isValid = false; delete bot.entities[0] } }
  try {
    const killed = await attack(bot, blaze, { ...FAST, giveUpAfterMs: 3000 })
    assert.equal(killed, true)
    assert.ok(bot.goals.includes(1), 'set off toward it')
    assert.ok(bot.entity.position.x > 3.5, 'and got within reach')
    assert.equal(bot.calls[0], 'raise', 'shield up on the way')
    assert.ok(bot.calls.indexOf('hit') > 0 && bot.calls[bot.calls.indexOf('hit') - 1] === 'lower', 'lowered to swing')
  } finally {
    bot.stopWalking()
  }
})

test("faces a blaze that's too high to reach behind the shield, without going after it", async () => {
  const blaze = blazeAt(1, 4, 70) // 6 up
  const bot = blazeBot({ blazes: [blaze] })
  setTimeout(() => { blaze.isValid = false; delete bot.entities[0] }, 150) // it flies off
  try {
    await attack(bot, blaze, { ...FAST, giveUpAfterMs: 3000 })
    assert.ok(!bot.goals.includes(1), 'no use walking under it')
    assert.ok(bot.calls.includes('raise') && !bot.calls.includes('hit'))
  } finally {
    bot.stopWalking()
  }
})

test('goes for a blaze it can get at before a nearer one it cannot', async () => {
  const high = blazeAt(1, 3, 70)
  const low = blazeAt(2, 6)
  const bot = blazeBot({ blazes: [high, low] })
  bot.attack = (mob) => { bot.calls.push(`hit ${mob.id}`); mob.isValid = false; delete bot.entities[mob.id === 1 ? 0 : 1] }
  setTimeout(() => { high.isValid = false; delete bot.entities[0] }, 300)
  try {
    await attack(bot, high, { ...FAST, giveUpAfterMs: 3000 })
    assert.equal(bot.goals.find(Boolean), 2)
    assert.ok(bot.calls.includes('hit 2'))
  } finally {
    bot.stopWalking()
  }
})

test('stops to let the reflexes back off once badly hurt', async () => {
  const blaze = blazeAt(1, 2)
  const bot = blazeBot({ blazes: [blaze], health: 9 })
  try {
    assert.equal(await attack(bot, blaze, { ...FAST, giveUpAfterMs: 3000 }), false)
    assert.ok(!bot.calls.includes('hit'))
  } finally {
    bot.stopWalking()
  }
})

test("reach is measured from the eyes to the nearest bit of the mob, as a player's is", () => {
  const bot = { entity: { position: new Vec3(0, 64, 0) } }
  assert.ok(Math.abs(reachTo(bot, blazeAt(1, 3.3, 64)) - 3) < 1e-9, 'level with it: to its near side')
  assert.ok(Math.abs(reachTo(bot, blazeAt(1, 0, 69)) - (69 - 65.62)) < 1e-9, 'right under it: up to its feet')
})

test('turns the shield to another blaze that is about to fire, and back once it has', async () => {
  const target = blazeAt(1, 6)
  const shooter = blazeAt(2, 0, 65, -6)
  shooter.metadata[FLAGS] = 1 // glowing already: could fire any moment
  const bot = blazeBot({ blazes: [target, shooter] })
  const looks = []
  bot.lookAt = async (pos) => { looks.push(pos.z < -1 ? 'shooter' : 'other') }
  setTimeout(() => { shooter.metadata[FLAGS] = 0 }, 120) // fired; done for a while
  bot.attack = (mob) => { bot.calls.push(`hit ${mob.id}`); mob.isValid = false; delete bot.entities[mob.id - 1] }
  setTimeout(() => { shooter.isValid = false; delete bot.entities[1] }, 600)
  try {
    await attack(bot, target, { ...FAST, giveUpAfterMs: 3000 })
    assert.equal(looks[0], 'shooter', 'faced the one about to fire first')
    assert.ok(bot.calls.includes('hit 1'), 'then went on to the one it was after')
    assert.ok(!bot.calls.slice(0, bot.calls.indexOf('hit 1')).includes('lower') || looks.includes('other'))
  } finally {
    bot.stopWalking()
  }
})

test("doesn't stop for a blaze about to fire 25 blocks off (they aim badly from there): goes on to the one it's after", async () => {
  const target = blazeAt(1, 6)
  const shooter = blazeAt(2, 0, 65, -25)
  shooter.metadata[FLAGS] = 1
  const bot = blazeBot({ blazes: [target, shooter] })
  const lines = []
  bot.attack = (mob) => { mob.isValid = false; delete bot.entities[mob.id - 1]; shooter.isValid = false; delete bot.entities[1] }
  try {
    await attack(bot, target, { ...FAST, giveUpAfterMs: 3000, log: (l) => lines.push(l) })
    assert.match(lines[0], /^Going for the blaze at \(6, 65, 0\)/)
    assert.ok(!lines.some((l) => /Shield up/.test(l)), lines.join('\n'))
  } finally {
    bot.stopWalking()
  }
})

test('turns to a fireball coming at it, shield up', async () => {
  const target = blazeAt(1, 8, 70) // out of reach: it'd just wait
  const bot = blazeBot({ blazes: [target] })
  const fireball = { id: 9, name: 'small_fireball', position: new Vec3(-4.5, 65, 0) }
  bot.entities[9] = fireball
  const fly = setInterval(() => { fireball.position = fireball.position.offset(0.05, 0, 0) }, 5)
  const looks = []
  bot.lookAt = async (pos) => { looks.push(pos.x < 0 ? 'fireball' : 'blaze') }
  setTimeout(() => { target.isValid = false; delete bot.entities[0] }, 100)
  try {
    await attack(bot, target, { ...FAST, giveUpAfterMs: 3000 })
    assert.equal(looks[0], 'fireball')
    assert.equal(bot.calls[0], 'raise')
  } finally {
    clearInterval(fly)
    bot.stopWalking()
  }
})

test('walls itself in: four sides two high, then a roof hung off a third block', async () => {
  const world = new Map()
  const key = (p) => `${p.x},${p.y},${p.z}`
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }] },
    heldItem: { name: 'cobblestone' },
    blockAt: (p) => ({ boundingBox: p.y < 64 || world.has(key(p)) ? 'block' : 'empty', position: p }),
    placeBlock: async (ref, face) => { world.set(key(ref.position.plus(face)), true) },
    equip: async () => {},
    setControlState () {},
    lookAt: async () => {}
  }
  assert.ok(canTakeCover(bot))
  const { placed } = await boxIn(bot, { from: { position: new Vec3(8, 65, 0) } })
  assert.equal(placed.length, COVER_BLOCKS)
  assert.deepEqual(placed[0], new Vec3(1, 64, 0), 'the side toward the blaze first')
  for (const side of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, 1]) assert.ok(world.has(`${side[0]},${64 + dy},${side[1]}`))
  }
  assert.ok(world.has('0,66,0'), 'roofed over')
})

test("gives up on a blaze it can't get at that isn't shooting (a standoff), after a while", async () => {
  const blaze = blazeAt(1, 4, 72) // 8 up: out of reach, and it isn't firing
  const bot = blazeBot({ blazes: [blaze] })
  const started = Date.now()
  try {
    assert.equal(await attack(bot, blaze, { ...FAST, giveUpAfterMs: 60_000 }), false)
    const took = Date.now() - started
    assert.ok(took >= 2000 && took < 10_000, `ended after ${took}ms, not at the 60s limit`)
  } finally {
    bot.stopWalking()
  }
})

test("doesn't stand there for ever behind its shield, shot at by a blaze it can't get to", async () => {
  // Over a drop, say: it keeps firing, which used to count as getting somewhere.
  const high = blazeAt(1, 6, 72)
  const other = blazeAt(2, 9, 73)
  const bot = blazeBot({ blazes: [high, other] })
  const glow = setInterval(() => { const on = Math.floor(Date.now() / 1000) % 4 !== 0; for (const b of [high, other]) b.metadata[FLAGS] = on ? 1 : 0 }, 50)
  const lines = []
  let hid = 0
  bot.pathfinder.goto = async () => { hid++ }
  const started = Date.now()
  try {
    assert.equal(await attack(bot, high, { ...FAST, giveUpAfterMs: 60_000, log: (l) => lines.push(l) }), false)
    assert.ok(Date.now() - started < 10_000, `ended after ${Date.now() - started}ms`)
    assert.ok(hid >= 1, 'tried to get out of its sight')
    assert.ok(lines.some((l) => /Can't get to the blaze: getting out of its sight at \(6, 72, 0\), .* too high up/.test(l)), lines.join('\n'))
    assert.ok(lines.some((l) => /getting nowhere/.test(l)), lines.join('\n'))
  } finally {
    clearInterval(glow)
    bot.stopWalking()
  }
})

/** A bot walling itself in, with a blaze `away` blocks off that comes up to it when the first wall goes up. */
function coverBot (away) {
  const world = new Map()
  const key = (p) => `${p.x},${p.y},${p.z}`
  const blaze = { id: 5, name: 'blaze', type: 'hostile', position: new Vec3(0.5 + away, 64, 0.5), width: 0.6, height: 1.8, isValid: true, metadata: [] }
  const did = []
  let hits = 0
  const bot = {
    registry,
    health: 10,
    food: 20,
    did,
    blaze,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }, { name: 'iron_sword', count: 1 }], slots: { 45: { name: 'shield' } } },
    heldItem: { name: 'cobblestone' },
    getEquipmentDestSlot: () => 45,
    blockAt: (p) => ({ boundingBox: p.y < 64 || world.has(key(p)) ? 'block' : 'empty', position: p }),
    // The block can't go where the blaze is.
    placeBlock: async (ref, face) => {
      const p = ref.position.plus(face)
      if (blaze.isValid && p.x === 1 && p.z === 0 && p.y <= 65) {
        blaze.position = new Vec3(1.5, 64, 0.5)
        throw new Error('entity in the way')
      }
      world.set(key(p), true)
      did.push(key(p))
    },
    setControlState () {},
    equip: async (item) => { bot.heldItem = item },
    nearestEntity: (match) => [blaze].find(match) ?? null,
    lookAt: async () => {},
    activateItem: () => did.push('shield up'),
    deactivateItem: () => did.push('shield down'),
    attack: (e) => { did.push('hit'); if (++hits >= 4) { e.isValid = false; setTimeout(() => { bot.health = 20 }, 300) } },
    dig: async (block) => world.delete(key(block.position))
  }
  return bot
}

test('a blaze right at it when it goes to take cover: that first, shield up between swings, then the walls (it built, and burned to death)', async () => {
  const { takeCover } = await import('../src/skills/cover.js')
  const bot = coverBot(1)
  await takeCover(bot, { from: bot.blaze, maxMs: 5000 })
  const dead = bot.did.lastIndexOf('hit')
  assert.equal(bot.did.filter((d) => d === 'hit').length, 4)
  assert.ok(!bot.did.slice(0, dead).some((d) => d.includes(',')), `built nothing until it was dead: ${bot.did}`)
  assert.equal(bot.did[1], 'shield up', 'shield up straight after the first swing')
  assert.ok(bot.did.slice(dead).includes('1,64,0'), 'then walled in')
})

test('one that gets to it while it builds: hits that before the next wall, then fills the gap it left', async () => {
  const { takeCover } = await import('../src/skills/cover.js')
  const bot = coverBot(6)
  await takeCover(bot, { from: bot.blaze, maxMs: 5000 })
  const walls = bot.did.filter((d) => d === 'hit' || d.includes(','))
  assert.deepEqual(walls.slice(0, 4), ['hit', 'hit', 'hit', 'hit'], `the first wall was in its way: ${walls}`)
  assert.ok(walls.indexOf('1,64,0') > walls.indexOf('0,66,0'), '(the gap after the rest of the box)')
})

test('walls itself in at the edge of a bridge too: a block under the open side first', async () => {
  const world = new Map()
  const key = (p) => `${p.x},${p.y},${p.z}`
  // A bridge one block wide along z: floor only at x = 0.
  const floor = (p) => p.y === 63 && p.x === 0
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }] },
    heldItem: { name: 'cobblestone' },
    blockAt: (p) => ({ boundingBox: floor(p) || world.has(key(p)) ? 'block' : 'empty', position: p }),
    placeBlock: async (ref, face) => { world.set(key(ref.position.plus(face)), true) },
    equip: async () => {},
    setControlState () {},
    lookAt: async () => {}
  }
  await boxIn(bot, {})
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const y of [64, 65]) assert.ok(world.has(`${x},${y},${z}`), `wall at ${x},${y},${z}`)
  }
  assert.ok(world.has('1,63,0') && world.has('-1,63,0'), 'with blocks under the sides over the drop')
  assert.ok(world.has('0,66,0'), 'and a roof')
})

test('breaking out of cover, it takes the blocks back when nothing is about', async () => {
  const { breakOut } = await import('../src/skills/cover.js')
  const world = new Map()
  const key = (p) => `${p.x},${p.y},${p.z}`
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }] },
    heldItem: { name: 'cobblestone' },
    blockAt: (p) => ({ boundingBox: p.y < 64 || world.has(key(p)) ? 'block' : 'empty', position: p }),
    placeBlock: async (ref, face) => { world.set(key(ref.position.plus(face)), true) },
    equip: async () => {},
    setControlState () {},
    lookAt: async () => {},
    nearestEntity: () => null,
    dig: async (block) => { world.delete(key(block.position)) }
  }
  const box = await boxIn(bot, {})
  assert.equal(world.size, COVER_BLOCKS)
  await breakOut(bot, box, {})
  assert.equal(world.size, 0, 'all taken back')
})

test("blazes firing from all sides don't keep it behind its shield for ever: it hits the one in reach, and presses on", async () => {
  // The one it's after is in reach; three more all round are always glowing, about to fire.
  const target = blazeAt(1, 2.5, 64)
  const others = [blazeAt(2, -6), blazeAt(3, 0, 65, 6), blazeAt(4, 0, 65, -6)]
  for (const b of others) b.metadata[FLAGS] = 1
  const bot = blazeBot({ blazes: [target, ...others] })
  bot.attack = (mob) => { bot.calls.push(`hit ${mob.id}`); if (bot.calls.filter((c) => c === 'hit 1').length >= 4) { mob.isValid = false; delete bot.entities[0] } }
  setTimeout(() => { for (const b of others) { b.isValid = false } bot.entities = {} }, 1500)
  try {
    await attack(bot, target, { ...FAST, swingEveryMs: 100, giveUpAfterMs: 3000 })
    assert.ok(bot.calls.filter((c) => c === 'hit 1').length >= 4, 'it killed the one in reach')
  } finally {
    bot.stopWalking()
  }
})

test('with blazes about to fire all round and none in reach, it defends a while, then presses on toward one', async () => {
  const target = blazeAt(1, 8) // out of reach
  const others = [blazeAt(2, -6), blazeAt(3, 0, 65, 6), blazeAt(4, 0, 65, -6)]
  for (const b of others) b.metadata[FLAGS] = 1
  const bot = blazeBot({ blazes: [target, ...others] })
  const started = Date.now()
  let setOffAfter = null
  const setGoal = bot.pathfinder.setGoal
  bot.pathfinder.setGoal = (goal) => { if (goal && setOffAfter === null) setOffAfter = Date.now() - started; setGoal(goal) }
  setTimeout(() => { target.isValid = false; for (const b of others) b.isValid = false; bot.entities = {} }, 3500)
  try {
    await attack(bot, target, { ...FAST, giveUpAfterMs: 6000 })
    assert.ok(setOffAfter !== null, 'set off toward one of them after defending a while')
    assert.ok(setOffAfter >= 2000, `(after defending first: ${setOffAfter}ms)`)
  } finally {
    bot.stopWalking()
  }
})

// The pathfinder digs or builds its way to a mob, and leaves the pickaxe or
// the block in the bot's hand.
function giveSword (bot, holding) {
  const items = [{ name: 'iron_sword' }, { name: 'iron_pickaxe' }, { name: 'cobblestone', count: 32 }]
  bot.inventory.items = () => items
  bot.heldItem = items.find((i) => i.name === holding)
  bot.equip = async (item) => { bot.heldItem = item }
  bot.hitWith = []
}

test('every hit on a blaze is with the sword, even when getting there put something else in its hand', async () => {
  const blaze = blazeAt(1, 7)
  const bot = blazeBot({ blazes: [blaze] })
  giveSword(bot, 'iron_sword')
  const setGoal = bot.pathfinder.setGoal
  bot.pathfinder.setGoal = (goal) => { setGoal(goal); if (goal) bot.heldItem = { name: 'cobblestone' } } // bridging
  bot.attack = (mob) => {
    bot.hitWith.push(bot.heldItem.name)
    if (bot.hitWith.length === 2) bot.heldItem = { name: 'iron_pickaxe' } // digging, in between
    if (bot.hitWith.length >= 4) { mob.isValid = false; delete bot.entities[0] }
  }
  try {
    await attack(bot, blaze, { ...FAST, giveUpAfterMs: 3000 })
    assert.deepEqual(bot.hitWith, Array(4).fill('iron_sword'))
  } finally {
    bot.stopWalking()
  }
})

test('a sword only just in hand charges up before the first swing (or it hardly hurts)', async () => {
  const blaze = blazeAt(1, 2, 64)
  const bot = blazeBot({ blazes: [blaze] })
  giveSword(bot, 'cobblestone')
  const started = Date.now()
  let firstHit = null
  bot.attack = (mob) => { firstHit ??= Date.now() - started; mob.isValid = false; delete bot.entities[0] }
  try {
    await attack(bot, blaze, { ...FAST, swingEveryMs: 200, giveUpAfterMs: 3000 })
    assert.ok(firstHit >= 190, `waited: ${firstHit}ms`)
  } finally {
    bot.stopWalking()
  }
})

test('mobs on the ground too: digging toward one, it stops and takes the sword out once in reach', async () => {
  const bot = fakeBot()
  giveSword(bot, 'iron_pickaxe')
  let digging = true
  bot.pathfinder.isMining = () => digging
  bot.pathfinder.setGoal = (goal) => { if (!goal) digging = false }
  const mob = mobAt(2, 'zombie')
  bot.attack = (m) => { bot.hitWith.push(bot.heldItem.name); if (bot.hitWith.length >= 2) m.isValid = false }
  await attack(bot, mob, { ...FAST, giveUpAfterMs: 1000 })
  assert.deepEqual(bot.hitWith, ['iron_sword', 'iron_sword'])
})

test("a blaze it has killed is done with at once, not hit again while it falls over, and it doesn't stand about after", async () => {
  const HEALTH = registry.entitiesByName.blaze.metadataKeys.indexOf('health')
  const blaze = blazeAt(1, 2, 64)
  blaze.metadata[HEALTH] = 20
  const bot = blazeBot({ blazes: [blaze] })
  let hits = 0
  let killedAt = null
  bot.attack = () => { if (++hits === 3) { blaze.metadata[HEALTH] = 0; killedAt = Date.now() } } // still in the world (isValid) for a second
  try {
    assert.equal(await attack(bot, blaze, { ...FAST, giveUpAfterMs: 5000 }), true, 'counts as killed')
    assert.equal(hits, 3)
    assert.ok(Date.now() - killedAt < 1000, `ready for the next thing after ${Date.now() - killedAt}ms`)
  } finally {
    bot.stopWalking()
  }
})

const spiderAt = (x, y) => ({ name: 'spider', type: 'hostile', position: new Vec3(x, y, 0), width: 1.4, height: 0.9, isValid: true })

test('a spider on the wall right over it, in reach: hits it from there (it jumped about under it, and never swung)', async () => {
  const goals = []
  const bot = fakeBot({ onHit: (m) => { if (bot.hits >= 3) m.isValid = false } })
  bot.pathfinder.setGoal = (goal) => goals.push(goal)
  const spider = spiderAt(1, 67) // 3.2 blocks from its feet, but 1.4 from its eyes
  assert.equal(await attack(bot, spider, { ...FAST, giveUpAfterMs: 1000 }), true)
  assert.equal(bot.hits, 3)
  assert.equal(goals[1], null, "stood still for it: there's nowhere to climb to")
})

test('one up out of its reach that it gets no closer to: gives up soon, not after 20 seconds of jumping', async () => {
  const bot = fakeBot({ pathStatus: 'success' })
  const started = Date.now()
  assert.equal(await attack(bot, spiderAt(1, 69), { ...FAST, tooHighMs: 100, giveUpAfterMs: 5000 }), false)
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started}ms`)
  assert.equal(bot.hits, 0)
})

test('one up a hill that it is walking up to: keeps going', async () => {
  const bot = fakeBot({ pathStatus: 'success', onHit: (m) => { m.isValid = false } })
  const spider = spiderAt(12, 70)
  const walking = setInterval(() => {
    const way = spider.position.minus(bot.entity.position)
    if (way.norm() > 1.5) bot.entity.position = bot.entity.position.plus(way.scaled(0.4 / way.norm()))
  }, 15)
  try {
    assert.equal(await attack(bot, spider, { ...FAST, tooHighMs: 100, giveUpAfterMs: 5000 }), true)
  } finally {
    clearInterval(walking)
  }
})

test('building itself up to one: finishes the block and lands on it before it swings (it stopped at the top of each jump, and fell back)', async () => {
  const spider = spiderAt(1, 70.7)
  let goal = null
  let building = false
  const did = []
  const bot = fakeBot({ onHit: (m) => { did.push(`hit from ${bot.entity.position.y}`); m.isValid = false } })
  bot.pathfinder.isBuilding = () => building
  bot.pathfinder.setGoal = (g) => { if (!g && goal) did.push(`stopped at ${bot.entity.position.y.toFixed(1)}`); goal = g; if (!g) building = false }
  // One jump: up past where it's in reach, and down onto the block it put there.
  const jump = [66, 66.8, 67.2, 67]
  const jumping = setInterval(() => {
    if (!goal || !jump.length) return
    bot.entity.position = new Vec3(0, jump.shift(), 0)
    bot.entity.onGround = jump.length === 0
    building = jump.length > 0
  }, 30)
  bot.entity.position = new Vec3(0, 66, 0)
  bot.entity.onGround = true
  try {
    assert.equal(await attack(bot, spider, { ...FAST, tickMs: 5, giveUpAfterMs: 2000 }), true)
    assert.deepEqual(did.slice(0, 2), ['stopped at 67.0', 'hit from 67'])
  } finally {
    clearInterval(jumping)
  }
})

// By a spawner: rods as soon as they drop, and no wandering off.
const rodAt = (id, x, z = 0) => ({ id, name: 'item', position: new Vec3(x, 64, z), isValid: true, getDroppedItem: () => ({ name: 'blaze_rod' }) })
const SPAWNER = new Vec3(0, 64, 0)
function atSpawner (bot) {
  bot.game = { dimension: 'the_nether' }
  bot.pathfinder.movements = { keepClear: { spot: SPAWNER, radius: 16 } }
  return bot
}
/** Walking over a rod picks it up. */
function picksUp (bot) {
  const timer = setInterval(() => {
    for (const [key, e] of Object.entries(bot.entities)) {
      if (e.name === 'item' && Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z) <= 1) { e.isValid = false; delete bot.entities[key]; bot.calls.push('rod') }
    }
  }, 2)
  return () => clearInterval(timer)
}

test('picks up a rod as soon as it drops, with more blazes about (it left them all lying there)', async () => {
  const near = blazeAt(1, 2.5)
  const next = blazeAt(2, -7)
  const bot = atSpawner(blazeBot({ blazes: [near, next] }))
  const stop = picksUp(bot)
  bot.attack = (mob) => {
    bot.calls.push(`hit ${mob.id}`)
    mob.isValid = false
    delete bot.entities[mob.id === 1 ? 0 : 1]
    if (mob.id === 1) bot.entities[9] = rodAt(9, 4)
  }
  try {
    await attack(bot, near, { ...FAST, giveUpAfterMs: 3000 })
    assert.deepEqual(bot.calls.filter((c) => /hit|rod/.test(c)), ['hit 1', 'rod', 'hit 2'])
  } finally {
    stop()
    bot.stopWalking()
  }
})

test("a rod it can't get to doesn't hold up the fight for ever", async () => {
  const blaze = blazeAt(1, 6)
  const bot = atSpawner(blazeBot({ blazes: [blaze] }))
  bot.entities[9] = rodAt(9, 0.5, 3)
  const setGoal = bot.pathfinder.setGoal
  bot.pathfinder.setGoal = (goal, ...rest) => setGoal(goal?.entity?.name === 'item' ? null : goal, ...rest)
  bot.attack = (mob) => { bot.calls.push('hit'); mob.isValid = false; delete bot.entities[0] }
  try {
    await attack(bot, blaze, { ...FAST, giveUpAfterMs: 9000 })
    assert.ok(bot.calls.includes('hit'))
  } finally {
    bot.stopWalking()
  }
})

test('at a spawner, blazes far from it are left to come to us: no going after them, and back if it strayed', async () => {
  const far = blazeAt(1, 18)
  const bot = atSpawner(blazeBot({ blazes: [far] }))
  bot.entity.position = new Vec3(9, 64, 0)
  setTimeout(() => { far.position = new Vec3(5, 65, 0) }, 400) // it comes to us
  let hitFrom = null
  bot.attack = (mob) => { hitFrom = bot.entity.position.clone(); mob.isValid = false; delete bot.entities[0] }
  let furthest = 0
  const watch = setInterval(() => { furthest = Math.max(furthest, bot.entity.position.x) }, 2)
  try {
    await attack(bot, far, { ...FAST, giveUpAfterMs: 3000 })
    assert.equal(bot.goals.find(Boolean), 'spawner', 'first back to it')
    assert.ok(furthest <= 9, `never further out than it was: ${furthest}`)
    assert.ok(hitFrom, 'and hits it once it is here')
  } finally {
    clearInterval(watch)
    bot.stopWalking()
  }
})

test('away from any spawner, it still goes to a blaze that hangs back', async () => {
  const far = blazeAt(1, 18)
  const bot = blazeBot({ blazes: [far] })
  bot.attack = (mob) => { bot.calls.push('hit'); mob.isValid = false; delete bot.entities[0] }
  try {
    await attack(bot, far, { ...FAST, giveUpAfterMs: 3000 })
    assert.ok(bot.goals.includes(1) && bot.calls.includes('hit'))
  } finally {
    bot.stopWalking()
  }
})

test('ends the fight once it has the rods it came for (there is always another blaze, and the job never got to look)', async () => {
  const [near, next] = [blazeAt(1, 2.5), blazeAt(2, -2.5)]
  const bot = atSpawner(blazeBot({ blazes: [near, next] }))
  let rods = 6
  bot.inventory.items = () => [{ name: 'blaze_rod', count: rods }]
  fightFor(bot, 'blaze_rod', 7)
  bot.attack = (mob) => { bot.calls.push(`hit ${mob.id}`); mob.isValid = false; delete bot.entities[0]; rods++ }
  try {
    await attack(bot, near, { ...FAST, giveUpAfterMs: 3000 })
    assert.deepEqual(bot.calls.filter((c) => /hit/.test(c)), ['hit 1'])
    assert.ok(isLeftAlone(bot, next), 'and leaves the other be, for the job to get us out')
  } finally {
    fightFor(bot, null)
    bot.stopWalking()
  }
})

// Rock up to y = 63 with a cliff at x = 3 (and beyond), the lava sea far below.
const cliff = (bot, edge = 3) => {
  bot.goals = []
  const { setGoal } = bot.pathfinder
  bot.pathfinder.setGoal = (goal, ...rest) => { bot.goals.push(goal); setGoal(goal, ...rest) }
  bot.blockAt = (p) => (p.y < 64 && p.x < edge ? { name: 'netherrack', boundingBox: 'block' } : p.y < 40 ? { name: 'lava', boundingBox: 'empty' } : { name: 'air', boundingBox: 'empty' })
  return bot
}

test('knows when a hit could knock it into something', () => {
  const bot = cliff(fakeBot())
  assert.equal(nearDrop(bot, new Vec3(1.5, 64, 0.5)), true)
  assert.equal(nearDrop(bot, new Vec3(-1.5, 64, 0.5)), false)
  bot.entity.position = new Vec3(2.5, 64, 0.5)
  assert.equal(firmGround(bot, 1)[0].x, 0, 'the nearest spot two blocks clear of the edge')
})

test('a zombie by a cliff: lets it come, on firm ground, instead of going to it along the edge', async () => {
  const bot = cliff(fakeBot({ pathStatus: 'success', onHit: (m) => { m.isValid = false } }))
  bot.entity.position = new Vec3(2.5, 64, 0.5)
  const zombie = mobAt(2.5, 'zombie')
  zombie.position = new Vec3(2.5, 64, 9)
  setTimeout(() => { zombie.position = new Vec3(2.5, 64, 2) }, 150)
  assert.equal(await attack(bot, zombie, { ...FAST, giveUpAfterMs: 3000 }), true)
  assert.ok(!bot.goals.some((g) => g?.entity), 'never after it')
  assert.ok(bot.goals.some((g) => g?.x === 0), 'back from the edge')
  assert.equal(bot.hits, 1)
})

test('a magma cube: hits it while it is right there, never goes after it', async () => {
  const bot = cliff(fakeBot({ pathStatus: 'success' }), 30)
  const cube = mobAt(2, 'magma_cube')
  setTimeout(() => { cube.position = new Vec3(8, 64, 0) }, 60) // it hops off
  assert.equal(await attack(bot, cube, { ...FAST, giveUpAfterMs: 3000 }), false)
  assert.ok(bot.hits > 0)
  assert.ok(!bot.goals.some((g) => g?.entity))
})
