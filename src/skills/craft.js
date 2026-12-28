// Craft items. Small recipes (planks, sticks, a crafting table) use the
// inventory's 2x2 grid. Bigger ones need a crafting table: the bot uses one
// nearby, or places its own and picks it back up afterwards.

import { countItem, tossJunk } from './inventory.js'
import { findStation, getStation, goNear, pickUp } from './stations.js'
import { waitFor, sleep } from '../util.js'

const RESULT_TIMEOUT_MS = 3000
const SYNC_TIMEOUT_MS = 3000

export async function craft (bot, itemName, times, { signal, log = () => {} } = {}) {
  const item = bot.registry.itemsByName[itemName]
  if (!item) throw new Error(`"${itemName}" isn't an item`)

  let table = null
  let placedTable = false
  try {
    for (let i = 0; i < times; i++) {
      signal?.throwIfAborted()
      // One craft at a time, choosing the recipe fresh each time, so a mix of
      // wood types (3 oak planks + 1 birch) still works.
      let recipe = bot.recipesFor(item.id, null, 1, null)[0]
      if (!recipe && !table) {
        // Really nothing to make it with? After a few crafts in a row our view
        // of the inventory can be behind (seen live: 6 blaze powder gone, but
        // only here), so look again first.
        await clearGrid(bot)
        recipe = bot.recipesFor(item.id, null, 1, null)[0]
      }
      if (!recipe) {
        if (!table) {
          ({ block: table, placed: placedTable } = await getStation(bot, 'crafting_table', { log }))
        }
        await goNear(bot, table.position)
        recipe = bot.recipesFor(item.id, null, 1, table)[0]
      }
      if (!recipe) throw new Error(`I'm missing ingredients for ${item.displayName}`)
      const inGrid = !recipe.requiresTable
      if (inGrid) await clearGrid(bot)
      // What we make needs somewhere to go. (With every slot taken, two blaze
      // powder vanished, and it went back to the Nether for another rod.)
      if (bot.inventory.emptySlotCount() === 0) await tossJunk(bot, { dig: true, force: true, signal })
      const before = countItem(bot, itemName)
      try {
        await bot.craft(recipe, 1, recipe.requiresTable ? table : null)
      } catch (err) {
        if (inGrid) await clearGrid(bot)
        throw err
      }
      // Crafting in the 2x2 grid returns before the server confirms it. If we
      // replan now we see a stale inventory and craft things twice, so wait
      // for the new items to show up.
      if (!(await waitFor(bot, () => countItem(bot, itemName) >= before + recipe.result.count, RESULT_TIMEOUT_MS))) {
        if (inGrid) await clearGrid(bot)
        if (countItem(bot, itemName) < before + recipe.result.count) throw new Error(`Crafting ${item.displayName} didn't work`)
      }
    }
  } finally {
    // Take our table with us, unless we were told to stop.
    if (placedTable && !signal?.aborted) await pickUp(bot, table, log)
  }
}

/**
 * Get anything left in the inventory's 2x2 crafting grid back, and our view
 * of the inventory in step with the server's.
 *
 * Mineflayer clicks ahead of what the server has confirmed. When the two get
 * out of step (two crafts in a row, seen live), the ingredients stay in the
 * grid, where the bot can't see or use them, and the craft times out waiting.
 * Every craft after that finds the leftovers in the grid and fails too, so
 * the bot lost a log or some planks each time and went to chop another,
 * for ever. Closing the inventory makes the server hand back what's in the
 * grid, as for a player; then ask for the whole inventory again.
 */
export async function clearGrid (bot) {
  bot._client.write('close_window', { windowId: bot.inventory.id })
  await Promise.race([bot._syncWindow(bot.inventory), sleep(SYNC_TIMEOUT_MS)])
}

export function findCraftingTable (bot) {
  return findStation(bot, 'crafting_table')
}
