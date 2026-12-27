// Finding the stronghold with eyes of ender, and opening its portal.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { dryWayDown, bedSpot, crossing, throwEye, fetchEye, locateStronghold, portalMiddle, fillPortal, breakSpawner } = await import('../src/end/stronghold.js')
const { endState, noteEnd } = await import('../src/nether/travel.js')
const { GoalUpTo } = await import('../src/skills/surface.js')
const registry = minecraftData(MC_VERSION)

test('two sightings cross at the stronghold', () => {
  const toward = (x, z) => { const d = Math.hypot(-80 - x, 2240 - z); return { x, z, dx: (-80 - x) / d, dz: (2240 - z) / d } }
  const spot = crossing(toward(2.5, 9.5), toward(98, 12))
  assert.ok(Math.hypot(spot.x + 80, spot.z - 2240) < 0.01, `${spot.x}, ${spot.z}`)
  assert.equal(crossing(toward(0, 0), toward(0, 0)), null, 'the same line twice')
  assert.equal(crossing({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 0, z: 50, dx: 0, dz: 1 }), null, 'behind the second one')
})

/** A bot whose eyes of ender fly 12 blocks toward `stronghold` (or right to it), and drop. */
function eyeBot (stronghold, { eyes = 12, breaks = false, y = 64 } = {}) {
  const bot = new EventEmitter()
  bot.setMaxListeners(50)
  let nextId = 100
  Object.assign(bot, {
    registry,
    game: { dimension: 'overworld', minY: -64, height: 384 },
    blockAt: (p) => (p.y < 64 && !(y < 64 && p.y >= y && p.y < y + 2) ? { name: 'stone', position: p, boundingBox: 'block' } : { name: 'air', position: p, boundingBox: 'empty' }),
    thrownFrom: [],
    entity: { position: new Vec3(0.5, y, 0.5), yaw: 0 },
    entities: {},
    eyes,
    thrown: 0,
    inventory: { items: () => (bot.eyes ? [{ name: 'ender_eye', count: bot.eyes }] : []) },
    equip: async () => {},
    look: async () => {},
    pathfinder: {
      setGoal () {},
      goto: async (goal) => {
        if (goal instanceof GoalUpTo) { bot.entity.position = goal.to.clone(); return }
        if (goal.entity) { delete bot.entities[goal.entity.id]; bot.eyes++; return }
        // GoalCloser: a stretch toward where it's going.
        const to = new Vec3(goal.x, 64, goal.z)
        const way = to.minus(bot.entity.position)
        way.y = 0
        const d = way.norm()
        const go = Math.max(0, d - (goal.left ?? 0) + 0.5)
        bot.entity.position = bot.entity.position.plus(way.scaled(Math.min(1, go / d)))
      }
    },
    activateItem () {
      bot.thrown++
      bot.thrownFrom.push(bot.entity.position.y)
      bot.eyes--
      const from = bot.entity.position.offset(0, 1, 0)
      const way = new Vec3(stronghold.x - from.x, 0, stronghold.z - from.z)
      const far = way.norm()
      const to = from.plus(way.scaled(Math.min(1, 12 / far))).offset(0, 8, 0)
      const eye = { id: nextId++, name: 'eye_of_ender', position: from, isValid: true }
      setTimeout(() => bot.emit('entitySpawn', eye), 5)
      setTimeout(() => { eye.position = to }, 20)
      setTimeout(() => {
        eye.isValid = false
        if (breaks) return
        const id = nextId++
        bot.entities[id] = { id, name: 'item', isValid: true, position: to.offset(0, -8, 0), getDroppedItem: () => ({ name: 'ender_eye' }) }
      }, 60)
    }
  })
  const ticks = setInterval(() => bot.emit('physicsTick'), 5)
  bot.stop = () => clearInterval(ticks)
  return bot
}

test('throws an eye of ender, sees which way it goes, and picks it up again', async () => {
  const bot = eyeBot(new Vec3(1000, 0, 0.5))
  try {
    const seen = await throwEye(bot)
    assert.ok(Math.abs(seen.dx - 1) < 1e-6 && Math.abs(seen.dz) < 1e-6)
    assert.equal(bot.eyes, 12, 'got it back')
  } finally {
    bot.stop()
  }
})

test('two throws are enough to know where the stronghold is, and it remembers', async () => {
  const bot = eyeBot(new Vec3(-80, 0, 2240))
  try {
    const spot = await locateStronghold(bot)
    assert.deepEqual([spot.x, spot.z], [-80, 2240])
    assert.equal(bot.thrown, 2)
    assert.deepEqual(endState().stronghold, { x: -80, z: 2240 })
    await locateStronghold(bot)
    assert.equal(bot.thrown, 2, 'no more throws')
  } finally {
    bot.stop()
    noteEnd({ stronghold: null, sighting: null })
  }
})

test('right by it already: one throw does', async () => {
  const bot = eyeBot(new Vec3(5, 0, 3))
  try {
    const spot = await locateStronghold(bot)
    assert.deepEqual([spot.x, spot.z], [5, 3])
    assert.equal(bot.thrown, 1)
  } finally {
    bot.stop()
    noteEnd({ stronghold: null, sighting: null })
  }
})

test('throws only from out in the open: up out of the cave first (it flies through the rock, and drops where we cannot get it)', async () => {
  const bot = eyeBot(new Vec3(-80, 0, 2240), { y: 20 })
  try {
    await throwEye(bot)
    assert.deepEqual(bot.thrownFrom, [64])
    assert.equal(bot.eyes, 12)
  } finally {
    bot.stop()
    noteEnd({ stronghold: null, sighting: null, thrown: null })
  }
})

test('no way out into the open: keeps its eyes', async () => {
  const bot = eyeBot(new Vec3(-80, 0, 2240), { y: 20 })
  bot.pathfinder.goto = async () => { throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }) }
  await assert.rejects(throwEye(bot), /couldn't get out into the open/)
  assert.equal(bot.thrown, 0)
  bot.stop()
})

test('one that breaks is gone, and it says so', async () => {
  const bot = eyeBot(new Vec3(-80, 0, 2240), { breaks: true })
  const lines = []
  try {
    await throwEye(bot, { log: (l) => lines.push(l) })
    assert.match(lines.at(-1), /broke .* 11 left/)
  } finally {
    bot.stop()
    noteEnd({ stronghold: null, sighting: null, thrown: null })
  }
})

test('interrupted before it got the eye back: remembers which way it flew, and goes back for the eye', async () => {
  const bot = eyeBot(new Vec3(-80, 0, 2240))
  const zombie = new AbortController()
  try {
    await assert.rejects(locateStronghold(bot, { signal: zombie.signal, log: (l) => { if (/flew/.test(l)) zombie.abort(new Error('fight zombie')) } }), /fight zombie/)
    assert.equal(bot.eyes, 11)
    assert.ok(endState().sighting, 'which way it flew')
    assert.ok(endState().landed, 'and where the eye is')
    await fetchEye(bot, { settle: 80 })
    assert.equal(bot.eyes, 12)
    assert.equal(endState().landed, null)
    await locateStronghold(bot)
    assert.equal(bot.thrown, 2, 'the first throw still counts')
  } finally {
    bot.stop()
    noteEnd({ stronghold: null, sighting: null, thrown: null })
  }
})

// The frame as the game builds it: three blocks on each side of a 3x3 hole.
const FRAME = [-1, 0, 1].flatMap((i) => [new Vec3(i, 2, -2), new Vec3(i, 2, 2), new Vec3(-2, 2, i), new Vec3(2, 2, i)])
const middle = new Vec3(0, 2, 0)

function roomBot ({ eyes = 12, filled = 0, spawner = null } = {}) {
  const bot = new EventEmitter()
  const full = new Set(FRAME.slice(0, filled).map(String))
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(3.5, 3, 0.5) },
    eyes,
    spawner,
    dug: [],
    inventory: { items: () => (bot.eyes ? [{ name: 'ender_eye', count: bot.eyes }] : []) },
    equip: async () => {},
    tool: { equipForBlock: async () => {} },
    dig: async (block) => { bot.dug.push(block.name); bot.spawner = null },
    pathfinder: { goto: async (goal) => { bot.stoodAt = goal }, setGoal () {} },
    findBlocks: ({ matching }) => (matching === registry.blocksByName.end_portal_frame.id ? FRAME : matching === registry.blocksByName.spawner.id && bot.spawner ? [bot.spawner] : []),
    findBlock: ({ matching }) => (matching === registry.blocksByName.end_portal.id && full.size === 12 ? { position: middle } : null),
    blockAt: (p) => (bot.spawner?.equals(p) ? { name: 'spawner', type: registry.blocksByName.spawner.id, position: p } : { name: 'end_portal_frame', position: p, getProperties: () => ({ eye: full.has(String(p)) }) }),
    activateBlock: async (block) => { if (!full.has(String(block.position))) { full.add(String(block.position)); bot.eyes-- } }
  })
  const ticks = setInterval(() => bot.emit('physicsTick'), 5)
  bot.stop = () => clearInterval(ticks)
  return bot
}

test('finds the middle of the portal from its frame', () => {
  assert.deepEqual(portalMiddle(FRAME), middle)
})

test('fills only the empty blocks of the frame, until it opens', async () => {
  const bot = roomBot({ filled: 2, eyes: 11 })
  try {
    await fillPortal(bot, middle)
    assert.equal(bot.eyes, 1)
    assert.equal(endState().open, true)
  } finally {
    bot.stop()
  }
})

test('short of eyes: puts in what it has, and says how many more it needs', async () => {
  const bot = roomBot({ eyes: 9 })
  noteEnd({ open: false })
  try {
    await assert.rejects(fillPortal(bot, middle), /I need 3 more eyes of ender/)
    assert.equal(endState().empty, 3)
    assert.equal(endState().open, false)
  } finally {
    bot.stop()
  }
})

test('breaks the silverfish spawner by the portal, not one further off', async () => {
  const bot = roomBot({ spawner: new Vec3(4, 2, 0) })
  try {
    await breakSpawner(bot, middle)
    assert.deepEqual(bot.dug, ['spawner'])
    bot.spawner = new Vec3(25, 2, 0)
    await breakSpawner(bot, middle)
    assert.equal(bot.dug.length, 1)
  } finally {
    bot.stop()
  }
})

test('goes down to the portal from dry land, not from the lake over it (it swam about over the first one)', () => {
  const at = (p) => {
    const lake = p.x < 20 && p.y > 40 && p.y <= 62
    const name = p.y > 62 ? 'air' : lake ? 'water' : 'stone'
    return { name, position: p, boundingBox: name === 'stone' ? 'block' : 'empty' }
  }
  const top = dryWayDown({ entity: { position: new Vec3(0, 63, 0) }, blockAt: at }, new Vec3(0, 2, 0))
  assert.ok(top.x >= 21, `clear of the lake: ${top}`)
  assert.equal(top.y, 63)
  assert.equal(dryWayDown({ entity: { position: new Vec3(0, 63, 0) }, blockAt: (p) => (p.y > 62 ? { name: 'air' } : { name: 'water' }) }, new Vec3(0, 2, 0)), null, 'the open sea')
})

test("the bed goes on open floor away from the portal (under its frame it's obstructed, beside the lava it can't click it)", () => {
  // A room 17 across, its floor at y -1, the portal floating in the middle over lava.
  const room = (p) => {
    const out = Math.max(Math.abs(p.x), Math.abs(p.z))
    const name = p.y < 0 || out > 8 || p.y > 6 ? 'stone_bricks' : out <= 1 && p.y === 0 ? 'lava' : p.y === 2 && out === 2 ? 'end_portal_frame' : 'cave_air'
    return { name, position: p, boundingBox: name === 'stone_bricks' || name === 'end_portal_frame' ? 'block' : 'empty' }
  }
  const spot = bedSpot({ blockAt: room }, middle)
  for (const p of [spot.stand, spot.foot, spot.head]) assert.ok(Math.max(Math.abs(p.x), Math.abs(p.z)) >= 4 && p.y === 0, String(p))
  assert.equal(spot.foot.distanceTo(spot.stand), 1)
  assert.equal(spot.head.distanceTo(spot.stand), 2)
})
