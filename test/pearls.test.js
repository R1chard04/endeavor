// Ender pearls: the boat trap, with a fake bot and a fake enderman.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { boatSpot, standoff, axisDistance, boatTrap, boatBeside, pickEnderman, STANDOFF_MIN, STANDOFF_MAX } from '../src/nether/pearls.js'
import { isHandled } from '../src/skills/mobs.js'
import { MC_VERSION } from '../src/config.js'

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
  const hole = { blockAt: flatGround({ '2,63,0': 'air', '2,62,0': 'warped_nylium' }) }
  assert.deepEqual(boatSpot(hole, new Vec3(0.5, 64, 0.5), new Vec3(6.5, 64, 0.5)), new Vec3(2, 63, 0), 'a step down is fine')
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
  // An angry one comes at us.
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

test('an angry one: shield up until it is close, then the boat goes down beside it', async () => {
  const { bot, enderman, calls } = underBot({ away: 10, angry: true })
  try {
    const { caught } = await boatBeside(bot, enderman)
    assert.equal(caught, true)
    assert.equal(calls[0], 'shield up', 'shield up while it comes')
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
  // Both sides square to us blocked: the far side (the near one would touch us).
  const walled = { entity: { position: new Vec3(6.5, 64, 0.5) }, blockAt: flatGround({ '8,64,1': 'stone', '8,64,-1': 'stone' }) }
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
