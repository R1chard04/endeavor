// Ender pearls: the boat trap, with a fake bot and a fake enderman.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { isHandled } from '../src/skills/mobs.js'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { boatSpot, standoff, axisDistance, boatTrap, boatBeside, hunt, healFirst, getEnderPearls, pickEnderman, forestFloor, nextPart, findEndermen, standoffSpot, STANDOFF_MIN, STANDOFF_MAX } = await import('../src/nether/pearls.js')
const registry = minecraftData(MC_VERSION)
const CREEPY = registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')

const flatGround = (extra = {}) => (pos) => {
  const name = extra[`${pos.x},${pos.y},${pos.z}`] ?? (pos.y < 64 ? 'warped_nylium' : 'air')
  return { name, position: pos, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block' }
}

test('the boat goes on the ground two blocks toward the enderman', () => {
  const bot = { blockAt: flatGround() }
  assert.deepEqual(boatSpot(bot, new Vec3(0.5, 64, 0.5), new Vec3(6.5, 64, 0.5)), new Vec3(2, 64, 0))
  assert.equal(boatSpot(bot, new Vec3(0.5, 64, 0.5), new Vec3(2.5, 64, 0.5)), null, 'too close for a boat in between')
  const lower = {}
  for (let x = 1; x <= 4; x++) for (let z = -1; z <= 1; z++) lower[`${x},63,${z}`] = 'air'
  assert.deepEqual(boatSpot({ blockAt: flatGround(lower) }, new Vec3(0.5, 64, 0.5), new Vec3(6.5, 64, 0.5)), new Vec3(2, 63, 0), 'a step down is fine')
  const hole = { blockAt: flatGround({ '2,63,0': 'air' }) }
  assert.equal(boatSpot(hole, new Vec3(0.5, 64, 0.5), new Vec3(6.5, 64, 0.5)), null, "a boat doesn't fit in a hole one block wide")
  const lava = { blockAt: flatGround({ '2,64,0': 'lava', '2,63,0': 'lava', '2,65,0': 'lava' }) }
  assert.equal(boatSpot(lava, new Vec3(0.5, 64, 0.5), new Vec3(6.5, 64, 0.5)), null, 'not into lava')
})

test('against an enderman in a boat: stays out of its reach, inside ours', () => {
  const enderman = { name: 'enderman', position: new Vec3(0, 64, 0), width: 0.6, height: 2.9 }
  const boat = { position: new Vec3(0, 64, 0) }
  const at = (x, z) => ({ entity: { position: new Vec3(x, 64, z) } })
  assert.equal(standoff(at(1.5, 0), enderman, boat), 'back', 'it can reach us here')
  assert.equal(standoff(at(2.4, 0), enderman, boat), 'hit')
  assert.equal(standoff(at(3.5, 0), enderman, boat), 'in', 'out of our reach')
  // Its reach from the boat is a box: on the diagonal, 2.4 away is still in it.
  assert.ok(axisDistance(new Vec3(1.7, 64, 1.7), boat.position) < STANDOFF_MIN)
  assert.equal(standoff(at(1.7, 1.7), enderman, boat), 'back')
  assert.ok(STANDOFF_MAX - STANDOFF_MIN >= 0.4, 'room to stand in')
})

test("reaches for an enderman where its boat is, not where mineflayer last saw it (it doesn't move riders)", () => {
  const boat = { position: new Vec3(0, 64, 0) }
  const stale = { name: 'enderman', position: new Vec3(0, 64, -2), width: 0.6, height: 2.9 } // where it was before it got in
  assert.equal(standoff({ entity: { position: new Vec3(2.4, 64, 0) } }, stale, boat), 'hit')
})

test('picks an enderman stuck in a boat first, else the nearest about level with us', () => {
  const me = new Vec3(0, 64, 0)
  const minecart = { name: 'minecart', isValid: true }
  const onCart = { name: 'enderman', position: new Vec3(3, 64, 0), vehicle: minecart, isValid: true }
  const high = { name: 'enderman', position: new Vec3(4, 75, 0), isValid: true }
  const free = { name: 'enderman', position: new Vec3(9, 65, 0), isValid: true }
  const mobs = [onCart, high, free]
  const bot = { entity: { position: me }, nearestEntity: (match) => mobs.filter(match).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0] ?? null }
  assert.equal(pickEnderman(bot), free, 'not one too high up, nor riding something else')
  const boated = { name: 'enderman', position: new Vec3(14, 64, 0), vehicle: { name: 'oak_boat', isValid: true }, isValid: true }
  mobs.push(boated)
  assert.equal(pickEnderman(bot), boated)
  boated.vehicle.isValid = false // the boat broke: it's loose (mineflayer leaves .vehicle set)
  assert.equal(pickEnderman(bot), free)
  assert.equal(pickEnderman(bot, (e) => e === free), boated, "skipping one we couldn't get at")
})

/**
 * A bot by an enderman 6 blocks off. Looking it in the eyes angers it; then
 * (if `getsIn`) it walks into the boat and sits there. It dies after 7 hits.
 */
function trapBot ({ getsIn = true } = {}) {
  const bot = new EventEmitter()
  const enderman = { id: 2, name: 'enderman', type: 'hostile', position: new Vec3(6.5, 64, 0.5), width: 0.6, height: 2.9, isValid: true, metadata: [] }
  let boat = null
  let looking = null
  const controls = {}
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: -Math.PI / 2 }, // facing +x, toward it
    entities: { 2: enderman },
    health: 20,
    heldItem: null,
    inventory: {
      items: () => [{ name: 'oak_boat', count: 1 }, { name: 'iron_sword', count: 1 }],
      slots: { 45: { name: 'shield' } }
    },
    getEquipmentDestSlot: () => 45,
    blockAt: flatGround(),
    equip: async (item) => { bot.heldItem = item },
    nearestEntity: (match) => Object.values(bot.entities).find(match) ?? null,
    pathfinder: { goto: async () => {}, setGoal () {} },
    lookAt: async (pos) => { looking = pos },
    activateItem (offHand) {
      if (offHand || bot.heldItem?.name !== 'oak_boat') return
      boat = { id: 3, name: 'oak_boat', position: new Vec3(Math.floor(looking.x) + 0.5, 64, Math.floor(looking.z) + 0.5), isValid: true }
      bot.entities[3] = boat
      setTimeout(() => bot.emit('entitySpawn', boat), 5)
    },
    deactivateItem () {},
    setControlState (c, on) { controls[c] = on },
    hits: 0,
    attack (e) {
      if (e === enderman && ++bot.hits >= 7) { enderman.isValid = false; delete bot.entities[2] }
      if (e === boat) { boat.isValid = false; delete bot.entities[3] }
    }
  })
  // Stared in the eyes, it turns on us and comes; into the boat if it's in the way.
  const world = setInterval(() => {
    if (looking && Math.abs(looking.y - (enderman.position.y + 2.55)) < 0.01) enderman.metadata[CREEPY] = true
    if (enderman.metadata[CREEPY] && boat && !enderman.vehicle) {
      if (getsIn) {
        enderman.position = new Vec3(4.5, 64, 0.5) // mineflayer keeps a rider's last position, not the boat's
        enderman.vehicle = boat
      } else {
        enderman.position = new Vec3(1.5, 64, 1.5) // round the side of it, up to us
      }
    }
    // Walking: backwards is -x here (we face +x).
    if (controls.back) bot.entity.position = bot.entity.position.offset(-0.05, 0, 0)
    if (controls.forward) bot.entity.position = bot.entity.position.offset(0.05, 0, 0)
    bot.emit('physicsTick')
  }, 5)
  bot.stop = () => clearInterval(world)
  return { bot, enderman, boatOf: () => boat }
}

test('boat trap: puts the boat down, stares the enderman down, and kills it in the boat from outside its reach', async () => {
  const { bot, enderman, boatOf } = trapBot()
  try {
    const boat = await boatTrap(bot, enderman)
    assert.equal(boat, boatOf(), 'hands back the boat, to take back afterwards')
    assert.equal(enderman.isValid, false, 'dead')
    assert.equal(bot.hits, 7)
    assert.ok(axisDistance(bot.entity.position, boat.position) >= STANDOFF_MIN - 0.06, 'hit it from outside its reach')
  } finally {
    bot.stop()
  }
})

test("boat trap: says so when it doesn't get in (the shield fight is next)", async () => {
  const { bot, enderman, boatOf } = trapBot({ getsIn: false })
  try {
    const boat = await boatTrap(bot, enderman)
    assert.equal(boat, boatOf())
    assert.equal(enderman.isValid, true, 'still about, and angry')
    assert.equal(bot.hits, 0)
    assert.equal(isHandled(bot, enderman), false)
  } finally {
    bot.stop()
  }
})

test("the fight reflex leaves an enderman stuck in a boat to the pearl job, unless it's close enough to hit us", async () => {
  const { trappedOutOfReach } = await import('../src/nether/pearls.js')
  const boat = { name: 'oak_boat', position: new Vec3(5, 64, 0), isValid: true }
  const enderman = { name: 'enderman', position: new Vec3(5, 64, 0), vehicle: boat, isValid: true }
  assert.equal(trappedOutOfReach({ entity: { position: new Vec3(0, 64, 0) } }, enderman), true)
  assert.equal(trappedOutOfReach({ entity: { position: new Vec3(4, 64, 0) } }, enderman), false, 'next to it: it can hit us')
  assert.equal(trappedOutOfReach({ entity: { position: new Vec3(0, 64, 0) } }, { ...enderman, vehicle: undefined }), false, 'a loose one')
})

/**
 * A bot and an enderman `away` blocks off on flat ground. A boat put down
 * within 0.7 blocks of the enderman picks it up (as in the game). The fake
 * pathfinder walks straight up to where it's asked; `reachable: false` and it
 * gets nowhere.
 */
function underBot ({ away = 8, angry = false, wanders = 0, reachable = true } = {}) {
  const bot = new EventEmitter()
  const enderman = { id: 2, name: 'enderman', type: 'hostile', position: new Vec3(0.5 + away, 64, 0.5), width: 0.6, height: 2.9, isValid: true, metadata: [] }
  if (angry) enderman.metadata[CREEPY] = true
  const looks = []
  const calls = []
  let boatsLeft = 1
  let nextId = 10
  let wanderings = wanders
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
    entities: { 2: enderman },
    health: 20,
    heldItem: null,
    inventory: {
      items: () => [...(boatsLeft ? [{ name: 'oak_boat', count: 1 }] : []), { name: 'iron_sword', count: 1 }],
      slots: { 45: { name: 'shield' } }
    },
    getEquipmentDestSlot: () => 45,
    blockAt: flatGround(),
    equip: async (item) => { bot.heldItem = item },
    nearestEntity: (match) => Object.values(bot.entities).find(match) ?? null,
    pathfinder: {
      goto: async (goal) => {
        if (!reachable) return
        const to = new Vec3(goal.x + 0.5, 64, goal.z + 0.5)
        const way = to.minus(bot.entity.position)
        const d = Math.hypot(way.x, way.z)
        const stop = Math.max(0, d - Math.sqrt(goal.rangeSq) + 0.2)
        bot.entity.position = bot.entity.position.offset(way.x / d * stop, 0, way.z / d * stop)
      },
      // Following one: walks toward it, half a block a tick, until within range.
      setGoal (goal) { following = reachable && goal?.entity ? goal : null }
    },
    lookAt: async (pos) => { looks.push(pos) },
    activateItem (offHand) {
      calls.push(offHand ? 'shield up' : 'use')
      if (offHand || bot.heldItem?.name !== 'oak_boat') return
      const at = looks.at(-1)
      if (wanderings-- > 0) enderman.position = enderman.position.offset(0, 0, 2) // off it goes, just then
      // As in the game: a boat overlapping the enderman is refused; one up
      // against it (within 0.2) picks it up.
      const apart = Math.max(Math.abs(at.x - enderman.position.x), Math.abs(at.z - enderman.position.z))
      if (apart < 0.9875) return
      const boat = { id: nextId++, name: 'oak_boat', position: new Vec3(at.x, 64, at.z), isValid: true }
      boatsLeft--
      bot.entities[boat.id] = boat
      if (apart < 1.1875) enderman.vehicle = boat
      setTimeout(() => bot.emit('entitySpawn', boat), 5)
    },
    deactivateItem () { calls.push('shield down') },
    setControlState () {},
    attack (e) {
      if (e.name === 'oak_boat') { e.isValid = false; delete bot.entities[e.id]; boatsLeft++ } // broken: back in the inventory
    },
    collectBlock: { collect: async () => {} }
  })
  let following = null
  // (An angry one comes at us.)
  const world = setInterval(() => {
    if (following) {
      const way = enderman.position.minus(bot.entity.position)
      const d = Math.hypot(way.x, way.z)
      if (d > Math.sqrt(following.rangeSq)) bot.entity.position = bot.entity.position.offset(way.x / d * 0.5, 0, way.z / d * 0.5)
    }
    if (angry && !enderman.vehicle) {
      const way = bot.entity.position.minus(enderman.position)
      const d = Math.hypot(way.x, way.z)
      if (d > 1.5) enderman.position = enderman.position.offset(way.x / d * 0.3, 0, way.z / d * 0.3)
    }
    bot.emit('physicsTick')
  }, 5)
  bot.stop = () => clearInterval(world)
  return { bot, enderman, looks, calls }
}

const EYES_ABOVE = 2.55

test('a calm enderman: walks up to it and puts the boat down right beside it (not on it: refused), never meeting its eyes', async () => {
  const { bot, enderman, looks } = underBot({ away: 8 })
  try {
    const { caught, boat } = await boatBeside(bot, enderman)
    assert.equal(caught, true)
    assert.equal(enderman.vehicle, boat)
    assert.ok(looks.every((p) => p.y < enderman.position.y + EYES_ABOVE - 1), 'looked at its feet, not its eyes')
  } finally {
    bot.stop()
  }
})

test("it wanders off just as the boat goes down: picks the boat back up and tries again", async () => {
  const { bot, enderman } = underBot({ away: 8, wanders: 1 })
  try {
    const { caught } = await boatBeside(bot, enderman)
    assert.equal(caught, true, 'got it the second time')
  } finally {
    bot.stop()
  }
})

test('an angry one: no fiddling with a boat while it hits us, straight to the shield fight', async () => {
  const { bot, enderman, calls } = underBot({ away: 3, angry: true })
  bot.attack = (e) => { calls.push(`hit ${e.name}`); e.isValid = false }
  const said = []
  const started = Date.now()
  try {
    await hunt(bot, enderman, { log: (m) => said.push(m) })
    assert.equal(calls[0].startsWith('hit') || calls[0] === 'shield up', true, `first: ${calls[0]}`)
    assert.ok(!calls.includes('use'), 'no boat put down')
    assert.ok(calls.includes('hit enderman'))
    assert.match(said[0], /Fighting the enderman behind my shield/)
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started}ms`)
  } finally {
    bot.stop()
  }
})

test('a calm one that turns on us while we get the boat ready: stops that at once', async () => {
  const { bot, enderman, calls } = underBot({ away: 8 })
  const equip = bot.equip
  bot.equip = async (item) => { await equip(item); if (item.name === 'oak_boat') enderman.metadata[CREEPY] = true }
  const said = []
  try {
    const { caught, boat } = await boatBeside(bot, enderman, { log: (m) => said.push(m) })
    assert.deepEqual([caught, boat], [false, null])
    assert.ok(!calls.includes('use'), 'no boat put down')
    assert.match(said.at(-1), /turned on me/)
  } finally {
    bot.stop()
  }
})

test('interrupted by another one attacking, it stops waiting for the boat at once', async () => {
  const { bot, enderman } = underBot({ away: 8, reachable: false }) // (never gets there: it would wait 15 seconds)
  const stop = new AbortController()
  setTimeout(() => stop.abort(new Error('another enderman')), 50)
  const started = Date.now()
  try {
    await assert.rejects(boatBeside(bot, enderman, { signal: stop.signal }), /another enderman/)
    assert.ok(Date.now() - started < 500, `took ${Date.now() - started}ms`)
  } finally {
    bot.stop()
  }
})

test("can't get close to it: no boat wasted, and it says so (the shield fight is next)", async () => {
  const { bot, enderman, calls } = underBot({ away: 12, reachable: false })
  const said = []
  try {
    const { caught, boat } = await boatBeside(bot, enderman, { log: (m) => said.push(m) })
    assert.equal(caught, false)
    assert.equal(boat, null)
    assert.ok(!calls.includes('use'), 'no boat put down out of reach')
    assert.match(said.join(' '), /Couldn't get close enough/)
  } finally {
    bot.stop()
  }
})

test("the boat goes just beside it, along one axis: square to us first (on our side it would touch us, and be refused)", async () => {
  const { besideSpot } = await import('../src/nether/pearls.js')
  // We're 2 blocks from it along x: as close as we walk up.
  const bot = { entity: { position: new Vec3(6.5, 64, 0.5) }, blockAt: flatGround() }
  const at = besideSpot(bot, { position: new Vec3(8.5, 64, 0.5) })
  assert.ok(Math.abs(at.x - 8.5) < 1e-9 && Math.abs(Math.abs(at.z - 0.5) - 1.09) < 1e-9, `to one side of it: ${at}`)
  assert.equal(at.y, 64)
  // A block sticking up at a corner of the boat's box (z 1.59 +- 0.69): refused there, so the other side.
  const bumpy = { entity: { position: new Vec3(6.5, 64, 0.5) }, blockAt: flatGround({ '9,64,2': 'warped_nylium' }) }
  assert.ok(Math.abs(besideSpot(bumpy, { position: new Vec3(8.5, 64, 0.5) }).z - -0.59) < 1e-9)
  // Both sides square to us blocked: the far side (the near one would touch us).
  const walled = { entity: { position: new Vec3(6.5, 64, 0.5) }, blockAt: flatGround({ '8,64,2': 'stone', '8,64,-2': 'stone' }) }
  const far = besideSpot(walled, { position: new Vec3(8.5, 64, 0.5) })
  assert.ok(Math.abs(far.x - 9.59) < 1e-9, `beyond it: ${far}`)
  // Every side out of reach or blocked: none.
  assert.equal(besideSpot({ entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt: flatGround() }, { position: new Vec3(8.5, 64, 0.5) }), null)
})

test('it walks off while we come up to it: we follow it, and still get the boat beside it', async () => {
  const { bot, enderman } = underBot({ away: 8 })
  const wander = setInterval(() => { enderman.position = enderman.position.offset(0.05, 0, 0) }, 5)
  setTimeout(() => clearInterval(wander), 150) // walks off a few blocks, then stands about
  try {
    const { caught } = await boatBeside(bot, enderman)
    assert.equal(caught, true)
  } finally {
    clearInterval(wander)
    bot.stop()
  }
})

test('an enderman in a boat, us a little too close with a drop behind: hits it from there (it stood there for 40 seconds)', async () => {
  const { bot, enderman } = underBot({ away: 2.05 })
  bot.blockAt = (pos) => { const edge = pos.x < 0; return { name: edge || pos.y >= 64 ? 'air' : 'warped_nylium', position: pos, boundingBox: edge || pos.y >= 64 ? 'empty' : 'block' } }
  bot.entity.yaw = -Math.PI / 2 // facing it (+x)
  const boat = { id: 50, name: 'oak_boat', position: enderman.position.clone(), isValid: true }
  bot.entities[50] = boat
  enderman.vehicle = boat
  const keys = []
  bot.setControlState = (key, on) => { if (on) keys.push(key) }
  let hits = 0
  bot.attack = (e) => { if (e === enderman && ++hits === 2) e.isValid = false; if (e === boat) boat.isValid = false }
  const started = Date.now()
  try {
    await hunt(bot, enderman, {})
    assert.equal(hits, 2)
    assert.ok(!keys.includes('back'), 'not off the edge')
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started}ms`)
  } finally {
    bot.stop()
  }
})

test('an enderman in a boat, us a hair too far off with no way in: hits it from there', async () => {
  const { bot, enderman } = underBot({ away: 3.2 })
  // A hole in front of us, too deep to step into, and it's on our level beyond.
  bot.blockAt = (pos) => { const air = pos.y >= 64 || pos.x === 1; return { name: air ? 'air' : 'warped_nylium', position: pos, boundingBox: air ? 'empty' : 'block' } }
  bot.entity.yaw = -Math.PI / 2 // facing it (+x)
  const boat = { id: 50, name: 'oak_boat', position: enderman.position.clone(), isValid: true }
  bot.entities[50] = boat
  enderman.vehicle = boat
  let hits = 0
  bot.attack = (e) => { if (e === enderman && ++hits === 2) e.isValid = false; if (e === boat) boat.isValid = false }
  const lines = []
  try {
    await hunt(bot, enderman, { log: (l) => lines.push(l) })
    assert.ok(lines.some((l) => /Boat fight over .*: killed it \(2 hits\)/.test(l)), lines.join('\n'))
  } finally {
    bot.stop()
  }
})

test('goes back for a pearl left lying after a fight something else cut short, before looking for more endermen', async () => {
  const bot = forestBot([{ x: 40, y: 80, z: 40, size: 6 }], new Vec3(0, 64, 0))
  let pearls = 0
  const pearl = { id: 9, name: 'item', isValid: true, position: new Vec3(12, 64, 0), getDroppedItem: () => ({ name: 'ender_pearl' }) }
  bot.entities = { 9: pearl }
  bot.health = bot.food = 20
  bot.inventory.items = () => (pearls ? [{ name: 'ender_pearl', type: registry.itemsByName.ender_pearl.id, count: pearls }] : [])
  const walked = []
  bot.pathfinder.goto = async (goal) => {
    walked.push(goal)
    bot.entity.position = pearl.position.clone()
    pearl.isValid = false
    delete bot.entities[9]
    pearls++
  }
  const world = setInterval(() => bot.emit('physicsTick'), 5)
  const lines = []
  try {
    await getEnderPearls(bot, 1, { log: (l) => lines.push(l) })
    assert.equal(pearls, 1)
    assert.equal(walked.length, 1, 'straight to it')
    assert.ok(lines.includes('Got an ender pearl (1 of 1)'), lines.join('\n'))
  } finally {
    clearInterval(world)
  }
})

test('hurt, it eats and heals before it picks a fight with a calm enderman, but not with an angry one about', async () => {
  const bot = { health: 12, food: 15, registry, entity: { position: new Vec3(0, 64, 0) }, pathfinder: { setGoal () {} }, mobs: [], heldItem: null, nearestEntity: (match) => bot.mobs.find(match) ?? null }
  bot.inventory = { items: () => [{ name: 'cooked_beef', type: registry.itemsByName.cooked_beef.id, count: 5 }], slots: {} }
  bot.getEquipmentDestSlot = () => 45
  bot.equip = async () => {}
  bot.consume = async () => { bot.food = 20 }
  const healing = setInterval(() => { bot.health++ }, 60)
  try {
    await healFirst(bot)
    assert.ok(bot.health >= 17, `health ${bot.health}`)
    assert.equal(bot.food, 20, 'ate')
    bot.health = 12
    const angry = { id: 3, name: 'enderman', type: 'hostile', isValid: true, position: new Vec3(5, 64, 0), metadata: [] }
    angry.metadata[CREEPY] = true
    bot.mobs = [angry]
    const started = Date.now()
    await healFirst(bot)
    assert.ok(Date.now() - started < 50, 'no standing about')
  } finally {
    clearInterval(healing)
  }
})

// Finding real forest. The state file goes to a temp folder, not the real .endeavor/.
/** Patches of warped nylium: { x, y, z, size } (size x size blocks, in one 8x8x8 part), open above. */
function forestBot (patches, position = new Vec3(0, 26, 0)) {
  const nylium = patches.flatMap(({ x, y, z, size }) => Array.from({ length: size * size }, (_, i) => new Vec3(x + i % size, y, z + Math.floor(i / size))))
  const bot = Object.assign(new EventEmitter(), {
    registry,
    game: { dimension: 'the_nether' },
    entity: { position },
    inventory: { items: () => [] },
    endermen: [],
    walked: [],
    nearestEntity: (match) => bot.endermen.find(match) ?? null,
    findBlocks: () => [...nylium].sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)),
    blockAt: (p) => (nylium.some((n) => n.equals(p)) ? { name: 'warped_nylium', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p }),
    pathfinder: {
      setGoal () {},
      goto: async (goal) => {
        const y = goal.y ?? bot.entity.position.y
        bot.entity.position = new Vec3(goal.x + (goal.left ?? 0), y, goal.z)
        bot.walked.push(bot.entity.position)
      }
    }
  })
  return bot
}

test('real forest is floor to walk on, not one warped block on an islet in the lava', () => {
  const bot = forestBot([{ x: 5, y: 33, z: 5, size: 1 }, { x: 40, y: 80, z: 40, size: 6 }, { x: -64, y: 80, z: 0, size: 6 }])
  assert.deepEqual(forestFloor(bot), [new Vec3(40, 81, 40), new Vec3(-59, 81, 0)])
})

test('goes up to the forest floor, waits a bit, then walks on to the next part', async () => {
  const bot = forestBot([{ x: 5, y: 33, z: 5, size: 1 }, { x: 40, y: 80, z: 40, size: 6 }, { x: 80, y: 80, z: 40, size: 6 }])
  const lines = []
  const opts = { log: (l) => lines.push(l), wait: 20 }
  const none = () => null
  await findEndermen(bot, none, opts)
  assert.deepEqual(bot.entity.position, new Vec3(40, 81, 40), 'not to the lone block, though it is nearer')
  assert.match(lines[0], /^To the warped forest, to \(40, 81, 40\), 57 blocks to the south-east, 55 up/)
  assert.match(lines.at(-1), /^In the warped forest at \(40, 81, 40\): no endermen I can get at yet, waiting/)
  await findEndermen(bot, none, opts)
  assert.deepEqual(bot.entity.position, new Vec3(80, 81, 40), 'on to another part')
  assert.ok(lines.some((l) => /^On through the warped forest, to \(80, 81, 40\)/.test(l)), lines.join('\n'))
  assert.equal(lines.filter((l) => /through the warped forest/.test(l)).length, 1, 'each part once')
})

test("goes to the part of the forest by an enderman it can see but can't get at", () => {
  const bot = forestBot([])
  bot.endermen = [{ name: 'enderman', isValid: true, position: new Vec3(82, 95, 40) }]
  const [near, far] = [new Vec3(40, 81, 40), new Vec3(80, 95, 40)]
  assert.equal(nextPart(bot, [near, far], []), far)
  assert.equal(nextPart(bot, [near, far], [far]), near, "been there: that wasn't it")
  bot.endermen = []
  assert.equal(nextPart(bot, [near, far], []), near, 'none in sight: the nearest')
  assert.equal(nextPart(bot, [near, far], [near, far]), null)
})

/**
 * Next to an enderman sitting in a boat at 0.5, 64, 0.5: in its reach, with a
 * wall of `walls` right behind us. The fake pathfinder goes straight there.
 */
function pinnedBot ({ walls = {}, items = [{ name: 'iron_sword', count: 1 }], shield = true, health = 20, hitsToKill = 5 } = {}) {
  const bot = new EventEmitter()
  const boat = { id: 3, name: 'oak_boat', position: new Vec3(0.5, 64, 0.5), isValid: true }
  const enderman = { id: 2, name: 'enderman', type: 'hostile', position: new Vec3(0.5, 64, 0.5), width: 0.6, height: 2.9, isValid: true, metadata: [], vehicle: boat }
  enderman.metadata[CREEPY] = true
  const controls = {}
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(1.95, 64, 0.5), yaw: Math.PI / 2 }, // facing -x, toward it
    entities: { 2: enderman, 3: boat },
    health,
    food: 20,
    heldItem: null,
    inventory: { items: () => items, slots: { 45: shield ? { name: 'shield' } : null } },
    getEquipmentDestSlot: () => 45,
    blockAt: flatGround(walls),
    equip: async (item) => { bot.heldItem = item },
    nearestEntity: (match) => Object.values(bot.entities).find(match) ?? null,
    pathfinder: {
      setGoal () {},
      goto: async (goal) => {
        bot.went.push(goal.constructor.name)
        if (goal.constructor.name === 'GoalBlock') bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
        else if (goal.constructor.name === 'GoalInvert') bot.entity.position = new Vec3(0.5, 64, 5.5)
      }
    },
    lookAt: async (pos) => {
      const way = pos.minus(bot.entity.position)
      bot.entity.yaw = Math.atan2(-way.x, -way.z)
    },
    activateItem () {},
    deactivateItem () {},
    setControlState (c, on) { controls[c] = on },
    went: [],
    hits: [],
    attack (e) {
      if (e !== enderman) { bot.brokeBoat = true; return }
      bot.hits.push({ with: bot.heldItem?.name, from: axisDistance(bot.entity.position, boat.position) })
      if (bot.hits.length >= hitsToKill) { enderman.isValid = false; boat.isValid = false }
    },
    collectBlock: { collect: async () => {} }
  })
  const ticks = setInterval(() => {
    const step = (controls.forward ? 0.05 : 0) - (controls.back ? 0.05 : 0)
    const { yaw } = bot.entity
    if (step) bot.entity.position = bot.entity.position.offset(-Math.sin(yaw) * step, 0, -Math.cos(yaw) * step)
    bot.emit('physicsTick')
  }, 5)
  bot.stop = () => clearInterval(ticks)
  return { bot, enderman, boat }
}

// A wall behind us, all along that side.
const WALL_BEHIND = Object.fromEntries([-4, -3, -2, -1, 0, 1, 2, 3, 4].flatMap((z) => [64, 65].map((y) => [`2,${y},${z}`, 'warped_stem'])))
// The same all the way round the boat: nowhere better to stand.
const BOXED_IN = Object.fromEntries([-2, -1, 0, 1, 2].flatMap((a) => [64, 65].flatMap((y) =>
  [`2,${y},${a}`, `-2,${y},${a}`, `${a},${y},2`, `${a},${y},-2`].map((cell) => [cell, 'warped_stem']))))

test('a wall right behind us, in reach of an enderman in a boat: moves to where it cannot reach us (it stood there taking hits)', async () => {
  const { bot, enderman } = pinnedBot({ walls: WALL_BEHIND })
  try {
    await hunt(bot, enderman)
    assert.equal(enderman.isValid, false, 'killed it')
    assert.ok(bot.hits.every((h) => h.from >= STANDOFF_MIN), `hit it from ${bot.hits.map((h) => h.from.toFixed(1))}`)
  } finally {
    bot.stop()
  }
})

test('the spot to hit it from: not in a wall, not over a drop, not behind the boat', () => {
  const { bot, enderman, boat } = pinnedBot({ walls: WALL_BEHIND })
  bot.stop()
  const spot = standoffSpot(bot, enderman, boat)
  const apart = axisDistance(spot, boat.position)
  assert.ok(apart >= STANDOFF_MIN && apart <= STANDOFF_MAX + 0.4, `${apart} from the boat`)
  assert.ok(spot.x < 2, 'on our side of the wall')
  bot.blockAt = flatGround(BOXED_IN)
  assert.equal(standoffSpot(bot, enderman, boat), null, 'walled in all round: nowhere')
})

test('nowhere better to stand, and no shield or badly hurt: gets clear of it, and leaves it in its boat', async () => {
  for (const state of [{ shield: false }, { health: 8 }]) {
    const { bot, enderman } = pinnedBot({ walls: BOXED_IN, ...state })
    try {
      await hunt(bot, enderman)
      assert.deepEqual(bot.went, ['GoalInvert'], 'away from it')
      assert.equal(bot.hits.length, 0)
      assert.equal(bot.brokeBoat, undefined, 'letting it out would be worse')
      assert.equal(enderman.isValid, true)
    } finally {
      bot.stop()
    }
  }
})

test('the sword breaks while hitting one in a boat: on with the pickaxe', async () => {
  const items = [{ name: 'oak_boat', count: 1 }, { name: 'iron_sword', count: 1 }, { name: 'diamond_pickaxe', count: 1 }]
  const { bot, enderman } = pinnedBot({ items, hitsToKill: 4 })
  bot.entity.position = new Vec3(3, 64, 0.5)
  const attack = bot.attack
  bot.attack = (e) => {
    attack(e)
    if (bot.hits.length === 2) { items.splice(1, 1); bot.heldItem = null }
  }
  try {
    await hunt(bot, enderman)
    assert.deepEqual(bot.hits.map((h) => h.with), ['iron_sword', 'iron_sword', 'diamond_pickaxe', 'diamond_pickaxe'])
  } finally {
    bot.stop()
  }
})

test("without a shield it doesn't pick an open fight with a calm enderman, nor go looking for one without a boat", async () => {
  const { bot, enderman, calls } = underBot({ away: 4 })
  bot.inventory.slots = {}
  // No room for a boat beside it.
  bot.blockAt = flatGround(Object.fromEntries([3, 4, 5].flatMap((x) => [-1, 0, 1].map((z) => [`${x},64,${z}`, x === 4 && z === 0 ? 'air' : 'warped_stem']))))
  bot.attack = () => assert.fail('left it alone')
  const said = []
  try {
    await hunt(bot, enderman, { log: (m) => said.push(m) })
    assert.ok(!calls.includes('use'), 'no luring it over either')
    assert.match(said.at(-1), /Leaving the enderman be: I have no shield/)
    bot.inventory.items = () => [{ name: 'iron_sword', count: 1 }]
    bot.game = { dimension: 'overworld' }
    await assert.rejects(getEnderPearls(bot, 1), /no shield and no boat/)
  } finally {
    bot.stop()
  }
})
