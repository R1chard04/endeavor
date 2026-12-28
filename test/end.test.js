// The End: crystals, the dragon's breath, and the dragon. Fake world, no server.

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
const { pillarRadius, perches, destroyCrystals } = await import('../src/end/crystals.js')
const { inBreath, clouds, mustLeave, bearBreath, breathCost, GoalClearAir } = await import('../src/end/breath.js')
const { placeToStand, partInReach, facing, headNear, clearOfHead, slayDragon, watchForWin, PHASE } = await import('../src/end/dragon.js')
const { clutchFalls, groundBelow } = await import('../src/skills/clutch.js')
const { keepEyesDown, meetsEyes, watch } = await import('../src/skills/gaze.js')
const { endState, noteEnd } = await import('../src/nether/travel.js')
const registry = minecraftData(MC_VERSION)
const keys = (name) => registry.entitiesByName[name].metadataKeys
const meta = (name, values) => { const m = []; for (const [k, v] of Object.entries(values)) m[keys(name).indexOf(k)] = v; return m }

/** Flat end stone up to y 60, and a pillar as the game builds it: obsidian, bedrock on top in the middle. */
function island ({ radius, height, x = 30, z = 0 }) {
  return (p) => {
    const c = p.floored()
    const out = (c.x - x) ** 2 + (c.z - z) ** 2
    const name = c.y < 61 ? 'end_stone' : out <= radius * radius + 1 && c.y < height ? 'obsidian' : out === 0 && c.y === height ? 'bedrock' : 'air'
    return { name, position: c, boundingBox: name === 'air' ? 'empty' : 'block' }
  }
}

test('a thin pillar: hit the crystal from beside it, one below the top, with a block in between', () => {
  const bot = { blockAt: island({ radius: 2, height: 76 }) }
  const crystal = { position: new Vec3(30.5, 77, 0.5) }
  assert.equal(pillarRadius(bot, crystal), 2)
  const west = perches(bot, crystal).find((p) => p.base.x < 30 && p.base.z === 0)
  assert.deepEqual(west.base, new Vec3(27, 61, 0))
  assert.deepEqual(west.beside, new Vec3(27, 75, 0))
  assert.deepEqual(west.wall, [new Vec3(28, 76, 0)])
  assert.equal(west.stand, null)
})

test('a wide pillar: from on top of it, 3 out, behind two blocks', () => {
  const bot = { blockAt: island({ radius: 5, height: 103 }) }
  const crystal = { position: new Vec3(30.5, 104, 0.5) }
  assert.equal(pillarRadius(bot, crystal), 5)
  const west = perches(bot, crystal).find((p) => p.base.x < 30 && p.base.z === 0)
  assert.deepEqual(west.beside, new Vec3(24, 103, 0))
  assert.deepEqual(west.stand, new Vec3(27, 103, 0))
  assert.deepEqual(west.wall, [new Vec3(28, 103, 0), new Vec3(28, 104, 0)])
})

test('crystals are in the End, and none left is fine', async () => {
  await assert.rejects(destroyCrystals({ game: { dimension: 'overworld' } }), /in the End/)
  await destroyCrystals({ game: { dimension: 'the_end' }, entity: { position: new Vec3(3, 61, 0) }, entities: {} })
})

test("the dragon's breath: a cloud as wide as it says it is", () => {
  const cloud = { id: 1, name: 'area_effect_cloud', isValid: true, position: new Vec3(5, 61, 0), metadata: meta('area_effect_cloud', { radius: 4 }) }
  const bot = { registry, game: { dimension: 'the_end' }, entity: { position: new Vec3(0.5, 61, 0) }, entities: { 1: cloud } }
  assert.equal(clouds(bot)[0].radius, 4)
  assert.equal(inBreath(bot), true)
  assert.equal(inBreath(bot, new Vec3(-1, 61, 0)), false)
  assert.equal(inBreath(bot, new Vec3(5, 80, 0)), false, 'high above it')
  const out = new GoalClearAir(bot)
  assert.equal(out.isEnd({ x: 0, y: 66, z: 0 }), false, 'not by building up over it')
  assert.equal(out.isEnd({ x: -3, y: 61, z: 0 }), true, 'sideways')
  const cost = breathCost(bot)
  assert.ok(cost({ position: new Vec3(3, 61, 0) }) > 5, 'routes go round it')
  assert.equal(cost({ position: new Vec3(-4, 61, 0) }), 0)
  assert.equal(mustLeave(bot), true)
  bearBreath(bot, 5000)
  assert.equal(mustLeave(bot), false, 'about to hit a crystal')
  bearBreath(bot, 0)
  assert.equal(mustLeave(bot), true)
})

const dragonAt = (yaw, phase = PHASE.breathing, health = 200) => ({
  id: 50, name: 'ender_dragon', isValid: true, position: new Vec3(0.5, 64, 0.5), yaw, metadata: meta('ender_dragon', { phase, health })
})

test('stands by its body, round from its face, on the side it is on already', () => {
  const dragon = dragonAt(0)
  assert.deepEqual(facing(dragon), new Vec3(0, 0, 1))
  for (const x of [4, -4]) {
    const spot = placeToStand({ entity: { position: new Vec3(x, 61, 6) } }, dragon)
    assert.equal(Math.sign(spot.x), Math.sign(x), 'the near side')
    assert.ok(spot.z < 0, `behind its shoulder, not in front: ${spot}`)
    assert.ok(partInReach({ entity: { position: spot } }, dragon), 'in reach from there')
  }
  const behind = placeToStand({ entity: { position: new Vec3(0.5, 61, -9) } }, dragon)
  assert.ok(behind.z < -3.5 && Math.abs(behind.x - 0.5) < 0.1, 'already behind it: straight in')
})

test('hits the head if it is in reach, else the body, else nothing', () => {
  const dragon = dragonAt(0)
  assert.equal(partInReach({ entity: { position: new Vec3(0.5, 62, 9) } }, dragon).id, 51)
  assert.equal(partInReach({ entity: { position: new Vec3(-4, 62, 0.5) } }, dragon).id, 53)
  assert.equal(partInReach({ entity: { position: new Vec3(-12, 62, 0.5) } }, dragon), null)
})

test('waits while it flies, hits it while it sits, and knows when it is dead', { timeout: 20_000 }, async () => {
  const bot = new EventEmitter()
  const dragon = dragonAt(0, PHASE.circling)
  const set = (values) => Object.assign(dragon, { metadata: meta('ender_dragon', values) })
  const hits = []
  const sword = { name: 'iron_sword', count: 1 }
  Object.assign(bot, {
    registry,
    game: { dimension: 'the_end' },
    entity: { position: new Vec3(12.5, 61, 0.5) },
    entities: { 50: dragon },
    health: 20,
    food: 20,
    heldItem: sword,
    inventory: { items: () => [sword], slots: {} },
    getEquipmentDestSlot: () => 45,
    equip: async () => {},
    lookAt: async () => {},
    activateItem () {},
    deactivateItem () {},
    pathfinder: { setGoal: (goal) => { if (goal) bot.entity.position = new Vec3(goal.x, 61, goal.z) } },
    findBlock: () => null,
    attack: (part) => { hits.push(part.id); if (hits.length === 3) set({ phase: PHASE.dying, health: 0 }) }
  })
  const fight = slayDragon(bot)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.deepEqual(hits, [], 'out of reach in the air')
  set({ phase: PHASE.looking, health: 200 })
  await fight
  assert.equal(hits.length, 3)
  assert.equal(endState().slain, true)
})

// Falls from `height` at the game's speed. The server has us where we were a tick ago.
function fall (height) {
  const bot = new EventEmitter()
  const bucket = { name: 'water_bucket', count: 1 }
  let served = height
  const poured = []
  Object.assign(bot, {
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(0.5, height, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, onGround: false },
    blockAt: (p) => ({ boundingBox: p.y < 0 ? 'block' : 'empty' }),
    heldItem: null,
    inventory: { items: () => (poured.length ? [] : [bucket]) },
    equip: async (item) => { bot.heldItem = item },
    look: async () => {},
    findBlock: () => null,
    registry,
    activateItem: () => poured.push(served)
  })
  clutchFalls(bot)
  const { position, velocity } = bot.entity
  for (let t = 0; t < 100 && !bot.entity.onGround; t++) {
    velocity.y = (velocity.y - 0.08) * 0.98
    position.y = Math.max(0, position.y + velocity.y)
    bot.entity.onGround = position.y === 0
    bot.emit('physicsTick')
    served = position.y
  }
  return poured
}

test('a long fall: pours its water when the server has it in reach of the ground, once', () => {
  for (const height of [6, 9, 13, 18.5, 24, 30, 37, 43]) {
    const poured = fall(height)
    assert.equal(poured.length, 1, `from ${height}`)
    assert.ok(poured[0] > 0 && poured[0] <= 2.88, `from ${height}: poured at ${poured[0]}`)
  }
  assert.deepEqual(fall(4), [], 'a short one it can take')
  assert.equal(groundBelow({ entity: { position: new Vec3(0.5, 7.5, 0.5) }, blockAt: (p) => ({ boundingBox: p.y < 0 ? 'block' : 'empty' }) }), 7.5)
})

test('looks down a little on the way with endermen about (dead level is in their eyes, further off)', () => {
  const looks = []
  const bot = { entity: { position: new Vec3(0, 61, 0) }, entities: {}, look: (yaw, pitch) => looks.push(pitch) }
  keepEyesDown(bot)
  bot.look(1, 0)
  bot.entities[1] = { name: 'enderman', position: new Vec3(0, 61, -30) }
  bot.look(0, 0)
  bot.look(1, 0.7)
  assert.equal(looks[0], 0)
  assert.ok(looks[1] < -0.2)
  assert.equal(looks[2], 0.7, 'looking at something on purpose')
  // Up on a pillar, its head is 20 degrees down.
  bot.entity.position = new Vec3(0, 73, 0)
  bot.look(0, 0)
  assert.ok(looks[3] < -0.6, `further down: ${looks[3]}`)
})

test('watching the dragon come down, it does not stare at an enderman behind it', async () => {
  const looks = []
  const bot = {
    entity: { position: new Vec3(0, 61, 0) },
    entities: { 1: { name: 'enderman', position: new Vec3(20, 61, 0) } },
    look: async (yaw, pitch) => looks.push(['down', pitch]),
    lookAt: async (pos) => looks.push(['at', pos.y])
  }
  assert.equal(meetsEyes(bot, new Vec3(12, 63.4, 0)), true)
  assert.equal(meetsEyes(bot, new Vec3(12, 75, 0)), false, 'well above its head')
  await watch(bot, new Vec3(12, 63.4, 0))
  await watch(bot, new Vec3(12, 75, 0))
  assert.ok(looks[0][0] === 'down' && looks[0][1] < 0)
  assert.deepEqual(looks[1], ['at', 75])
})

test('its head, 6.5 blocks out, hurts whoever is by it: keeps clear (walled in to heal there, it died)', async () => {
  const dragon = dragonAt(0, PHASE.looking)
  const bot = { registry, game: { dimension: 'the_end' }, entity: { position: new Vec3(1.5, 62, 8.5) }, entities: { 50: dragon } }
  bot.pathfinder = { setGoal () {}, goto: async (goal) => { bot.went = goal } }
  assert.equal(headNear(bot), dragon)
  await clearOfHead(bot, dragon)
  assert.ok(Math.hypot(bot.went.x - 0.5, bot.went.z - 0.5) > 10, 'further out')
  bot.entity.position = new Vec3(0.5, 62, 5.5)
  await clearOfHead(bot, dragon)
  assert.ok(bot.went.z < 1, 'in close: round behind it')
  bot.entity.position = new Vec3(-6, 62, 0.5)
  assert.equal(headNear(bot), null, 'at its side')
  bot.entity.position = new Vec3(1.5, 62, 8.5)
  dragon.metadata = meta('ender_dragon', { phase: PHASE.circling, health: 200 })
  assert.equal(headNear(bot), null, 'up in the air')
})

test('teleported far down (into another dimension): that is no fall', () => {
  const bot = new EventEmitter()
  let used = 0
  Object.assign(bot, {
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(0.5, 61, 0.5), velocity: new Vec3(0, -0.08, 0), yaw: 0, onGround: false },
    blockAt: (p) => ({ boundingBox: p.y < 0 ? 'block' : 'empty' }),
    heldItem: { name: 'water_bucket' },
    inventory: { items: () => [{ name: 'water_bucket', count: 1 }] },
    look: async () => {},
    activateItem: () => used++
  })
  clutchFalls(bot)
  bot.emit('physicsTick')
  bot.entity.position.y = 0.5
  bot.emit('physicsTick')
  bot.entity.position.y = 0
  bot.entity.onGround = true
  bot.emit('physicsTick')
  assert.equal(used, 0)
})

test('out through the portal the dragon left: stops there and then, and says so once it is home', () => {
  const watched = () => {
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'the_end' }, said: [] })
    bot._client = Object.assign(new EventEmitter(), { write: (name, { actionId }) => bot.said.push(`${name} ${actionId}`) })
    bot.goTo = (dimension) => { bot.game.dimension = dimension; bot.emit('game') }
    watchForWin(bot, { won: () => bot.said.push('stop'), home: () => bot.said.push('home') })
    return bot
  }
  const first = watched()
  first._client.emit('game_state_change', { reason: 'rain_level_change' })
  assert.deepEqual(first.said, [], 'only when the game is won')
  first._client.emit('game_state_change', { reason: 'win_game' })
  assert.deepEqual(first.said, ['stop', 'client_command 0'], 'stops before it is anywhere to start something else')
  first.goTo('overworld')
  assert.deepEqual(first.said, ['stop', 'client_command 0', 'home'])

  noteEnd({ slain: true })
  const again = watched()
  again.goTo('overworld')
  assert.deepEqual(again.said, ['stop', 'home'], 'no credits the second time')

  const dead = watched()
  dead.emit('death')
  dead.goTo('overworld')
  assert.deepEqual(dead.said, [], "dying is no way to win")
  dead.emit('death') // at home, some other time
  for (const dimension of ['overworld', 'the_end', 'overworld']) dead.goTo(dimension)
  assert.deepEqual(dead.said, ['stop', 'home'], 'but that was then')
  noteEnd({ slain: false })
  const alive = watched()
  alive.goTo('overworld')
  assert.deepEqual(alive.said, [], 'nor is leaving with the dragon alive')
})
