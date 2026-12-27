// Night: when it counts as night (overworld only), when it's safe to go to
// bed, and when the bot goes to bed by itself. Fake bot, no server.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import { isNight, nightNumber, danger, sleepInBed, fetchBed, bedLeftBehind, hasBed } from '../src/skills/night.js'
import { loadState, saveState } from '../src/state.js'
import { Bedtime } from '../src/survival/bedtime.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const MIDNIGHT = 18000
const NOON = 6000

function fakeBot ({ dimension = 'overworld', timeOfDay = MIDNIGHT, day = 3, mobs = [], items = ['red_bed'], inWater = false } = {}) {
  const bot = new EventEmitter()
  bot.registry = registry
  bot.game = { dimension }
  bot.time = { timeOfDay, time: day * 24000 + timeOfDay }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), isInWater: inWater, isInLava: false }
  bot.health = 20
  bot.isSleeping = false
  bot.inventory = { items: () => items.map((name) => ({ name, count: 1 })) }
  bot.findBlock = () => null
  bot.blockAt = (pos) => ({ name: inWater && pos.y < 65 ? 'water' : pos.y < 64 ? 'grass_block' : 'air', position: pos })
  bot.nearestEntity = (match) => mobs.find(match) ?? null
  return bot
}

const zombie = (x) => ({ name: 'zombie', type: 'hostile', position: new Vec3(x, 64, 0.5) })

function bedtime (bot, { idle = true } = {}) {
  const said = []
  const ran = []
  const tasks = { run: async (name) => { ran.push(name) } }
  const b = new Bedtime(bot, { tasks, isIdle: () => idle, log: () => {}, say: (t) => said.push(t) })
  return { b, said, ran }
}

test('night is only in the overworld (beds explode in the Nether and the End)', () => {
  assert.equal(isNight(fakeBot()), true)
  assert.equal(isNight(fakeBot({ timeOfDay: NOON })), false)
  assert.equal(isNight(fakeBot({ dimension: 'the_nether' })), false)
  assert.equal(isNight(fakeBot({ dimension: 'the_end' })), false)
})

test('one night keeps its number past midnight, the next one gets a new one', () => {
  const evening = nightNumber(fakeBot({ timeOfDay: 13000, day: 3 }))
  assert.equal(nightNumber(fakeBot({ timeOfDay: 23000, day: 3 })), evening)
  assert.equal(nightNumber(fakeBot({ timeOfDay: 13000, day: 4 })), evening + 1)
})

test('not safe to settle down with a monster close by, or in water', () => {
  assert.match(danger(fakeBot({ mobs: [zombie(8)] })), /zombie/)
  assert.equal(danger(fakeBot({ mobs: [zombie(20)] })), null)
  assert.match(danger(fakeBot({ inWater: true })), /water/)
})

test('refuses to sleep in the Nether', async () => {
  await assert.rejects(sleepInBed(fakeBot({ dimension: 'the_nether' })), /no night in the Nether, and beds explode/)
})

test('goes to bed by itself at night when idle and safe', () => {
  const { b, ran } = bedtime(fakeBot())
  b.check()
  assert.deepEqual(ran, ['sleep for the night'])
})

test("doesn't go to bed in the day, in the Nether, while busy, or with a monster near", () => {
  for (const [bot, idle] of [
    [fakeBot({ timeOfDay: NOON }), true],
    [fakeBot({ dimension: 'the_nether' }), true],
    [fakeBot(), false],
    [fakeBot({ mobs: [zombie(6)] }), true]
  ]) {
    assert.equal(bedtime(bot, { idle }).b.shouldSleep(), false)
  }
})

test('!stop keeps it up for the rest of the night, not the next one', () => {
  const bot = fakeBot()
  const { b } = bedtime(bot)
  b.stayUpTonight()
  assert.equal(b.shouldSleep(), false)
  bot.time = { timeOfDay: 13000, time: 4 * 24000 + 13000 } // the next evening
  assert.equal(b.shouldSleep(), true)
})

test("says once a night that it has no bed, and doesn't dig in by itself", () => {
  const { b, said, ran } = bedtime(fakeBot({ items: [] }))
  b.check()
  b.check()
  assert.equal(said.length, 1)
  assert.match(said[0], /don't have a bed/)
  assert.deepEqual(ran, [])
})

/** A bot that puts its bed down and sleeps; packing it up, the bed breaks but the item is left on the ground. */
function sleeperBot () {
  const items = ['red_bed']
  const bot = fakeBot({ items })
  const blocks = new Map()
  const key = (p) => `${p.x},${p.y},${p.z}`
  const blockAt = bot.blockAt
  Object.assign(bot, {
    entities: {},
    heldItem: null,
    blockAt: (pos) => {
      const name = blocks.get(key(pos)) ?? blockAt(pos).name
      return { name, type: registry.blocksByName[name].id, position: pos, boundingBox: name === 'air' ? 'empty' : 'block' }
    },
    isABed: (block) => Boolean(block?.name.endsWith('_bed')),
    equip: async () => {},
    placeBlock: async (ground) => {
      const foot = ground.position.offset(0, 1, 0)
      blocks.set(key(foot), 'red_bed')
      blocks.set(key(foot.offset(Math.sign(foot.x), 0, 0)), 'red_bed')
      items.pop()
    },
    sleep: async () => { bot.isSleeping = true },
    wake: async () => { bot.isSleeping = false },
    // (Walking onto an item picks it up.)
    pathfinder: { goto: async (goal) => { if (goal.entity) { delete bot.entities[goal.entity.id]; items.push('red_bed') } }, setGoal () {} },
    collectBlock: {
      cancelTask: async () => {},
      collect: async (thing) => {
        blocks.clear()
        bot.entities[9] = { id: 9, name: 'item', isValid: true, position: thing.position.offset(0.5, 0, 0.5), getDroppedItem: () => ({ name: 'red_bed' }) }
        throw new Error('The goal was changed')
      }
    }
  })
  return bot
}

test('woken by a zombie, with no time to pick its bed up: goes back for it (it went off to find sheep for another)', async () => {
  const bot = sleeperBot()
  const zombieComes = new AbortController()
  setTimeout(() => zombieComes.abort(new Error('fight zombie')), 100)
  await assert.rejects(sleepInBed(bot, { signal: zombieComes.signal }), /fight zombie/)
  assert.equal(hasBed(bot), false)
  assert.equal(bedLeftBehind(bot), true)
  assert.equal(await fetchBed(bot), true)
  assert.equal(hasBed(bot), true)
  assert.equal(bedLeftBehind(bot), false)
})

test("the bed it left is gone when it gets back: doesn't look for it again", async () => {
  const bot = sleeperBot()
  const zombieComes = new AbortController()
  setTimeout(() => zombieComes.abort(new Error('fight zombie')), 100)
  await assert.rejects(sleepInBed(bot, { signal: zombieComes.signal }))
  bot.entities = {}
  assert.equal(await fetchBed(bot), false)
  assert.equal(bedLeftBehind(bot), false)
})

test('remembers the bed it left over a restart', async () => {
  const bot = sleeperBot()
  const zombieComes = new AbortController()
  setTimeout(() => zombieComes.abort(new Error('fight zombie')), 100)
  await assert.rejects(sleepInBed(bot, { signal: zombieComes.signal }))
  const again = sleeperBot() // a new bot, same state file
  again.inventory.items = () => []
  assert.equal(bedLeftBehind(again), true)
  saveState({ portals: { overworld: { x: 1, y: 2, z: 3 } }, bed: loadState().bed })
  again.entities = {}
  assert.equal(await fetchBed(again), false, "(it's gone, in this test)")
  assert.deepEqual(loadState(), { portals: { overworld: { x: 1, y: 2, z: 3 } } }, 'forgets the bed, and only that')
})

test('a bed left very far away: finds sheep instead of walking back', async () => {
  saveState({ bed: { x: 900, y: 64, z: 0 } })
  const bot = sleeperBot()
  bot.inventory.items = () => []
  bot.pathfinder.goto = async () => { throw new Error("shouldn't go") }
  assert.equal(await fetchBed(bot), false)
  assert.equal(bedLeftBehind(bot), false)
})
