// Fixes for problems in the libraries the bot is built on.

import Move from 'mineflayer-pathfinder/lib/move.js'
import { waitFor } from './util.js'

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

/**
 * mineflayer-pathfinder's stop() doesn't stop anything at once: it sets a
 * flag that takes effect at the next step of a route. Called while the bot
 * isn't going anywhere (waiting on a furnace when the brain switched goals,
 * say), the flag stays set, and the next route, whenever it comes, is
 * stopped the moment it starts. Seen live: "go to the Nether" failed with
 * PathStopped before the bot took a step. So only pass a stop on when
 * there's something to stop.
 */
export function fixPathfinderStop (bot) {
  const pathfinder = bot.pathfinder
  let goal = null
  const setGoal = pathfinder.setGoal
  pathfinder.setGoal = (newGoal, dynamic = false) => {
    goal = newGoal ?? null
    setGoal(newGoal, dynamic)
  }
  bot.on('goal_reached', () => { goal = null })
  bot.on('path_stop', () => { goal = null })
  const stop = pathfinder.stop
  pathfinder.stop = () => {
    if (goal || pathfinder.isMoving() || pathfinder.isMining() || pathfinder.isBuilding()) stop()
  }
}

/**
 * Pillaring up, mineflayer-pathfinder puts the block down where our feet
 * were the moment we leave the ground, while we're still in its way, and the
 * server refuses it (its height check is a block short). It then replans in
 * mid-air from a block too high and plans the next blocks against thin air:
 * one live crossing took 185 refused placements. So, putting a block where
 * we still are, wait (briefly) until we've risen clear of it.
 */
export function fixTowerPlacement (bot, { waitMs = 600 } = {}) {
  const placeBlock = bot.placeBlock.bind(bot)
  bot.placeBlock = async (referenceBlock, faceVector, ...rest) => {
    const dest = referenceBlock.position.plus(faceVector)
    if (inTheWay(bot, dest)) await waitFor(bot, () => !inTheWay(bot, dest), waitMs)
    return placeBlock(referenceBlock, faceVector, ...rest)
  }
}

/** Does our body overlap the block at `pos`? (A block can't go there.) */
export function inTheWay (bot, pos) {
  const p = bot.entity.position
  const half = 0.3
  const height = bot.entity.height ?? 1.8
  return p.x + half > pos.x && p.x - half < pos.x + 1 && p.z + half > pos.z && p.z - half < pos.z + 1 &&
    p.y < pos.y + 1 && p.y + height > pos.y
}

/**
 * Asked for a route while we're in the air (mid-jump, pillaring up), the
 * pathfinder starts it from where we are, not where we'll land, and plans
 * from a floor that isn't there. Start it from the landing spot instead.
 */
export function fixPathStartInAir (bot) {
  const getPathFromTo = bot.pathfinder.getPathFromTo
  bot.pathfinder.getPathFromTo = function (movements, startPos, goal, options = {}) {
    if (!options.startMove && bot.entity && !bot.entity.onGround && !bot.entity.isInWater && !bot.entity.isInLava) {
      const land = landingSpot(bot)
      if (land) options = { ...options, startMove: new Move(land.x, land.y, land.z, movements.countScaffoldingItems(), 0) }
    }
    return getPathFromTo.call(this, movements, startPos, goal, options)
  }
}

/** Where we'll come down: the open spot above the first solid block under us (within 4), or null. */
export function landingSpot (bot) {
  const feet = bot.entity.position.floored()
  for (let dy = 0; dy <= 4; dy++) {
    const cell = feet.offset(0, -dy, 0)
    if (bot.blockAt(cell)?.boundingBox === 'block') return null // inside something: leave it to the pathfinder
    if (bot.blockAt(cell.offset(0, -1, 0))?.boundingBox === 'block') return cell
  }
  return null
}
