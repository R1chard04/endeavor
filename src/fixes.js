// Fixes for problems in the libraries the bot is built on.

import Move from 'mineflayer-pathfinder/lib/move.js'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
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
    if (!goal && !pathfinder.isMoving() && !pathfinder.isMining() && !pathfinder.isBuilding()) return
    stop()
    if (!pathfinder.isMoving()) pathfinder.setGoal(null) // still planning: there's no next step to wait for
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

/**
 * While it's still working out a route, the pathfinder leaves out the first
 * steps of what it has so far, up to whichever is nearest to us as the crow
 * flies (we may have walked those already). Beside a drop that can be the
 * step after the drop: two blocks off, through the rock. It can't walk there,
 * so it stood still, planned again, and left out the same step, for ever
 * (seen live, in the shaft it was digging down to its portal). Put the steps
 * back that lead to it from where we are.
 */
export function fixSkippedSteps (bot) {
  const getPathFromTo = bot.pathfinder.getPathFromTo
  let whole = null // the latest route: { path (the pathfinder's own list), steps (all of them) }
  const watched = new WeakSet()
  bot.pathfinder.getPathFromTo = function * (...args) {
    for (const found of getPathFromTo.apply(this, args)) {
      const search = found.astarContext
      if (search && !watched.has(search)) {
        watched.add(search)
        const compute = search.compute.bind(search)
        search.compute = () => {
          const result = compute()
          whole = { path: result.path, steps: [...result.path] }
          return result
        }
      }
      yield found
    }
  }
  bot.prependListener('path_update', ({ path }) => {
    if (path && whole?.path === path) path.unshift(...skippedSteps(bot.entity.position, whole.steps, path[0]))
  })
}

/** The steps left out before `first` that we do need, to get to it from `from`: none if it's right beside us. */
export function skippedSteps (from, steps, first) {
  const beside = (step) => Math.abs(Math.floor(step.x) - Math.floor(from.x)) <= 1 && Math.abs(Math.floor(step.z) - Math.floor(from.z)) <= 1
  const at = steps.indexOf(first)
  if (at <= 0 || beside(first)) return []
  const start = steps.slice(0, at).findLastIndex(beside)
  return start < 0 ? [] : steps.slice(start, at)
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

/**
 * mineflayer's findBlocks skips parts of the world that don't have the block,
 * except that it can't tell for a part that's all one block (open air, solid
 * netherrack): those it goes through block by block, thousands of blocks
 * each. In the Nether that held up everything, the shield included, for
 * seconds at a time (seen live: 3 to 4 seconds each time it went back to
 * looking for a warped forest). Same search, same answers, but only through
 * parts that have the block. Searches with a function or extra checks still
 * go to mineflayer's.
 */
export function fixBlockSearch (bot) {
  const findBlocks = bot.findBlocks
  bot.findBlocks = (options) => {
    const types = [options.matching].flat()
    if (options.useExtraInfo || !types.every((t) => Number.isInteger(t) && bot.registry.blocks[t])) return findBlocks(options)
    const states = new Set()
    for (const type of types) {
      const { minStateId, maxStateId } = bot.registry.blocks[type]
      for (let id = minStateId; id <= maxStateId; id++) states.add(id)
    }
    const from = (options.point ?? bot.entity.position).floored()
    const maxDistance = options.maxDistance ?? 16
    const count = Math.ceil(options.count ?? 1) // (a fraction crashed it)
    let found = []
    for (const { section, corner, atLeast } of sectionsWith(bot, states, from, maxDistance)) {
      if (found.length >= count) {
        found = nearest(found, count)
        if (found[count - 1].distance <= atLeast) break // nothing further on is closer
      }
      for (let i = 0; i < 4096; i++) {
        if (!states.has(section.data.get(i))) continue
        const pos = new Vec3(corner.x + (i & 15), corner.y + (i >> 8), corner.z + ((i >> 4) & 15))
        const distance = pos.distanceTo(from)
        if (distance <= maxDistance) found.push({ pos, distance })
      }
    }
    return nearest(found, count).map(({ pos }) => pos)
  }
}

const nearest = (found, count) => found.sort((a, b) => a.distance - b.distance).slice(0, count)

// The 16x16x16 sections within `maxDistance` that have one of these block states, nearest first.
function sectionsWith (bot, states, from, maxDistance) {
  const minY = bot.game.minY
  const gap = (v, lo) => Math.max(lo - v, 0, v - (lo + 15)) // from v to the 16 blocks from lo on
  const sections = []
  for (let cx = (from.x - maxDistance) >> 4; cx <= (from.x + maxDistance) >> 4; cx++) {
    for (let cz = (from.z - maxDistance) >> 4; cz <= (from.z + maxDistance) >> 4; cz++) {
      const column = bot.world.getColumn(cx, cz)
      if (!column) continue
      column.sections.forEach((section, i) => {
        if (!section?.data) return
        const corner = { x: cx * 16, y: minY + i * 16, z: cz * 16 }
        const atLeast = Math.hypot(gap(from.x, corner.x), gap(from.y, corner.y), gap(from.z, corner.z))
        if (atLeast > maxDistance) return
        const { palette, value } = section.data
        const has = palette ? palette.some((id) => states.has(id)) : value === undefined || states.has(value)
        if (has) sections.push({ section, corner, atLeast })
      })
    }
  }
  return sections.sort((a, b) => a.atLeast - b.atLeast)
}

/**
 * Right up against a wall, the bot's edge works out a hair inside it (2.3 -
 * 0.3 is 1.9999999999999998), so mineflayer's physics no longer sees the
 * wall and walks into it. The server puts the bot back, every tick, and
 * there it stays: seen live, 276 times in a few seconds, at the corner of a
 * niche it had dug, with a clear route out. Allow for the rounding, as the
 * game does (by the same 0.0000001).
 */
export function fixWallCollisions () {
  const AABB = createRequire(createRequire(import.meta.url).resolve('mineflayer'))('prismarine-physics/lib/aabb.js')
  const EPS = 1e-7
  const overlap = (a, b, min, max) => b[max] > a[min] + EPS && b[min] < a[max] - EPS
  // How far `other` can go along an axis before it hits `box`.
  const along = (box, other, offset, min, max) => {
    if (offset > 0 && other[max] <= box[min] + EPS) return Math.min(Math.max(box[min] - other[max], 0), offset)
    if (offset < 0 && other[min] >= box[max] - EPS) return Math.max(Math.min(box[max] - other[min], 0), offset)
    return offset
  }
  const axes = { X: ['minX', 'maxX'], Y: ['minY', 'maxY'], Z: ['minZ', 'maxZ'] }
  for (const [axis, ends] of Object.entries(axes)) {
    const others = Object.keys(axes).filter((a) => a !== axis).map((a) => axes[a])
    AABB.prototype[`computeOffset${axis}`] = function (other, offset) {
      return others.every((o) => overlap(this, other, ...o)) ? along(this, other, offset, ...ends) : offset
    }
  }
}

/**
 * Building a bridge, the pathfinder leans out over the edge (sneaking) until
 * our middle is over the gap, to put the next block down. Stopped just then
 * by a fight, say, it plans the next route from the gap, and begins by
 * putting us in the middle of the block we're "on": the open air. Seen live:
 * a 20-block fall off a fortress. So when we're left hanging like that with
 * no route (as when a new one is about to be planned), step back onto the
 * block that holds us. Not while following one: that may well lead over the
 * edge, a step down. (Pulled back then too, it couldn't get off any ledge.)
 * (Call after loading the pathfinder: this has to run before its own step.)
 */
export function fixHangingOverEdge (bot) {
  bot.prependListener('physicsTick', () => {
    if (!bot.entity?.onGround || bot.entity.isInWater || bot.pathfinder.isMoving() || bot.pathfinder.isBuilding()) return
    const back = stepBack(bot)
    if (!back) return
    bot.entity.position.x = back.x
    bot.entity.position.z = back.z
    bot.entity.velocity.x = 0
    bot.entity.velocity.z = 0
  })
  // Stopping, the pathfinder lets go of the keys and moves us to the middle of
  // the block we're over. Leaning out over an edge (to bridge), that's one
  // with no floor: it fell off its bridge whenever it was stopped just then.
  const clearControlStates = bot.clearControlStates
  bot.clearControlStates = () => {
    clearControlStates()
    const back = bot.entity?.onGround && !bot.entity.isInWater && stepBack(bot)
    if (back) Object.assign(bot.entity.position, back)
  }
}

/** Standing with our middle over nothing: the nearest point over the block that holds us up. Else null. */
export function stepBack (bot) {
  const p = bot.entity.position
  if (Math.abs(p.y - Math.round(p.y)) > 0.01) return null // on a slab, a fence...
  const y = Math.round(p.y) - 1
  const solid = (x, z) => bot.blockAt(new Vec3(x, y, z))?.boundingBox === 'block'
  const [cx, cz] = [Math.floor(p.x), Math.floor(p.z)]
  const below = bot.blockAt(new Vec3(cx, y, cz))
  if (below?.boundingBox !== 'empty') return null // (or not loaded)
  if (below.name === 'end_portal') return null // (we step into that on purpose)
  let best = null
  for (const x of new Set([p.x - 0.3, p.x, p.x + 0.3].map(Math.floor))) {
    for (const z of new Set([p.z - 0.3, p.z, p.z + 0.3].map(Math.floor))) {
      if (!solid(x, z)) continue
      const to = { x: Math.max(x + INSIDE, Math.min(x + 1 - INSIDE, p.x)), z: Math.max(z + INSIDE, Math.min(z + 1 - INSIDE, p.z)) }
      const distance = Math.hypot(to.x - p.x, to.z - p.z)
      if (!best || distance < best.distance) best = { ...to, distance }
    }
  }
  return best && { x: best.x, z: best.z }
}
const INSIDE = 0.05
