// Small helpers for reading the bot's inventory.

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
  // No use for these yet: no bow, no enchanting, no TNT.
  'arrow', 'lapis_lazuli', 'gunpowder', 'amethyst_shard', 'red_sand', 'mossy_cobblestone'
])
const TOOL_TIERS = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite']
const TOOL_KINDS = ['pickaxe', 'axe', 'shovel', 'sword', 'hoe']
const OUTGROWN_BELOW = TOOL_TIERS.indexOf('iron') // once it holds iron or better, tools below that are junk
// (Netherrack is what it builds with in the Nether: it used to throw it all
// away, and ran out of blocks to climb up to a blaze spawner with.)
const KEEP_UP_TO = { cobblestone: 64, cobbled_deepslate: 32, dirt: 16, flint: 4, netherrack: 64 }
// Throw junk away once fewer slots than this are free. Each kind of junk
// takes a slot of its own (granite, diorite, tuff, gravel...), so mining
// soon fills the inventory with it.
const MIN_FREE_SLOTS = 12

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

/** Is the inventory getting full, with junk we could throw away? */
export function needsTidying (bot) {
  return bot.inventory.emptySlotCount() < MIN_FREE_SLOTS && junkToToss(bot.inventory.items()).length > 0
}

/**
 * Throw the junk away. Aim up so it lands out of reach: dropped at our feet,
 * we'd just pick it up again. With `behind`, throw it back the way we came,
 * not ahead where we're going. Returns how many items went.
 */
export async function tossJunk (bot, { behind = false } = {}) {
  await bot.look(bot.entity.yaw + (behind ? Math.PI : 0), 0.6, true) // about 35 degrees up
  let tossed = 0
  for (const { name, count } of junkToToss(bot.inventory.items())) {
    await bot.toss(bot.registry.itemsByName[name].id, null, count)
    tossed += count
  }
  return tossed
}

/** "3 Oak Log, 1 Wooden Pickaxe", for chat. */
export function inventorySummary (bot) {
  const counts = inventoryMap(bot)
  if (counts.size === 0) return 'nothing'
  return [...counts]
    .map(([name, n]) => `${n} ${bot.registry.itemsByName[name]?.displayName ?? name}`)
    .join(', ')
}
