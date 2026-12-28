// Small helpers for reading the bot's inventory, and for keeping junk out of it.

import { throwAway } from './throwing.js'

/** How many of these items the bot holds, e.g. countItem(bot, 'oak_log') or countItem(bot, ['oak_log', 'birch_log']). */
export function countItem (bot, names) {
  const wanted = new Set([names].flat())
  return bot.inventory.items()
    .filter((item) => wanted.has(item.name))
    .reduce((total, item) => total + item.count, 0)
}

/** The inventory as a Map of item name -> count, which is what the planner reads. */
export function inventoryMap (bot) {
  const counts = new Map()
  for (const item of bot.inventory.items()) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count)
  }
  return counts
}

// Mining fills the inventory with stone the bot has no use for. When space
// runs low it throws these away. Some blocks are worth keeping up to a point:
// cobblestone for furnaces and tools, dirt and cobblestone for stepping
// blocks and sealing shelters.
// (Not flint: it's for flint and steel.)
const JUNK = new Set([
  'granite', 'diorite', 'andesite', 'tuff', 'calcite', 'gravel', 'sandstone',
  'pointed_dripstone', 'dripstone_block', 'wheat_seeds',
  // Cave and forest clutter it picks up on the way and never uses.
  'moss_block', 'moss_carpet', 'leaf_litter', 'azalea', 'flowering_azalea', 'hanging_roots',
  'glow_lichen', 'small_dripleaf', 'big_dripleaf', 'spore_blossom', 'cobweb', 'smooth_basalt',
  'basalt', 'clay_ball', 'bone', 'rotten_flesh', 'spider_eye', 'dead_bush', 'short_grass', 'fern',
  // No use for these yet: no enchanting, no TNT.
  'lapis_lazuli', 'gunpowder', 'amethyst_shard', 'red_sand', 'mossy_cobblestone',
  // Brought back from the Nether: a third of the inventory, all the way to the End.
  'soul_sand', 'soul_soil', 'nether_brick_fence', 'warped_nylium', 'crimson_nylium',
  'warped_wart_block', 'nether_wart_block', 'shroomlight', 'warped_roots', 'crimson_roots', 'nether_sprouts',
  'warped_fungus', 'crimson_fungus', 'twisting_vines', 'weeping_vines', 'magma_block'
])
const TOOL_TIERS = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite']
const TOOL_KINDS = ['pickaxe', 'axe', 'shovel', 'sword', 'hoe']
const OUTGROWN_BELOW = TOOL_TIERS.indexOf('iron') // once it holds iron or better, tools below that are junk
// (Netherrack is what it builds with in the Nether: it used to throw it all
// away, and ran out of blocks to climb up to a blaze spawner with.)
const KEEP_UP_TO = { cobblestone: 64, cobbled_deepslate: 32, dirt: 16, flint: 16, netherrack: 64, nether_bricks: 64 }
// Throw junk away once fewer slots than this are free. Each kind of junk
// takes a slot of its own (granite, diorite, tuff, gravel...), so mining
// soon fills the inventory with it.
const MIN_FREE_SLOTS = 12
// No stopping work for it though, unless there's hardly any room left: that
// throws junk away as it goes. (With its gear for the End it always had fewer
// than 12 free, and every bit of tuff it picked up made it start its search
// for sheep over again, every 30 seconds.)
const HARDLY_ANY_ROOM = 2
const NEARLY_FULL = 4 // free slots: before it comes to that, it's worth digging a hole for the junk

/** What to throw away from a list of items, as [{ name, count }]. */
export function junkToToss (items) {
  const totals = new Map()
  for (const item of items) totals.set(item.name, (totals.get(item.name) ?? 0) + item.count)
  const toss = []
  const outgrown = outgrownTools([...totals.keys()])
  for (const [name, count] of totals) {
    if (JUNK.has(name) || outgrown.has(name)) toss.push({ name, count })
    else if (KEEP_UP_TO[name] !== undefined && count > KEEP_UP_TO[name]) toss.push({ name, count: count - KEEP_UP_TO[name] })
  }
  return toss
}

// Wooden, gold, stone and copper tools of a kind we also have in iron or better.
function outgrownTools (names) {
  const tierOf = (name) => TOOL_TIERS.indexOf(name.split('_')[0])
  const outgrown = new Set()
  for (const kind of TOOL_KINDS) {
    const tools = names.filter((n) => n.endsWith(`_${kind}`) && n.split('_').slice(1).join('_') === kind && tierOf(n) >= 0)
    if (!tools.some((n) => tierOf(n) >= OUTGROWN_BELOW)) continue
    for (const n of tools) if (tierOf(n) < OUTGROWN_BELOW) outgrown.add(n)
  }
  return outgrown
}

/** Is the inventory getting full, with junk we could throw away? (With a job to stop for it: is it all but full?) */
export function needsTidying (bot, { busy = false } = {}) {
  return bot.inventory.emptySlotCount() < (busy ? HARDLY_ANY_ROOM : MIN_FREE_SLOTS) && junkToToss(bot.inventory.items()).length > 0
}

/**
 * Throw junk away as we go: mined stone and such is no use to us, and every
 * kind of it takes up a slot of its own. Only where it won't come straight
 * back (see throwing.js): if that isn't here, we keep it for now, and once
 * we're nearly out of room we dig a pocket to throw it in.
 * @param opts.toward - where we're going: not in front of us
 */
export async function tidyUp (bot, log = () => {}, { toward, signal } = {}) {
  if (junkToToss(bot.inventory.items()).length === 0) return
  const dig = bot.inventory.emptySlotCount() < NEARLY_FULL
  const tossed = await tossJunk(bot, { toward, dig, signal }).catch(() => { signal?.throwIfAborted(); return 0 })
  if (tossed > 0) log(`Threw away ${tossed} junk`)
}

/**
 * Throw the junk away. Returns how many items went: 0 if there's nowhere to
 * throw it that we wouldn't pick it straight up again. Options: throwAway's.
 */
export function tossJunk (bot, opts = {}) {
  return throwAway(bot, () => junkToToss(bot.inventory.items()), opts)
}

/** "3 Oak Log, 1 Wooden Pickaxe", for chat. */
export function inventorySummary (bot) {
  const counts = inventoryMap(bot)
  if (counts.size === 0) return 'nothing'
  return [...counts]
    .map(([name, n]) => `${n} ${bot.registry.itemsByName[name]?.displayName ?? name}`)
    .join(', ')
}
