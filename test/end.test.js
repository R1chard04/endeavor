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
const { pillarRadius, perches, climbTo, destroyCrystals } = await import('../src/end/crystals.js')
const { inBreath, clouds, mustLeave, bearBreath, breathCost, GoalClearAir } = await import('../src/end/breath.js')
const { placeToStand, placeToFight, placeToWait, fountain, partInReach, facing, headNear, clearOfHead, slayDragon, watchForWin, PHASE } = await import('../src/end/dragon.js')
const { clutchFalls, groundBelow } = await import('../src/skills/clutch.js')
const { keepEyesDown, meetsEyes, watch } = await import('../src/skills/gaze.js')
const { across } = await import('../src/util.js')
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

/** Up on a tower it had begun beside a thin pillar, with this many blocks left; it takes the tower's back on the way down. */
async function climbFrom (y, blocks) {
  const crystal = { position: new Vec3(30.5, 77, 0.5), isValid: true }
  const land = island({ radius: 2, height: 76 })
  const been = []
  const bot = Object.assign(new EventEmitter(), {
    registry,
    game: { dimension: 'the_end' },
    entity: { position: new Vec3(27.5, y, 0.5) },
    entities: {},
    health: 20,
    food: 20,
    inventory: { items: () => [{ name: 'cobblestone', count: blocks }], slots: {} },
    // (The block it hides behind is there already.)
    blockAt: (p) => (p.floored().equals(new Vec3(28, 76, 0)) ? { name: 'stone', boundingBox: 'block', position: p.floored() } : land(p)),
    // Plenty of end stone about, down on the ground.
    findBlocks: ({ count }) => (bot.entity.position.y > 62 ? [] : Array.from({ length: count }, (_, i) => new Vec3(20 - i % 5, 60, i))),
    collectBlock: { collect: async (found) => { been.push('digs'); blocks += found.length } },
    equip: async () => {},
    lookAt: async () => {},
    attack: () => { crystal.isValid = false },
    pathfinder: {
      setGoal () {},
      goto: async (goal) => {
        been.push(goal.y)
        blocks += Math.round(bot.entity.position.y - goal.y)
        bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
      }
    }
  })
  await climbTo(bot, crystal)
  assert.equal(crystal.isValid, false)
  return been
}

test('partway up its tower with too few blocks: down, taking the tower with it, and up again (one short, it stood there for ever)', async () => {
  assert.deepEqual(await climbFrom(68, 40), [75, 61], 'enough: on up, and then down')
  assert.deepEqual(await climbFrom(68, 11), [75, 61], 'enough to finish, with nothing much to spare')
  assert.deepEqual(await climbFrom(68, 10), [61, 'digs', 61, 75, 61], 'too few: down for more, and up again')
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

// The way out as it is before the dragon's dead: a bowl of bedrock with a pillar 4 high in the middle.
const podium = (p) => {
  const { x, y, z } = p.floored()
  const out = Math.hypot(x, z)
  const name = x === 0 && z === 0 && y >= 57 && y <= 61 ? 'bedrock' : out < 2.5 ? (y === 57 ? 'bedrock' : y < 57 ? 'end_stone' : 'air')
    : out < 3.5 && y === 58 ? 'bedrock' : y < 59 ? 'end_stone' : 'air'
  return { name, position: p.floored(), boundingBox: name === 'air' ? 'empty' : 'block' }
}
const sittingBot = (x, z, y = 59) => ({ game: { dimension: 'the_end' }, registry, blockAt: podium, entities: {}, entity: { position: new Vec3(x, y, z) } })

test('fights from in the fountain, right under the dragon: the body is in reach from every spot, whichever way it turns', () => {
  const all = fountain(sittingBot(12.5, 0.5))
  const spots = all.filter((s) => !s.rim)
  assert.equal(spots.length, 20)
  assert.ok(spots.every((s) => s.y === 58))
  assert.ok(all.length > 20 && all.filter((s) => s.rim).every((s) => s.y === 59), 'and the rim, one up')
  for (const yaw of [0, 1, 2, 3, 4, 5, 6]) {
    const dragon = Object.assign(dragonAt(yaw, PHASE.looking), { position: new Vec3(0.5, 62, 0.5) })
    for (const s of spots) {
      const bot = sittingBot(s.x, s.z, s.y)
      assert.equal(partInReach(bot, dragon)?.name, 'body', `from ${s}, facing ${yaw}`)
    }
    const spot = placeToFight(sittingBot(-9.5, 2.5), dragon)
    assert.ok(spots.some((s) => s.equals(spot)) || across(spot, new Vec3(0.5, 0, 0.5)) < 5)
  }
  assert.deepEqual(fountain({ ...sittingBot(12.5, 0.5), blockAt: () => null }), [], 'nothing to see: no fountain')
})

test('when it sits a bit higher it is out of reach from the bowl: fights from the rim (it stood in there for 15 seconds without a hit)', () => {
  for (const height of [61.1, 61.6, 62, 62.4, 62.7, 62.95]) {
    for (const yaw of [0, 1, 2, 3, 4, 5, 6]) {
      const dragon = Object.assign(dragonAt(yaw, PHASE.looking), { position: new Vec3(0.2, height, 0.9) })
      const from = fountain(sittingBot(12.5, 0.5)).find((s) => !s.rim && s.x === 1.5 && s.z === 1.5)
      const spot = placeToFight(sittingBot(from.x, from.z, from.y), dragon)
      assert.equal(partInReach(sittingBot(spot.x, spot.z, spot.y), dragon)?.name, 'body', `at ${height}, facing ${yaw}: ${spot}`)
      if (height > 62.7) assert.equal(spot.rim, true)
      if (height < 62) assert.equal(spot.rim, false)
    }
  }
})

test('goes in past its flank, not under its face, and stays put once in', () => {
  const dragon = Object.assign(dragonAt(0, PHASE.looking), { position: new Vec3(0.5, 62, 0.5) })
  const face = facing(dragon)
  const ahead = placeToFight(sittingBot(0.5 + face.x * 12, 0.5 + face.z * 12), dragon)
  assert.ok(Math.abs(across(ahead, new Vec3(0.5, 0, 0.5)) - 4.5) < 0.1, `round to its side first: ${ahead}`)
  const beside = placeToFight(sittingBot(0.5 + face.z * 12, 0.5 + face.x * 12), dragon)
  assert.ok(across(beside, new Vec3(0.5, 0, 0.5)) < 2.6, `straight in: ${beside}`)
  assert.deepEqual(placeToFight(sittingBot(beside.x + 0.2, beside.z, 58), dragon), beside)
})

test("with its breath in the fountain: goes round to its flank, and nowhere if that's in it too", () => {
  const dragon = Object.assign(dragonAt(0, PHASE.looking), { position: new Vec3(0.5, 62, 0.5) })
  const face = facing(dragon)
  const bot = sittingBot(0.5 - face.x * 9, 0.5 - face.z * 9)
  const some = { position: new Vec3(0.5 + face.x * 3, 59, 0.5 + face.z * 3), radius: 2 }
  const clean = placeToFight(bot, dragon, [some])
  assert.ok(across(clean, new Vec3(0.5, 0, 0.5)) < 2.6 && !inBreath(bot, clean, [some]), `a clean spot in there: ${clean}`)
  const cloud = { position: new Vec3(0.5 + face.x * 2, 59, 0.5 + face.z * 2), radius: 4.8 }
  const spot = placeToFight(bot, dragon, [cloud])
  assert.ok(across(spot, new Vec3(0.5, 0, 0.5)) > 4, `outside: ${spot}`)
  assert.equal(inBreath(bot, spot, [cloud]), false)
  assert.equal(placeToFight(bot, dragon, [{ position: new Vec3(0.5, 59, 0.5), radius: 9 }]), null)
})

test('waits well off while it circles, comes in when it comes down, and out from behind a pillar if it is looking for us', () => {
  const out = (x, phase, opts) => {
    const spot = placeToWait(sittingBot(x, 0.5), phase, opts)
    return spot && Math.round(across(spot, new Vec3(0.5, 0, 0.5)))
  }
  assert.equal(out(12.5, PHASE.circling), 26)
  assert.equal(out(28.5, PHASE.circling), null, 'near enough')
  assert.equal(out(26.5, PHASE.approaching), 12)
  assert.equal(out(14.5, PHASE.landing), null)
  assert.equal(out(26.5, PHASE.strafing), null)
  assert.equal(out(26.5, PHASE.strafing, { hidden: true }), 12)
  assert.equal(out(0.5, PHASE.takingOff), 26, 'right in the middle: any way out')
})

test('waits while it flies, hits it while it sits, and knows when it is dead', { timeout: 20_000 }, async () => {
  const bot = new EventEmitter()
  const dragon = dragonAt(0, PHASE.circling)
  const set = (values) => Object.assign(dragon, { metadata: meta('ender_dragon', values) })
  const hits = []
  const said = []
  const steppedOut = []
  const calledAway = new AbortController()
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
    pathfinder: {
      setGoal: (goal) => { if (goal) bot.entity.position = new Vec3(goal.x, 61, goal.z) },
      goto: async () => {
        steppedOut.push({ said: [...said], slain: endState().slain })
        if (steppedOut.length === 2) calledAway.abort()
        calledAway.signal.throwIfAborted()
      }
    },
    findBlock: () => null,
    blockAt: podium,
    attack: (part) => { hits.push(part.id); if (hits.length === 3) set({ phase: PHASE.dying, health: 0 }) }
  })
  noteEnd({ slain: false })
  const fight = slayDragon(bot, { say: (line) => said.push(line) })
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.deepEqual(hits, [], 'out of reach in the air')
  set({ phase: PHASE.looking, health: 200 })
  await fight
  assert.equal(hits.length, 3)
  assert.equal(endState().slain, true)
  // Once that's noted the job counts as done, and it gets called off: it never said so, and stayed in the fountain.
  assert.deepEqual(steppedOut, [{ said: ['I killed the ender dragon!'], slain: false }], 'says so and steps out, and only then notes it')
  noteEnd({ slain: false })
  await assert.rejects(slayDragon(bot, { signal: calledAway.signal }))
  assert.equal(endState().slain, true, 'called away on the way out: it knows all the same')
  noteEnd({ slain: false })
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
  const bot = { registry, game: { dimension: 'the_end' }, entity: { position: new Vec3(1.5, 62, 8.5) }, entities: { 50: dragon }, blockAt: podium }
  bot.pathfinder = { setGoal () {}, goto: async (goal) => { bot.went = goal } }
  assert.equal(headNear(bot), dragon)
  await clearOfHead(bot, dragon)
  assert.ok(Math.hypot(bot.went.x - 0.5, bot.went.z - 0.5) > 10, 'further out')
  assert.ok(bot.went.z < 0.5, 'and round to its side: straight out is where its breath comes down')
  bot.entity.position = new Vec3(0.5, 62, 5.5)
  await clearOfHead(bot, dragon)
  assert.ok(bot.went.z < 1, 'in close: round behind it')
  bot.entity.position = new Vec3(-6, 62, 0.5)
  assert.equal(headNear(bot), null, 'at its side')
  bot.entity.position = new Vec3(0.5, 62, 13)
  assert.equal(headNear(bot), null, 'well off in front of it')
  dragon.metadata = meta('ender_dragon', { phase: PHASE.roaring, health: 200 })
  assert.equal(headNear(bot), dragon, "but not when it's about to breathe there")
  bot.entity.position = new Vec3(0.5, 58, -1.5)
  assert.equal(headNear(bot), null, 'in under it: fine')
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
