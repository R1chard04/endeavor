// Getting out of sight of mobs that shoot (blazes).
//
// One that's hovering over a drop, or up out of reach, can keep shooting for
// ever, and facing it behind the shield gets us nowhere: the bot stood there
// for half a minute at a time. Running is worse: they shoot at our back. Out
// of its sight, a blaze can't shoot; it comes closer, or forgets about us.

import pathfinderPkg from 'mineflayer-pathfinder'

const { goals } = pathfinderPkg
const EYES = 1.62
const THINK_MS = 700
const GO_LIMIT_MS = 6000
const WATCH_OUT_FOR = 5 // mobs: the nearest few

const mobEyes = (mob) => mob.position.offset(0, (mob.height ?? 1.8) * 0.85, 0)

/** Is there anything solid between two spots? `opaque(x, y, z)` says what blocks the view. */
export function blocked (opaque, from, to) {
  // From one block to the next along the line.
  const d = [to.x - from.x, to.y - from.y, to.z - from.z]
  const start = [from.x, from.y, from.z]
  const cell = start.map(Math.floor)
  const end = [to.x, to.y, to.z].map(Math.floor)
  const step = d.map(Math.sign)
  const perCell = d.map((v) => (v === 0 ? Infinity : Math.abs(1 / v)))
  const next = d.map((v, i) => (v === 0 ? Infinity : (v > 0 ? cell[i] + 1 - start[i] : start[i] - cell[i]) * perCell[i]))
  const cells = end.reduce((n, v, i) => n + Math.abs(v - cell[i]), 0)
  for (let i = 0; i < cells; i++) {
    const axis = next[0] <= next[1] && next[0] <= next[2] ? 0 : next[1] <= next[2] ? 1 : 2
    cell[axis] += step[axis]
    next[axis] += perCell[axis]
    if (opaque(...cell)) return true
  }
  return false
}

/** What blocks a mob's view: whole blocks only (it can see past a fence, or over a slab). Remembers what it looked up. */
export function viewBlocker (bot) {
  const known = new Map()
  const at = bot.entity.position.floored()
  return (x, y, z) => {
    const key = `${x},${y},${z}`
    let is = known.get(key)
    if (is === undefined) {
      const block = bot.blockAt(at.offset(x - at.x, y - at.y, z - at.z), false)
      is = block?.boundingBox === 'block' && (!block.shapes || (block.shapes.length === 1 && block.shapes[0].join() === '0,0,0,1,1,1'))
      known.set(key, is)
    }
    return is
  }
}

/** Can this mob see us? */
export function inSightOf (bot, mob, opaque = viewBlocker(bot)) {
  return !blocked(opaque, mobEyes(mob), bot.entity.position.offset(0, EYES, 0))
}

/**
 * The nearest place (to walk to, or dig into) that none of these mobs can see.
 */
export class GoalOutOfSight extends goals.Goal {
  constructor (bot, mobs, near = null) {
    super()
    this.near = near
    this.opaque = viewBlocker(bot)
    this.eyes = mobs.map(mobEyes)
  }

  isEnd (node) {
    if (this.near && this.near.spot.distanceTo(node) > this.near.radius) return false
    const us = { x: node.x + 0.5, y: node.y + EYES, z: node.z + 0.5 }
    return this.eyes.every((eyes) => blocked(this.opaque, eyes, us))
  }
}

/**
 * Get out of sight of `mobs`. Resolves to true once none of them can see us
 * (false: nowhere near enough to hide).
 * @param opts.near - { spot, radius }: only hide this close to there
 */
export async function hideFrom (bot, mobs, { signal, near: within = null } = {}) {
  const here = bot.entity.position
  const near = [...mobs].sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here)).slice(0, WATCH_OUT_FOR)
  const hidden = () => !near.some((mob) => mob.isValid !== false && inSightOf(bot, mob))
  if (hidden()) return true
  // (They move about meanwhile: that can take a second go.)
  for (let tries = 0; tries < 2; tries++) {
    const timer = setTimeout(() => bot.pathfinder.setGoal(null), GO_LIMIT_MS)
    try {
      await bot.pathfinder.goto(new GoalOutOfSight(bot, near, within), { think: THINK_MS })
    } catch {
      signal?.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
    if (hidden()) return true
  }
  return false
}
