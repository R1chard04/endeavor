// Getting back up to the surface, for what's only found there: animals and
// trees. (Home from the Nether at y = -33, without a bed, it went looking for
// sheep through the rock down there, and would have for ever.)

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { tidyUp } from './inventory.js'
import { digOut } from './swimming.js'
import { at, whereTo } from '../util.js'

const { goals } = pathfinderPkg
const DEEP = 8 // blocks below the ground around us: underground
const VERY_DEEP = 24 // ...this far also with open sky above (down in a ravine)
const AROUND = [[0, 0], [16, 0], [-16, 0], [0, 16], [0, -16]]
const WITHIN = 48 // look for a dry way up this far to the side
const SPACING = 6
const COLUMN = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
const STRETCH = 12 // blocks of the way up to plan at a time
const SOMEWHERE = 3 // blocks closer: we're getting somewhere
const THINK_MS = 3000
const THINK_HARDER_MS = 10_000
const STRETCH_LIMIT_MS = 60_000
const TRIES = 4 // different ways up
const TIME_LIMIT_MS = 6 * 60_000

const WET = /water|lava|kelp|seagrass|bubble/
const GROWS = /leaves|_log$|_wood$|_stem$|mushroom|bamboo|vine/ // (a treetop isn't the ground)

/**
 * The ground outside, in one column: { y (where we'd stand), dry }. Null if
 * that part of the world isn't loaded.
 */
export function groundAt (bot, x, z) {
  const bottom = bot.game.minY ?? -64
  if (!bot.blockAt(new Vec3(x, bottom, z), false)) return null
  for (let y = bottom + (bot.game.height ?? 384) - 1; y >= bottom; y--) {
    const block = bot.blockAt(new Vec3(x, y, z), false)
    if (!block) continue
    if (WET.test(block.name)) return { y, dry: false }
    if (block.boundingBox === 'block' && !GROWS.test(block.name)) return { y: y + 1, dry: true }
  }
  return null
}

// How high the ground is around here: the second highest of a few spots (down
// in a ravine, most of them are the bottom of it).
function groundLevel (bot, feet) {
  const heights = AROUND.map(([dx, dz]) => groundAt(bot, feet.x + dx, feet.z + dz)?.y).filter((y) => y !== undefined)
  return heights.sort((a, b) => b - a)[Math.min(1, heights.length - 1)] ?? -Infinity
}

/** Are we well below the ground around here (in a cave, a mine, a ravine)? */
export function underground (bot) {
  if (bot.game?.dimension !== 'overworld') return false
  const feet = bot.entity.position.floored()
  const here = groundAt(bot, feet.x, feet.z)
  if (!here) return false
  const depth = groundLevel(bot, feet) - feet.y
  return depth > VERY_DEEP || (depth > DEEP && here.y > feet.y + 2)
}

/** Right out in the open: on the ground, with nothing over us (but leaves). */
export function outside (bot) {
  const feet = bot.entity.position.floored()
  return (groundAt(bot, feet.x, feet.z)?.y ?? Infinity) <= feet.y + 1 && !underground(bot)
}

/** The nearest dry spot outside to come up at, the ones with nothing wet or hot in the way first. Null if there's none. */
export function wayUp (bot, skip = new Set()) {
  const feet = bot.entity.position.floored()
  const spots = []
  for (let dx = -WITHIN; dx <= WITHIN; dx += SPACING) {
    for (let dz = -WITHIN; dz <= WITHIN; dz += SPACING) {
      if (Math.hypot(dx, dz) <= WITHIN) spots.push({ x: feet.x + dx, z: feet.z + dz, d: Math.hypot(dx, dz) })
    }
  }
  const wet = (x, y, z) => WET.test(bot.blockAt(new Vec3(x, y, z), false)?.name ?? '')
  const level = groundLevel(bot, feet)
  let secondBest = null
  for (const { x, z } of spots.sort((a, b) => a.d - b.d)) {
    if (skip.has(`${x},${z}`)) continue
    const ground = groundAt(bot, x, z)
    if (!ground?.dry || ground.y < level - DEEP) continue // (or we'd just go further along the ravine)
    const top = new Vec3(x, ground.y, z)
    secondBest ??= top
    let dry = true
    for (let y = feet.y; dry && y < ground.y; y++) dry = !COLUMN.some(([dx, dz]) => wet(x + dx, y, z + dz))
    if (dry) return top
  }
  return secondBest
}

/**
 * Underground? Then up to the surface, through caves or digging, whichever is
 * quickest. Resolves to true if that got us somewhere new to look around, and
 * to false if we're outside already (or there's no way up).
 * @param opts.why - what for, for the log
 * @param opts.open - out from under any roof too, not just from deep down
 */
export async function goUp (bot, { signal, log = () => {}, what = 'any of that', why = `No ${what} down here`, open = false } = {}) {
  if (open ? bot.game?.dimension !== 'overworld' || outside(bot) : !underground(bot)) return false
  const until = Date.now() + TIME_LIMIT_MS
  const skip = new Set()
  for (let i = 0; i < TRIES && Date.now() < until; i++) {
    const top = wayUp(bot, skip)
    if (!top) break
    log(`${why} at ${at(bot.entity.position)}: up to the surface at ${at(top)}, ${whereTo(bot.entity.position, top)}`)
    if (await climb(bot, top, until, signal, log)) {
      log(`Up at the surface, at ${at(bot.entity.position)}`)
      return true
    }
    log(`No way up there from ${at(bot.entity.position)}`)
    skip.add(`${top.x},${top.z}`)
  }
  return false
}

async function climb (bot, top, until, signal, log) {
  const { movements } = bot.pathfinder
  if (movements) movements.keepDry = true
  try {
    return await climbUp(bot, top, until, signal, log)
  } finally {
    if (movements) movements.keepDry = false
  }
}

async function climbUp (bot, top, until, signal, log) {
  const left = () => bot.entity.position.distanceTo(top)
  while (left() > 2 && !outside(bot)) {
    signal?.throwIfAborted()
    if (Date.now() > until) return false
    const from = left()
    const goal = () => new GoalUpTo(top, Math.max(1.5, left() - STRETCH))
    const stuck = () => left() > 2 && left() > from - SOMEWHERE
    await walk(bot, goal(), THINK_MS, signal)
    if (stuck() && await digOut(bot, { signal, log })) await walk(bot, goal(), THINK_MS, signal)
    if (stuck()) await walk(bot, goal(), THINK_HARDER_MS, signal)
    if (stuck()) return outside(bot)
    await tidyUp(bot, log, { toward: top, signal }) // (a stretch of tunnel's worth of stone)
  }
  return true
}

// As far along as it gets: whether that was any use is for the caller to see.
async function walk (bot, goal, think, signal) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), STRETCH_LIMIT_MS)
  try {
    await bot.pathfinder.goto(goal, { think })
  } catch (err) {
    signal?.throwIfAborted()
    if (!['NoPath', 'Timeout', 'PathStopped', 'GoalChanged'].includes(err.name)) throw err
  } finally {
    clearTimeout(timer)
  }
}

/** Anywhere at most `left` blocks from a spot, height and all. */
export class GoalUpTo extends goals.Goal {
  constructor (to, left) {
    super()
    Object.assign(this, { to, left })
  }

  // (Doubled: a good way soon beats the very best way too late.)
  heuristic (node) {
    return 2 * Math.max(0, this.#away(node) - this.left)
  }

  isEnd (node) {
    return this.#away(node) <= this.left
  }

  #away (node) {
    return Math.hypot(node.x + 0.5 - this.to.x, node.y - this.to.y, node.z + 0.5 - this.to.z)
  }
}
