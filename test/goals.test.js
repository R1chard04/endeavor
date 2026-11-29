// Stage 6's goals in order: ready the trip, go, rods, pearls, home. And
// the overworld's goals wait while we're in the Nether. Fake bot, no server.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { buildGoals, likeliestBoat, blazeRodsWorth, pearlsWorth } = await import('../src/brain/goals.js')
const registry = minecraftData(MC_VERSION)

// Everything stages 1-5 ask for, a lit portal in sight, daytime.
const KIT = {
  wooden_pickaxe: 1, stone_pickaxe: 1, iron_pickaxe: 1, diamond_pickaxe: 1, stone_sword: 1, iron_sword: 1,
  red_bed: 1, torch: 10, water_bucket: 1, flint_and_steel: 1,
  iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, iron_boots: 1, shield: 1, cooked_beef: 6
}

function fakeBot ({ items = {}, dimension = 'overworld' } = {}) {
  const all = { ...KIT, ...items }
  return {
    registry,
    game: { dimension },
    time: { timeOfDay: 6000, time: 6000 },
    food: 20,
    entity: { position: { x: 0, y: 64, z: 0 } },
    inventory: {
      items: () => Object.entries(all).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })),
      slots: {}
    },
    getEquipmentDestSlot: () => 5,
    findBlock: ({ matching }) => (matching === registry.blocksByName.nether_portal.id && dimension === 'overworld' ? { position: { x: 5, y: 64, z: 0 } } : null),
    findBlocks: () => []
  }
}

const next = (bot) => buildGoals(bot, { gather: {}, log: () => {}, say: () => {} }).find((g) => !g.isDone())?.name ?? null

test('readies the Nether trip first: gold to wear, a boat, blocks, food', () => {
  assert.equal(next(fakeBot()), 'make golden boots')
  assert.equal(next(fakeBot({ items: { golden_boots: 1 } })), 'make a boat')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1 } })), 'gather blocks for the Nether')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 64 } })), 'stock up on food for the Nether')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 64, cooked_beef: 8 } })), 'go to the Nether')
})

const READY = { golden_boots: 1, oak_boat: 1, cobblestone: 64, cooked_beef: 8 }

test('in the Nether: blaze rods, then ender pearls, then home', () => {
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: READY })), 'make 7 blaze rods')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 7 } })), 'make 12 ender pearls')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })), 'come home from the Nether')
  assert.equal(next(fakeBot({ items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })), null, 'home with the lot: stage 6 done')
})

test('in the Nether, the overworld goals wait (a used-up torch is no reason to look for coal there)', () => {
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, torch: 0, iron_sword: 0 } })), 'make 7 blaze rods')
})

test('low on food in the Nether: home for more', () => {
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, cooked_beef: 1 } })), 'go home for food')
})

test("powder and eyes of ender count toward what they're made of", () => {
  assert.equal(blazeRodsWorth(fakeBot({ items: { blaze_rod: 3, blaze_powder: 4, ender_eye: 2 } })), 6)
  assert.equal(pearlsWorth(fakeBot({ items: { ender_pearl: 9, ender_eye: 3 } })), 12)
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 6, blaze_powder: 2 } })), 'make 12 ender pearls')
})

test("once there's a full set, it doesn't go back for a boat or golden boots", () => {
  assert.equal(next(fakeBot({ items: { blaze_rod: 7, ender_pearl: 12 } })), null)
})

test('a boat from the wood it has most of', () => {
  assert.equal(likeliestBoat(fakeBot({ items: { spruce_planks: 3, birch_log: 2 } })), 'birch_boat')
  assert.equal(likeliestBoat(fakeBot()), 'oak_boat')
})

test("in the overworld, rods and pearls wait for the trip (they used to fail there, one after the other)", () => {
  // The trip itself failed for now (the brain skips a goal while it waits to retry it).
  const goals = buildGoals(fakeBot({ items: READY }), { gather: {}, log: () => {}, say: () => {} })
  const after = goals.slice(goals.findIndex((g) => g.name === 'go to the Nether') + 1).filter((g) => !g.isDone()).map((g) => g.name)
  assert.deepEqual(after, [])
})

test('not off to the Nether without enough food and blocks to stay alive there', async () => {
  const bot = fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 8, cooked_beef: 8 } })
  const trip = buildGoals(bot, { gather: {}, log: () => {}, say: () => {} }).find((g) => g.name === 'go to the Nether')
  await assert.rejects(trip.run(), /not ready for the Nether: I need more blocks/)
})
