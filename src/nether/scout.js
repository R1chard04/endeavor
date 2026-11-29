// Finding things in the Nether: a fortress, a blaze spawner, a warped forest.
//
// The bot sees every block in the chunks loaded around it (about 128 blocks
// out), walls or not. So: look; if it's not in sight, travel a long leg in a
// straight line (new chunks load ahead of us) and look again; turn when the
// way is blocked. Never down near the lava sea.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'

const { goals } = pathfinderPkg
const LEG = 48 // blocks per leg of a scouting trip
const LEG_TIME_LIMIT_MS = 90_000
const MAX_STUCK_LEGS = 8
const LAVA_SEA = 31 // the Nether's lava sea: stay well above it
const MIN_Y = LAVA_SEA + 8
const DIRECTIONS = [new Vec3(1, 0, 0), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(0, 0, -1)]

/** The nearest of these blocks the bot can see (through walls), or null. */
export function spot (bot, names, maxDistance = 128) {
  const ids = [names].flat().map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined)
  return bot.findBlock({ matching: ids, maxDistance })?.position ?? null
}

/**
 * Travel until `find()` gives a position, and resolve to it. Long straight
 * legs, turning a quarter when one gets nowhere. Throws after `maxDistance`
 * blocks of travel.
 */
export async function scoutFor (bot, find, { signal, log = () => {}, what = 'it', maxDistance = 1200, legTimeLimit = LEG_TIME_LIMIT_MS } = {}) {
  let found = find()
  let travelled = 0
  let heading = Math.floor(Math.random() * DIRECTIONS.length)
  let stuckLegs = 0
  while (!found) {
    signal?.throwIfAborted()
    if (travelled >= maxDistance) throw new Error(`I couldn't find ${what}`)
    const from = bot.entity.position.clone()
    const target = scoutingWaypoint(from, DIRECTIONS[heading])
    log(`No ${what} in sight. Scouting toward ${target}`)
    await leg(bot, target, legTimeLimit, signal)
    const gone = Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z)
    travelled += gone
    if (gone < LEG / 4) {
      // Blocked (a lava lake, a cliff): try another way. Blocked every way,
      // twice round, give up (it used to keep turning for ever).
      if (++stuckLegs >= MAX_STUCK_LEGS) throw new Error(`I couldn't find ${what}: I can't get anywhere from here`)
      heading = (heading + (stuckLegs % 2 ? 1 : 3)) % DIRECTIONS.length
    } else {
      stuckLegs = 0
    }
    found = find()
  }
  return found
}

/** The next waypoint: a leg further along `direction`, kept above the lava sea. */
export function scoutingWaypoint (from, direction) {
  const target = from.plus(direction.scaled(LEG)).floored()
  return new Vec3(target.x, Math.max(target.y, MIN_Y), target.z)
}

// One leg: the pathfinder (digging if it must), within a time limit. Getting
// partway is fine: new chunks have come into sight either way.
async function leg (bot, target, timeLimit, signal) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), timeLimit)
  try {
    await bot.pathfinder.goto(new goals.GoalNearXZ(target.x, target.z, 6))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}
