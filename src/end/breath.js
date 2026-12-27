// The dragon's breath: purple clouds that hurt whoever stands in them. (The
// shield does nothing against it.)

import pathfinderPkg from 'mineflayer-pathfinder'
import { across, at } from '../util.js'

const { goals } = pathfinderPkg
const MARGIN = 1
const CLEAR = 2.5 // go this far out of it: they grow, and just outside, we'd be in it again at once
const RADIUS = 3 // a cloud's, until it says otherwise
const TOO_FAR_UP = 3
const WELL_AWAY = 8 // blocks up or down: only from high on a tower is that the way out (it built itself a tower, or dug a pit)
const LEAVE_MS = 3000
const ROUTE_RANGE = 48
const LOOK_EVERY_MS = 200
const STEP_COST = 10 // blocks of walking

/** The clouds of breath near us: [{ position, radius }]. */
export function clouds (bot, range = 24) {
  if (bot.game?.dimension !== 'the_end') return []
  const key = bot.registry.entitiesByName.area_effect_cloud?.metadataKeys?.indexOf('radius')
  return Object.values(bot.entities ?? {})
    .filter((e) => e.name === 'area_effect_cloud' && e.isValid !== false && e.position.distanceTo(bot.entity.position) <= range)
    .map((e) => ({ position: e.position, radius: typeof e.metadata?.[key] === 'number' ? e.metadata[key] : RADIUS }))
}

/** Is a spot in (or right by) one? */
export const inBreath = (bot, pos = bot.entity.position, near = clouds(bot), margin = MARGIN, up = TOO_FAR_UP) =>
  near.some((c) => Math.abs(c.position.y - pos.y) < up && across(c.position, pos) < c.radius + margin)

/**
 * What a step into a block costs extra: a lot in a cloud, so that routes go
 * round it. (It stepped out of one, and the way to where it was going led
 * right back in, again and again, until it was dead.) Not forbidden: from
 * inside one there'd be no way out.
 */
export function breathCost (bot) {
  let near = []
  let lookedAt = -Infinity
  return (block) => {
    if (bot.game?.dimension !== 'the_end' || !block?.position) return 0
    if (Date.now() - lookedAt > LOOK_EVERY_MS) { // (asked thousands of times a route)
      near = clouds(bot, ROUTE_RANGE)
      lookedAt = Date.now()
    }
    return near.length && inBreath(bot, block.position.offset(0.5, 0, 0.5), near) ? STEP_COST : 0
  }
}

// Out of all of them, sideways if we can.
export class GoalClearAir extends goals.Goal {
  constructor (bot) {
    super()
    this.near = clouds(bot)
    this.bot = bot
  }

  heuristic (node) {
    return Math.max(0, ...this.near.map((c) => c.radius + CLEAR - Math.hypot(node.x + 0.5 - c.position.x, node.z + 0.5 - c.position.z)))
  }

  isEnd (node) {
    return !inBreath(this.bot, { x: node.x + 0.5, y: node.y, z: node.z + 0.5 }, this.near, CLEAR, WELL_AWAY)
  }
}

const bearing = new WeakMap() // bot -> until when

/** Put up with it for a while: there's something worth finishing. */
export const bearBreath = (bot, ms) => bearing.set(bot, Date.now() + ms)

/** Are we in it, and is there nothing worth staying for? */
export const mustLeave = (bot) => inBreath(bot) && !(Date.now() < bearing.get(bot))

/** Walk out of the dragon's breath, if we're in it. */
export async function leaveBreath (bot, { signal, log = () => {} } = {}) {
  if (!mustLeave(bot)) return
  log(`Getting out of the dragon's breath at ${at(bot.entity.position)}`)
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), LEAVE_MS)
  try {
    await bot.pathfinder.goto(new GoalClearAir(bot))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}
