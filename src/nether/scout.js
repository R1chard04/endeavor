// Finding things in the Nether: a fortress, a blaze spawner, a warped forest.
//
// The bot sees every block in the chunks loaded around it (about 128 blocks
// out), walls or not. So: look; if it's not in sight, travel a long leg in a
// straight line (new chunks load ahead of us) and look again; turn when the
// way is blocked. (movement.js keeps the routes away from lava, and up from
// the lava sea.)

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { at, whereTo } from '../util.js'

const { goals } = pathfinderPkg
const LEG = 48 // blocks per leg of a scouting trip
const LEG_TIME_LIMIT_MS = 90_000
const THINK_MS = 3000 // to plan a leg; after that it goes as far as it had worked out
const MAX_STUCK_LEGS = 8
// Blocked: one side, the other side, back the way we came, and round again.
// (It used to go back and forth between two of the four.)
const TURNS = [1, 2, 3, 2]
const DIRECTIONS = [new Vec3(1, 0, 0), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(0, 0, -1)]

/** The nearest of these blocks the bot can see (through walls), or null. */
export function spot (bot, names, maxDistance = 128) {
  const ids = [names].flat().map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined)
  return bot.findBlock({ matching: ids, maxDistance })?.position ?? null
}

// The trip we're on, so that a search a fight or a meal interrupts carries
// on the way it was going. (Starting over, it picked a new direction every
// few seconds, and never got away from the blazes.)
const trips = new WeakMap() // bot -> { what, heading, stuckLegs, travelled, at }
const TRIP_LASTS_MS = 5 * 60_000

function tripFor (bot, what, awayFrom) {
  const last = trips.get(bot)
  if (last?.what === what && Date.now() - last.at < TRIP_LASTS_MS) return last
  const trip = { what, heading: startHeading(bot.entity.position, awayFrom), stuckLegs: 0, travelled: 0, at: Date.now() }
  trips.set(bot, trip)
  return trip
}

/** Which way to set off: away from `awayFrom` if that's near (blazes), else any. */
export function startHeading (from, awayFrom = null) {
  if (!awayFrom || awayFrom.distanceTo(from) > 100) return Math.floor(Math.random() * DIRECTIONS.length)
  const away = from.minus(awayFrom)
  const along = DIRECTIONS.map((d) => d.dot(away))
  return along.indexOf(Math.max(...along))
}

/**
 * Travel until `find()` gives a position, and resolve to it. Long straight
 * legs, turning a quarter when one gets nowhere. Throws after `maxDistance`
 * blocks of travel.
 */
export async function scoutFor (bot, find, { signal, log = () => {}, what = 'it', awayFrom = null, maxDistance = 1200, legTimeLimit = LEG_TIME_LIMIT_MS } = {}) {
  let found = find()
  const trip = tripFor(bot, what, awayFrom)
  const giveUp = (why) => { trips.delete(bot); throw new Error(`I couldn't find ${what}${why}`) }
  while (!found) {
    signal?.throwIfAborted()
    if (trip.travelled >= maxDistance) giveUp('')
    const from = bot.entity.position.clone()
    const target = scoutingWaypoint(from, DIRECTIONS[trip.heading])
    log(`No ${what} in sight from ${at(from)}. Scouting ${whereTo(from, target)}, toward ${at(target)}`)
    let gone
    try {
      await leg(bot, target, legTimeLimit, signal)
    } finally { // (an interrupted leg counts for what it got)
      gone = Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z)
      trip.travelled += gone
      trip.at = Date.now()
    }
    if (gone < LEG / 4) {
      // Blocked (a lava lake, a cliff): try another way. Blocked every way,
      // twice round, give up (it used to keep turning for ever).
      if (++trip.stuckLegs >= MAX_STUCK_LEGS) giveUp(": I can't get anywhere from here")
      trip.heading = (trip.heading + TURNS[(trip.stuckLegs - 1) % TURNS.length]) % DIRECTIONS.length
    } else {
      trip.stuckLegs = 0
    }
    found = find()
  }
  trips.delete(bot)
  return found
}

/** The next waypoint: a leg further along `direction` (at any height). */
export function scoutingWaypoint (from, direction) {
  return from.plus(direction.scaled(LEG)).floored()
}

// One leg: the pathfinder (digging if it must), within a time limit. Getting
// partway is fine: new chunks have come into sight either way.
async function leg (bot, target, timeLimit, signal) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), timeLimit)
  try {
    await bot.pathfinder.goto(new goals.GoalNearXZ(target.x, target.z, 6), { think: THINK_MS })
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}
