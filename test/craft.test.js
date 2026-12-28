// Crafting in the 2x2 grid with a fake bot: nothing is left in the grid
// when a craft goes wrong, and a craft that gave nothing says so.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import minecraftData from 'minecraft-data'
import { Vec3 } from 'vec3'
import { craft } from '../src/skills/craft.js'
import { countItem } from '../src/skills/inventory.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)

/** @param craftOnce - what happens on the server when the bot crafts (gets the inventory and the grid) */
function fakeBot (items, craftOnce, { free = () => 30 } = {}) {
  const bot = new EventEmitter()
  const inv = new Map(Object.entries(items))
  const grid = new Map() // what the server has in the 2x2 grid
  Object.assign(bot, {
    registry,
    sent: [],
    inventory: { id: 0, emptySlotCount: () => free(inv), items: () => [...inv].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })) },
    // Closing the inventory hands back what's in the grid, as the server does for a player.
    _client: {
      write (name) {
        bot.sent.push(name)
        if (name === 'close_window') for (const [k, n] of grid) { inv.set(k, (inv.get(k) ?? 0) + n); grid.delete(k) }
      }
    },
    _syncWindow: async () => {},
    entity: { yaw: 0, position: new Vec3(0.5, 64, 0.5), onGround: true },
    game: { dimension: 'overworld' },
    entities: {},
    blockAt: (pos) => ({ position: pos, name: pos.y < 64 ? 'stone' : 'air', boundingBox: pos.y < 64 ? 'block' : 'empty' }), // out in the open
    look: async () => {},
    toss: async (id) => { inv.set(registry.items[id].name, 0) },
    recipesFor: () => [{ requiresTable: false, result: { count: 4 } }],
    craft: async () => craftOnce(inv, grid)
  })
  return bot
}

test('crafting in the grid gets in step with the server first', async () => {
  const bot = fakeBot({ oak_log: 1 }, (inv) => { inv.set('oak_log', 0); inv.set('oak_planks', 4) })
  await craft(bot, 'oak_planks', 1)
  assert.deepEqual(bot.sent, ['close_window'])
  assert.equal(countItem(bot, 'oak_planks'), 4)
})

test('a craft that times out leaves nothing in the grid (it used to lose the log, then loop)', async () => {
  const bot = fakeBot({ oak_log: 1 }, (inv, grid) => {
    inv.set('oak_log', 0)
    grid.set('oak_log', 1) // the log went into the grid and stayed there
    throw new Error('Event updateSlot:0 did not fire within timeout of 20000ms')
  })
  await assert.rejects(craft(bot, 'oak_planks', 1), /did not fire/)
  assert.equal(countItem(bot, 'oak_log'), 1, 'the log is back')
})

test("a craft that gave nothing says so, and the ingredients come back", async () => {
  const bot = fakeBot({ oak_planks: 2 }, (inv, grid) => { inv.set('oak_planks', 0); grid.set('oak_planks', 2) })
  await assert.rejects(craft(bot, 'stick', 1), /Crafting Stick didn't work/)
  assert.equal(countItem(bot, 'oak_planks'), 2)
})

test("ingredients that only seem to be gone: looks again before it goes for a crafting table (it lost 6 blaze powder that way)", async () => {
  const bot = fakeBot({ ender_pearl: 2 }, (inv) => { inv.set('blaze_powder', 0); inv.set('ender_eye', (inv.get('ender_eye') ?? 0) + 1) })
  let behind = true
  bot._syncWindow = async () => { behind = false }
  bot.recipesFor = () => (behind ? [] : [{ requiresTable: false, result: { count: 1 } }])
  await craft(bot, 'ender_eye', 1)
  assert.equal(countItem(bot, 'ender_eye'), 1)
})

test('with every slot taken it throws some junk away first (the blaze powder it made vanished)', async () => {
  const full = (inv) => ((inv.get('diorite') ?? 0) > 0 ? 0 : 1)
  const bot = fakeBot({ blaze_rod: 1, diorite: 1 }, (inv) => {
    inv.set('blaze_rod', 0)
    if (full(inv) > 0) inv.set('blaze_powder', 4) // (else there's nowhere for it to go)
  }, { free: full })
  await craft(bot, 'blaze_powder', 1)
  assert.equal(countItem(bot, 'blaze_powder'), 4)
  assert.equal(countItem(bot, 'diorite'), 0)
})
