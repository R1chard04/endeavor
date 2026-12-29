// Going back for its things after dying. Fake bot, no server.

import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { watchDeaths, thingsToFetch, shouldFetch, fetchThings, clockRuns, lostForGood, worthFetching } = await import('../src/survival/belongings.js')
const { loadState, saveState } = await import('../src/state.js')
const { buildGoals } = await import('../src/brain/goals.js')
const registry = minecraftData(MC_VERSION)

beforeEach(() => rmSync(process.env.ENDEAVOR_STATE, { force: true }))

const KIT = [{ name: 'iron_sword', count: 1 }, { name: 'cooked_beef', count: 9 }]
const SECOND = 20 // ticks

/** Out in the open, at `at`. Walking gets it there at once, 2.5 blocks a second later by the world's clock. */
function fakeBot (at, items = KIT) {
  const bot = Object.assign(new EventEmitter(), {
    _client: new EventEmitter(),
    registry,
    game: { dimension: 'overworld', minY: -64 },
    time: { age: 1000, timeOfDay: 6000, time: 6000 },
    entity: { position: at.clone(), height: 1.8, yaw: 0 },
    entities: {},
    food: 20,
    health: 20,
    said: [],
    went: [],
    blockAt: (p) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p.floored() }),
    findBlock: () => null,
    findBlocks: () => [],
    setControlState () {}
  })
  bot.inventory = { slots: [], items: () => bot.inventory.slots.slice(9).filter(Boolean), emptySlotCount: () => 30 }
  bot.carry = (list) => { bot.inventory.slots = [...Array(9).fill(null), ...list] }
  bot.carry(items)
  bot.pass = (ticks) => { for (let t = 0; t < ticks; t += SECOND) { bot.time.age += SECOND; bot.emit('time') } }
  bot.pathfinder = {
    setGoal () {},
    goto: async (goal) => {
      const from = bot.entity.position.clone()
      const to = goal.left !== undefined ? from.plus(new Vec3(goal.x - from.x, 0, goal.z - from.z).scaled(1 - goal.left / Math.hypot(goal.x - from.x, goal.z - from.z))) : new Vec3(goal.x, goal.y ?? from.y, goal.z)
      bot.went.push(to)
      bot.pass(Math.round(from.distanceTo(to) / 2.5 * SECOND))
      await new Promise((resolve) => setImmediate(resolve))
      bot.entity.position = to
      for (const e of Object.values(bot.entities)) {
        if (e.position.distanceTo(to) > 1.5) continue
        delete bot.entities[e.id]
        bot.carry([...bot.inventory.items(), e.getDroppedItem()])
        bot.emit('entityGone', e)
      }
    }
  }
  bot.belongings = watchDeaths(bot, { simulationDistance: 8, say: (line) => bot.said.push(line) })
  return bot
}

/** It dies here, drops everything it had (unless `kept`), and is back at `back`. */
async function die (bot, back, { message = 'death.attack.mob', kept = false } = {}) {
  const at = bot.entity.position.clone()
  bot._client.emit('death_combat_event', { playerId: 1, message: { type: 'compound', value: { translate: { type: 'string', value: message } } } })
  const items = bot.inventory.items()
  if (!kept) {
    bot.carry([])
    items.forEach((item, i) => { bot.entities[100 + i] = { id: 100 + i, name: 'item', position: at.offset(2 * i, 0, 1), getDroppedItem: () => item } })
  }
  bot.emit('death')
  bot.entity.position = back.clone()
  return bot.belongings.settle()
}
const HOME = new Vec3(0.5, 64, 0.5)

test('dies and drops its things: notes where, goes back, picks them up, and forgets about it', async () => {
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  assert.equal(await die(bot, HOME), true)
  assert.deepEqual(bot.said, ["I dropped my things at (90, 64, 0): I'll go back for them"])
  assert.equal(shouldFetch(bot), true)
  await fetchThings(bot, { say: (line) => bot.said.push(line) })
  assert.deepEqual(bot.inventory.items().map((i) => i.name).sort(), ['cooked_beef', 'iron_sword'])
  assert.equal(bot.said.at(-1), 'Got my things back')
  assert.equal(thingsToFetch(bot), null)
  assert.equal(loadState().dropped, undefined)
})

test('it is the first thing it does when it plays on its own', async () => {
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  await die(bot, HOME)
  assert.equal(buildGoals(bot, { gather: {}, log () {}, say () {} }).find((g) => !g.isDone()).name, 'get my things back')
})

test('nothing to go back for: kept it all (keep_inventory), had nothing, or only junk', async () => {
  const kept = fakeBot(new Vec3(90.5, 64, 0.5))
  assert.equal(await die(kept, HOME, { kept: true }), false)
  for (const items of [[], [{ name: 'gravel', count: 40 }, { name: 'rotten_flesh', count: 3 }]]) {
    const bot = fakeBot(new Vec3(90.5, 64, 0.5), items)
    assert.equal(await die(bot, HOME), false)
    assert.deepEqual(bot.said, [])
  }
  assert.equal(worthFetching([{ name: 'gravel', count: 40 }, { name: 'iron_ingot', count: 1 }]), true)
})

test('died in lava, or fell into the void: does not go back, and says why', async () => {
  for (const [message, why] of [['death.attack.lava', /burned in the lava/], ['death.attack.lava.player', /burned in the lava/], ['death.attack.outOfWorld', /fell into the void/]]) {
    const bot = fakeBot(new Vec3(90.5, 64, 0.5))
    assert.equal(await die(bot, HOME, { message }), false)
    assert.match(bot.said[0], why)
    assert.equal(thingsToFetch(bot), null)
  }
  // Whatever finished it off: in lava, or on its way down, they're gone all the same.
  const inLava = fakeBot(HOME)
  inLava.entity.isInLava = true
  assert.match(lostForGood(inLava, 'death.attack.fireball'), /lava/)
  assert.match(lostForGood(fakeBot(new Vec3(0, -90, 0)), null), /void/)
  assert.equal(lostForGood(fakeBot(HOME), 'death.attack.onFire'), null, 'burning, but not in lava')
})

test('their 5 minutes only run while that place is loaded', async () => {
  const bot = fakeBot(new Vec3(400.5, 64, 0.5))
  await die(bot, HOME)
  assert.equal(clockRuns(bot, thingsToFetch(bot)), false)
  bot.pass(3600 * SECOND)
  assert.ok(thingsToFetch(bot).age < 10 * SECOND, 'an hour later, far off: as good as new')
  bot.entity.position.x = 280 // 8 chunks away
  assert.equal(clockRuns(bot, thingsToFetch(bot)), true)
  bot.pass(100 * SECOND)
  assert.ok(Math.abs(thingsToFetch(bot).age - 100 * SECOND) < 10 * SECOND)
  bot.game.dimension = 'the_nether'
  bot.pass(600 * SECOND)
  assert.ok(thingsToFetch(bot), 'nor from the Nether')
  bot.game.dimension = 'overworld'
  bot.pass(201 * SECOND)
  assert.equal(thingsToFetch(bot), null)
  assert.match(bot.said.at(-1), /gone by now/)
})

test("can't get there within the 5 minutes: does not set off", async () => {
  const bot = fakeBot(new Vec3(100.5, 64, 0.5))
  await die(bot, HOME)
  bot.pass(270 * SECOND) // 30 seconds left, for 100 blocks
  await fetchThings(bot, { say: (line) => bot.said.push(line) })
  assert.deepEqual(bot.went, [])
  assert.match(bot.said.at(-1), /within their 5 minutes/)
  assert.equal(thingsToFetch(bot), null)
  // Far down, with their time running from the start.
  const deep = fakeBot(new Vec3(100.5, -190, 0.5))
  deep.game.minY = -256
  assert.equal(await die(deep, HOME), false)
  assert.match(deep.said[0], /can't get there within 5 minutes/)
  // But 2000 blocks off, their time only starts once it's nearly there.
  const far = fakeBot(new Vec3(2000.5, 64, 0.5))
  assert.equal(await die(far, HOME), true)
})

test("their time's up while it is still on its way: stops there", async () => {
  const bot = fakeBot(new Vec3(100.5, 64, 0.5))
  await die(bot, HOME)
  const { goto } = bot.pathfinder
  bot.pathfinder.goto = async (goal) => { bot.pass(200 * SECOND); await goto(goal) } // (it takes far longer than it thought)
  await fetchThings(bot, { say: (line) => bot.said.push(line) })
  assert.match(bot.said.at(-1), /gone by now/)
  assert.ok(bot.entity.position.x < 90)
})

test('far away at night, or starving with nothing to eat: first things first. With their time running it goes anyway', async () => {
  const far = fakeBot(new Vec3(400.5, 64, 0.5))
  await die(far, HOME)
  assert.equal(shouldFetch(far), true)
  far.time.timeOfDay = 15000
  assert.equal(shouldFetch(far), false)
  far.time.timeOfDay = 1000
  far.food = 4
  assert.equal(shouldFetch(far), false)
  far.entity.position.x = 300
  far.time.timeOfDay = 15000
  assert.equal(shouldFetch(far), true)
})

test('somebody got there first: looks, says so, and gets on with it', async () => {
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  await die(bot, HOME)
  bot.entities = {}
  await fetchThings(bot, { say: (line) => bot.said.push(line) })
  assert.match(bot.said.at(-1), /aren't at \(90, 64, 0\) any more/)
  assert.equal(thingsToFetch(bot), null)
})

test('walks over its things before it has looked for them: it did get them back', async () => {
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  await die(bot, HOME)
  const { goto } = bot.pathfinder
  bot.pathfinder.goto = async (goal) => {
    await goto(goal)
    if (bot.entity.position.x < 70) return
    bot.carry(Object.values(bot.entities).map((e) => e.getDroppedItem()))
    bot.entities = {}
  }
  await fetchThings(bot, { say: (line) => bot.said.push(line) })
  assert.equal(bot.said.at(-1), 'Got my things back')
})

test('dies again on the way back: tries again, but not for ever', async () => {
  const bot = fakeBot(new Vec3(400.5, 64, 0.5))
  await die(bot, HOME)
  const { goto } = bot.pathfinder
  for (let i = 1; i <= 3; i++) {
    const killed = new AbortController()
    bot.pathfinder.goto = async (goal) => { await goto(goal); killed.abort(); throw new Error('dead') }
    await assert.rejects(fetchThings(bot, { signal: killed.signal }))
    assert.equal(await die(bot, HOME), i < 3, `death ${i} on the way`)
  }
  assert.match(bot.said.at(-1), /died 3 times trying/)
})

test("no way to get there: gives up after a few tries, and an unknown way into the Nether counts as one", async () => {
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  bot.game.dimension = 'the_nether'
  await die(bot, HOME)
  bot.game.dimension = 'overworld'
  for (let i = 1; i <= 4; i++) {
    assert.ok(thingsToFetch(bot), `try ${i}`)
    await assert.rejects(fetchThings(bot, { say: (line) => bot.said.push(line) }), /can't find a Nether portal/)
  }
  assert.equal(thingsToFetch(bot), null)
  assert.match(bot.said.at(-1), /can't get to my things/)
})

test('the rest of what it remembers stays as it is', async () => {
  saveState({ bed: { x: 1, y: 2, z: 3 } })
  const bot = fakeBot(new Vec3(90.5, 64, 0.5))
  await die(bot, HOME)
  assert.deepEqual(loadState().bed, { x: 1, y: 2, z: 3 })
  await fetchThings(bot)
  assert.deepEqual(loadState(), { bed: { x: 1, y: 2, z: 3 } })
})
