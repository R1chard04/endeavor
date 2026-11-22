// Fixes for problems in the libraries the bot is built on.

/**
 * Blocks that need a good enough pickaxe (every ore but coal, obsidian,
 * metal blocks: 108 of them in 1.21.11) list a tool-tier tag such as
 * "incorrect_for_wooden_tool" as their material instead of mineable/pickaxe.
 * So mineflayer works out digging times as though no tool helped, and waits
 * that long: 75 seconds for obsidian with a diamond pickaxe instead of 9.4,
 * 4.5 for an ore instead of 0.6. Give each one its own material with the
 * speeds of the pickaxes that can mine it. (Any other pickaxe gets no speed
 * bonus on these blocks in the game, so keep that.)
 */
export function fixRegistry (registry) {
  const pickaxe = registry.materials['mineable/pickaxe']
  if (!pickaxe) return
  for (const block of registry.blocksArray) {
    if (!block.material?.startsWith('incorrect_for_') || !block.harvestTools) continue
    const speeds = Object.keys(block.harvestTools).filter((id) => pickaxe[id]).map((id) => [id, pickaxe[id]])
    const key = `pickaxe for ${block.name}`
    registry.materials[key] = Object.fromEntries(speeds)
    block.material = key
  }
}

/**
 * mineflayer-tool, asked for a tool that can harvest a block when the bot
 * has none, goes to fetch one from a chest. With no chests to fetch from it
 * finds nothing, then asks itself again, for ever, without ever waiting on
 * anything: the bot stops answering the server (which drops it) and the
 * retries fill memory until Node crashes. The collectblock plugin always asks
 * for chest fetching. Seen live after the bot's pickaxes wore out. With no
 * chests, skip the fetching, so it reports "no tool" instead.
 */
export function fixToolPlugin (bot) {
  const equipForBlock = bot.tool.equipForBlock.bind(bot.tool)
  bot.tool.equipForBlock = (block, options = {}, cb) => {
    const chests = bot.tool.chestLocations?.length > 0
    return equipForBlock(block, { ...options, getFromChest: Boolean(options.getFromChest) && chests }, cb)
  }
}
