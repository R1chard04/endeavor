// Stage 6's goals in order: ready the trip, go, rods, pearls, home. And
// the overworld's goals wait while we're in the Nether. Fake bot, no server.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { MC_VERSION } from '../src/config.js'

process.env.ENDEAVOR_STATE = join(mkdtempSync(join(tmpdir(), 'endeavor-test-')), 'state.json')
const { buildGoals, likeliestBoat, blazeRodsWorth, pearlsWorth } = await import('../src/brain/goals.js')
const { noteEnd } = await import('../src/nether/travel.js')
const registry = minecraftData(MC_VERSION)

// Everything stages 1-5 ask for, a lit portal in sight, daytime.
const KIT = {
  wooden_pickaxe: 1, stone_pickaxe: 1, iron_pickaxe: 1, diamond_pickaxe: 1, stone_sword: 1, iron_sword: 1,
  red_bed: 1, torch: 10, water_bucket: 1, flint_and_steel: 1,
  iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, iron_boots: 1, shield: 1, cooked_beef: 20
}

function fakeBot ({ items = {}, dimension = 'overworld' } = {}) {
  const all = { ...KIT, ...items }
  return {
    registry,
    game: { dimension },
    time: { timeOfDay: 6000, time: 6000 },
    food: 20,
    entities: {},
    health: 20,
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: () => null,
    inventory: {
      items: () => Object.entries(all).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })),
      slots: {}
    },
    getEquipmentDestSlot: () => 5,
    findBlock: ({ matching }) => (matching === registry.blocksByName.nether_portal.id && dimension === 'overworld' ? { position: { x: 5, y: 64, z: 0 } } : null),
    findBlocks: () => []
  }
}

/** `failed`: goals it has just tried, and leaves for a while. */
const next = (bot, failed = []) => buildGoals(bot, { gather: {}, log: () => {}, say: () => {} }).find((g) => !failed.includes(g.name) && !g.isDone())?.name ?? null

test('readies the Nether trip first: gold to wear, a boat, blocks, food', () => {
  assert.equal(next(fakeBot()), 'make golden boots')
  assert.equal(next(fakeBot({ items: { golden_boots: 1 } })), 'make a boat')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1 } })), 'gather blocks for the Nether')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 64 } })), 'go to the Nether')
  // Not enough animals about for plenty: this much at least.
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 64, cooked_beef: 6 } }), ['gather plenty of food']), 'stock up on food for the Nether')
  assert.equal(next(fakeBot({ items: { golden_boots: 1, oak_boat: 1, cobblestone: 64, cooked_beef: 8 } }), ['gather plenty of food']), 'go to the Nether')
})

test('a few steaks first, then a bed, then plenty of food: 20 steaks, and more once half of that is gone', () => {
  assert.equal(next(fakeBot({ items: { cooked_beef: 4, red_bed: 0 } })), 'stock up on food')
  assert.equal(next(fakeBot({ items: { cooked_beef: 5, red_bed: 0 } })), 'make a bed')
  assert.equal(next(fakeBot({ items: { cooked_beef: 5, torch: 0 } })), 'gather plenty of food')
  assert.equal(next(fakeBot({ items: { cooked_beef: 19, torch: 0 } })), 'gather plenty of food')
  assert.equal(next(fakeBot({ items: { cooked_beef: 20, torch: 0 } })), 'make torches')
  const bot = fakeBot({ items: { cooked_beef: 20, torch: 0 } })
  const goals = buildGoals(bot, { gather: {}, log: () => {}, say: () => {} })
  const with_ = (beef) => { bot.inventory = fakeBot({ items: { cooked_beef: beef, torch: 0 } }).inventory; return goals.find((g) => !g.isDone())?.name }
  assert.deepEqual([20, 14, 10, 9, 12, 20].map(with_), ['make torches', 'make torches', 'make torches', 'gather plenty of food', 'gather plenty of food', 'make torches'])
})

test('deep down in a mine: only up again for food once there are just a few steaks left', () => {
  const mine = (beef) => {
    const bot = fakeBot({ items: { cooked_beef: beef, torch: 0 } })
    // Solid ground up to y = 63, but for the tunnel it's in at y = 10.
    bot.game.minY = -64
    bot.game.height = 384
    bot.entity.position = new Vec3(0.5, 10, 0.5)
    bot.blockAt = (p) => {
      const open = p.y > 63 || (p.y >= 10 && p.y <= 11)
      return { name: open ? 'air' : 'stone', boundingBox: open ? 'empty' : 'block', position: p.floored() }
    }
    return bot
  }
  assert.equal(next(mine(6)), 'make torches')
  assert.equal(next(mine(4)), 'stock up on food')
})

test('no animals to be found: carries on with what it has, if that is a fair amount', async () => {
  const bot = fakeBot({ items: { cooked_beef: 11, torch: 0 } })
  bot.inventory.emptySlotCount = () => 30
  Object.assign(bot, { nearestEntity: () => null, on () {}, removeListener () {} })
  bot.pathfinder = { goto: async () => {}, stop () {}, setGoal () {} }
  bot.stopDigging = () => {}
  const goals = buildGoals(bot, { gather: {}, log: () => {}, say: () => {} })
  const now = () => goals.find((g) => !g.isDone())
  assert.equal(now().name, 'gather plenty of food')
  await now().run()
  assert.equal(now().name, 'make torches')
  bot.inventory = { ...fakeBot({ items: { cooked_beef: 7, torch: 0 } }).inventory, emptySlotCount: () => 30 }
  await assert.rejects(now().run(), /couldn't find any animals/)
})

const READY = { golden_boots: 1, oak_boat: 1, cobblestone: 64, cooked_beef: 20 }

test('in the Nether: blaze rods, then ender pearls, then home', () => {
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: READY })), 'make 7 blaze rods')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 7 } })), 'make 12 ender pearls')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })), 'make 12 ender pearls', 'two to spare, while it is there')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 7, ender_pearl: 14 } })), 'come home from the Nether')
  assert.equal(next(fakeBot({ items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })), 'make 12 eyes of ender', 'home with twelve: enough, stage 7')
})

test('in the Nether, the overworld goals wait (a used-up torch is no reason to look for coal there)', () => {
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, torch: 0, iron_sword: 0 } })), 'make 7 blaze rods')
})

test('low on food in the Nether: hoglins, or else home for more', () => {
  const low = fakeBot({ dimension: 'the_nether', items: { ...READY, cooked_beef: 2 } })
  assert.equal(next(low), 'hunt hoglins for food')
  assert.equal(next(low, ['hunt hoglins for food']), 'go home for food')
  low.health = 8
  assert.equal(next(low), 'go home for food', 'not up to fighting one')
  // Still a bit left: looks for hoglins, but doesn't go all the way home yet.
  const some = fakeBot({ dimension: 'the_nether', items: { ...READY, cooked_beef: 4 } })
  assert.equal(next(some), 'hunt hoglins for food')
  assert.equal(next(some, ['hunt hoglins for food']), 'make 7 blaze rods')
})

test("a hoglin that's right there: gets it if it could do with some more food", () => {
  const near = (beef, extra = {}) => {
    const bot = fakeBot({ dimension: 'the_nether', items: { ...READY, cooked_beef: beef } })
    bot.entities = { 7: { id: 7, name: 'hoglin', position: new Vec3(20, 64, 0), metadata: [], ...extra } }
    return bot
  }
  assert.equal(next(near(9)), 'hunt hoglins for food')
  assert.equal(next(near(12)), 'make 7 blaze rods', 'plenty left')
  assert.equal(next(near(9, { position: new Vec3(50, 64, 0) })), 'make 7 blaze rods', 'too far off')
  const baby = []
  baby[registry.entitiesByName.hoglin.metadataKeys.indexOf('baby')] = true
  assert.equal(next(near(9, { metadata: baby })), 'make 7 blaze rods', 'a little one gives nothing')
  const meat = { name: 'item', position: new Vec3(5, 64, 0), getDroppedItem: () => ({ name: 'porkchop', count: 3 }) }
  assert.equal(next(near(18, meat)), 'hunt hoglins for food', 'one it has killed: picks up the meat')
  const pork = { ...READY, cooked_beef: 18, porkchop: 3 }
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...pork, coal: 2, furnace: 1 } })), 'hunt hoglins for food', 'cooks what it got')
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: pork })), 'make 7 blaze rods', 'nothing to cook it with: raw will do')
})

test("powder and eyes of ender count toward what they're made of", () => {
  assert.equal(blazeRodsWorth(fakeBot({ items: { blaze_rod: 3, blaze_powder: 4, ender_eye: 2 } })), 6)
  assert.equal(pearlsWorth(fakeBot({ items: { ender_pearl: 9, ender_eye: 3 } })), 12)
  assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...READY, blaze_rod: 6, blaze_powder: 2 } })), 'make 12 ender pearls')
})

test("once there's a full set, it doesn't go back for a boat or golden boots", () => {
  assert.equal(next(fakeBot({ items: { blaze_rod: 7, ender_pearl: 12 } })), 'make 12 eyes of ender')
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

// Items with wear: { iron_sword: [uses left, ...] } on top of the kit.
function wornBot (wear, options) {
  const bot = fakeBot(options)
  const items = bot.inventory.items
  bot.inventory.items = () => [
    ...items().filter((i) => !(i.name in wear)),
    ...Object.entries(wear).flatMap(([name, uses]) => uses.map((left) => ({ name, count: 1, maxDurability: 1000, durabilityUsed: 1000 - left })))
  ]
  return bot
}

test('a spare sword and shield before the trip, unless the ones it has will last (both broke in the Nether, in the middle of fights)', () => {
  assert.equal(next(wornBot({ iron_sword: [250] }, { items: READY })), 'make a spare sword for the Nether')
  assert.equal(next(wornBot({ iron_sword: [250, 250], shield: [336] }, { items: READY })), 'make a spare shield for the Nether')
  assert.equal(next(wornBot({ iron_sword: [250, 60], shield: [336, 336] }, { items: READY })), 'go to the Nether')
  assert.equal(next(wornBot({ iron_sword: [5], shield: [5] }, { items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })), 'make 12 eyes of ender', 'no trip to make')
})

test('sword and shield both gone in the Nether: home for new ones, unless a boat will do for the last pearls', () => {
  const inNether = (items) => next(fakeBot({ dimension: 'the_nether', items: { ...READY, ...items } }))
  assert.equal(inNether({ shield: 0 }), 'go home for a new sword and shield', 'blazes: not without a shield')
  assert.equal(inNether({ stone_sword: 0, iron_sword: 0 }), 'go home for a new sword and shield')
  assert.equal(inNether({ blaze_rod: 7, shield: 0 }), 'make 12 ender pearls', 'a boat holds an enderman')
  assert.equal(inNether({ blaze_rod: 7, shield: 0, oak_boat: 0 }), 'go home for a new sword and shield')
  assert.equal(inNether({ blaze_rod: 7, ender_pearl: 14, shield: 0, oak_boat: 0 }), 'come home from the Nether')
})

// Stage 7. What it knows about the End is kept in the state file.
const knowing = (end, check) => {
  rmSync(process.env.ENDEAVOR_STATE, { force: true })
  noteEnd(end)
  try { check() } finally { rmSync(process.env.ENDEAVOR_STATE, { force: true }) }
}
const OFF = { ...READY, blaze_rod: 0, ender_eye: 12 }

test('the End: eyes of ender, blocks, food, then the portal, and in', () => {
  assert.equal(next(fakeBot({ items: { ...OFF, cobblestone: 5 } })), 'gather blocks for the End')
  assert.equal(next(fakeBot({ items: { ...OFF, cooked_beef: 6 } }), ['gather plenty of food']), 'stock up on food for the End')
  assert.equal(next(fakeBot({ items: OFF })), 'open the End portal')
  knowing({ open: true }, () => assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 0 } })), 'go to the End'))
  knowing({ open: true }, () => assert.equal(next(fakeBot({ dimension: 'the_end', items: { ...OFF, ender_eye: 0 } })), 'slay the ender dragon'))
  knowing({ open: true, slain: true }, () => assert.equal(next(fakeBot({ dimension: 'the_end', items: OFF })), 'leave the End'))
  knowing({ open: true, slain: true }, () => assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 0 } })), null, 'all done'))
})

test('stocked up once: goes on until half of it is gone (it turned back for two cobblestone)', () => {
  const bot = fakeBot({ items: OFF })
  const goals = buildGoals(bot, { gather: {}, log: () => {}, say: () => {} })
  const now = (items) => { bot.inventory = fakeBot({ items: { ...OFF, ...items } }).inventory; return goals.find((g) => !g.isDone())?.name }
  assert.equal(now({ cobblestone: 60 }), 'gather blocks for the End')
  assert.equal(now({ cobblestone: 64 }), 'open the End portal')
  assert.equal(now({ cobblestone: 40 }), 'open the End portal')
  assert.equal(now({ cobblestone: 20 }), 'gather blocks for the End')
  assert.equal(now({ cobblestone: 40 }), 'gather blocks for the End', 'and then all of it again')
})

test('an eye that broke, thrown on the way, is no reason to go back to the Nether; missing some at the portal is', () => {
  knowing({ thrown: true }, () => assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 11 } })), 'open the End portal', 'the twelfth is in the air (it went back to the Nether for another)'))
  knowing({ sighting: { x: 0, z: 0, dx: 1, dz: 0 } }, () => assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 11 } })), 'open the End portal'))
  knowing({ stronghold: { x: 900, z: 0 }, portal: { x: 900, y: 20, z: 0 }, empty: 2 }, () => {
    assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 0 } })), 'go to the Nether')
    assert.equal(next(fakeBot({ dimension: 'the_nether', items: { ...OFF, ender_eye: 0 } })), 'make 7 blaze rods')
    assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 2 } })), 'open the End portal')
  })
})

test('with its bed put down by the portal, it does not go off for wool, or stop for the night', () => {
  const bot = fakeBot({ items: { ...OFF, red_bed: 0, cooked_beef: 3 } })
  bot.time = { timeOfDay: 15000, time: 15000 }
  bot.entity.position = { x: 5, y: 22, z: 0 }
  knowing({ stronghold: { x: 0, z: 0 }, portal: { x: 0, y: 20, z: 0 }, bed: { x: 6, y: 20, z: 0 }, empty: 3 }, () => assert.equal(next(bot), 'open the End portal'))
})

test('string for a bow: spiders at night, if it is fit for a fight', () => {
  const at = (items, health = 20) => {
    const bot = fakeBot({ items: { ...OFF, ...items } })
    Object.assign(bot, { health, time: { timeOfDay: 15000, time: 15000 } })
    bot.inventory.slots = { 5: { name: 'iron_chestplate' } } // (the fake bot wears everything in slot 5)
    return next(bot)
  }
  assert.equal(at({}), 'hunt spiders for string')
  assert.equal(at({}, 9), 'get through the night')
  assert.equal(at({ string: 3 }), 'get through the night')
  assert.equal(at({ bow: 1 }), 'get through the night')
  assert.equal(next(fakeBot({ items: { ...OFF, string: 3 } })), 'make a bow')
  assert.equal(next(fakeBot({ items: { ...OFF, bow: 1 } })), 'make arrows')
})

test('!status only lists what it really has done', () => {
  const goals = buildGoals(fakeBot({ items: READY }), { gather: {}, log: () => {}, say: () => {} })
  const listed = goals.filter((g) => g.milestone && g.achieved()).map((g) => g.label)
  for (const label of ['7 blaze rods', '12 ender pearls', '12 eyes of ender', 'an open End portal', 'a dead ender dragon']) assert.ok(!listed.includes(label), label)
  assert.ok(listed.includes('a shield'))
})

test('with all the rods and pearls it needs, it does not build a Nether portal first', () => {
  const bot = fakeBot({ items: { ...READY, blaze_rod: 7, ender_pearl: 12 } })
  bot.findBlock = () => null
  assert.equal(next(bot), 'make 12 eyes of ender')
})

test('making eyes of ender, with the pearls on the crafting grid: still not off to the Nether', () => {
  let items = { ...READY, blaze_rod: 7, ender_pearl: 12 }
  const bot = fakeBot()
  bot.inventory.items = () => Object.entries({ ...KIT, ...items }).map(([name, count]) => ({ name, count }))
  const goals = buildGoals(bot, { gather: {}, log: () => {}, say: () => {} })
  const now = () => goals.find((g) => !g.isDone())?.name
  assert.equal(now(), 'make 12 eyes of ender')
  items = { ...READY, blaze_powder: 9, ender_eye: 5 }
  assert.equal(goals.find((g) => g.name === 'go to the Nether').isDone(), true)
})

test('back at its bed by the portal after dying in the End: straight in again, not off for a few more blocks', () => {
  const bot = fakeBot({ items: { ...OFF, ender_eye: 0, red_bed: 0, cobblestone: 20, cooked_beef: 4 } })
  bot.entity.position = { x: 5, y: 22, z: 0 }
  knowing({ stronghold: { x: 0, z: 0 }, portal: { x: 0, y: 20, z: 0 }, bed: { x: 6, y: 20, z: 0 }, empty: 0, open: true }, () => assert.equal(next(bot), 'go to the End'))
})

test('says how many pearls and rods it is really after, counting the eyes of ender it has made', () => {
  const said = (items) => {
    const goal = buildGoals(fakeBot({ dimension: 'the_nether', items: { ...READY, ...items } }), { gather: {}, log: () => {}, say: () => {} }).find((g) => !g.isDone())
    return goal.title?.() ?? goal.name
  }
  assert.equal(said({ blaze_rod: 2, ender_eye: 11 }), 'get 3 more ender pearls', 'the twelfth, and two to spare')
  assert.equal(said({ blaze_rod: 7, ender_pearl: 13 }), 'get 1 more ender pearl')
  assert.equal(said({}), 'get 7 more blaze rods')
  assert.equal(said({ blaze_rod: 5, blaze_powder: 2 }), 'get 1 more blaze rod')
})

test('an End portal is not made but found: says which part of that it is on', () => {
  const said = (state) => {
    let title
    knowing(state, () => {
      const goal = buildGoals(fakeBot({ items: OFF }), { gather: {}, log: () => {}, say: () => {} }).find((g) => !g.isDone())
      title = goal.title?.() ?? goal.name
    })
    return title
  }
  assert.equal(said({}), 'find the stronghold')
  assert.equal(said({ sighting: { x: 0, z: 0, dx: 1, dz: 0 } }), 'find the stronghold')
  assert.equal(said({ stronghold: { x: 900, z: 0 } }), 'find the End portal in the stronghold')
  assert.equal(said({ stronghold: { x: 900, z: 0 }, portal: { x: 900, y: 20, z: 0 } }), 'open the End portal with my eyes of ender')
})

test('eyes of ender: as many as it can make before the search, then only what it needs (it froze for good here)', () => {
  const has = (items) => next(fakeBot({ items: { ...OFF, ender_eye: 0, ...items } }))
  assert.equal(has({ ender_eye: 12, ender_pearl: 2, blaze_powder: 2 }), 'make 12 eyes of ender', 'two to spare')
  assert.equal(has({ ender_eye: 13, ender_pearl: 11 }), 'open the End portal', 'no powder left to make the 14th with')
  knowing({ thrown: true }, () => assert.equal(has({ ender_eye: 13, ender_pearl: 11, blaze_powder: 1 }), 'open the End portal', 'one just thrown: no turning back for another'))
  knowing({ stronghold: { x: 0, z: 0 }, portal: { x: 900, y: 20, z: 0 }, empty: 11 }, () => assert.equal(has({ ender_eye: 10, ender_pearl: 3, blaze_powder: 1 }), 'make 12 eyes of ender', 'one short at the portal'))
})

test('rods enough for the eyes, but none to spare: no trip to the Nether for that', () => {
  assert.equal(next(fakeBot({ items: { ...OFF, ender_eye: 11, ender_pearl: 13, blaze_rod: 1 } })), 'make 12 eyes of ender')
})
