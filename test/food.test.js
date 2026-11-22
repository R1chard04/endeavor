// Getting food: any animal will do, raw meat gets cooked, pets are left alone.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import { getFood } from '../src/skills/food.js'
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
  assert.equal(count, 4)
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
