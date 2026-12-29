// Getting food: any animal will do, raw meat gets cooked, pets are left alone.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { getFood, cookableHere } from '../src/skills/food.js'
import { isNamed } from '../src/skills/hunt.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)

function fakeBot (items = {}) {
  return { registry, inventory: { items: () => Object.entries(items).map(([name, count]) => ({ name, count })) } }
}

function spy () {
  const calls = []
  return { calls, huntAnimals: async (...args) => { calls.push(['hunt', ...args.slice(1, 4)]) }, cook: async (...args) => { calls.push(['cook', ...args.slice(2, 4)]) } }
}

test('hunts whatever food animal is about, not just cows', async () => {
  const deps = spy()
  await getFood(fakeBot(), {}, {}, deps)
  const [[kind, animals, meats, count]] = deps.calls
  assert.equal(kind, 'hunt')
  for (const animal of ['cow', 'pig', 'sheep', 'chicken', 'rabbit']) assert.ok(animals.includes(animal), animal)
  assert.deepEqual(meats.sort(), ['beef', 'chicken', 'mutton', 'porkchop', 'rabbit'])
  assert.ok(!animals.includes('hoglin'), 'those only live in the Nether')
  assert.equal(count, 8)
})

test('a few pieces of meat, and more animals right here: those first, then cook it all together', async () => {
  const pig = { name: 'pig', position: new Vec3(10, 64, 0), metadata: [] }
  const where = { entity: { position: new Vec3(0, 64, 0) }, entities: { 1: pig }, food: 18 }
  const does = async (items, more = {}) => {
    const deps = spy()
    await getFood({ ...fakeBot(items), ...where, ...more }, {}, {}, deps)
    return [deps.calls[0][0], deps.calls[0].at(-1)]
  }
  assert.deepEqual(await does({ beef: 3 }), ['hunt', 5])
  assert.deepEqual(await does({ beef: 3, porkchop: 5 }), ['cook', 3], 'a furnace load')
  assert.deepEqual(await does({ beef: 3 }, { food: 6 }), ['cook', 3], 'hungry, with nothing else to eat')
  assert.deepEqual(await does({ beef: 3, cooked_beef: 2 }, { food: 6 }), ['hunt', 5], 'hungry, but it has something')
  assert.deepEqual(await does({ beef: 3 }, { entities: {} }), ['cook', 3], 'no more about')
})

test('in the Nether it only cooks if it has all it takes on it', () => {
  const plan = (types) => () => ({ ok: true, steps: types.map((type) => ({ type })) })
  const bot = fakeBot({ porkchop: 3 })
  assert.equal(cookableHere(bot, {}, plan(['craft', 'smelt'])), true)
  assert.equal(cookableHere(bot, {}, plan(['collect', 'smelt'])), false, 'no going off to find coal')
  assert.equal(cookableHere(bot, {}, () => ({ ok: false, reason: '?' })), false)
  assert.equal(cookableHere(fakeBot(), {}, plan(['smelt'])), false, 'nothing to cook')
})

test('cooks the raw meat it has, whatever kind it is', async () => {
  const deps = spy()
  await getFood(fakeBot({ porkchop: 3, cooked_porkchop: 1 }), {}, {}, deps)
  assert.deepEqual(deps.calls, [['cook', 'cooked_porkchop', 4]])
})

test("leaves name-tagged animals alone (someone's pet)", () => {
  const nameAt = registry.entitiesByName.pig.metadataKeys.indexOf('custom_name')
  const named = { name: 'pig', metadata: [] }
  named.metadata[nameAt] = { text: 'Bacon' }
  assert.equal(isNamed(fakeBot(), named), true)
  assert.equal(isNamed(fakeBot(), { name: 'pig', metadata: [] }), false)
})
