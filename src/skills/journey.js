// Long walks: to a portal, a spawner or a forest hundreds of blocks away.
//
// Planning one of those in one go never finishes: ten seconds of thinking
// gets the pathfinder partway, and it gave up there, 144 blocks from home.
// Digging straight at it, 8 blocks at a time, built across whatever was in
// the way until the blocks ran out, and stopped at the first lava lake for
// good. So: one stretch at a time, each to anywhere that's STRETCH blocks
// closer (whichever way there is easiest). No way on? Go round, further to
// the side each time.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { coverBlocks, stockUpBlocks } from './cover.js'
import { across, at, whereTo } from '../util.js'

const { goals } = pathfinderPkg
const STRETCH = 32
const THINK_MS = 3000 // to plan a stretch; after that it goes as far as it had worked out
const THINK_HARDER_MS = 10_000 // ...and when that got us nowhere
const STRETCH_LIMIT_MS = 90_000
const SOMEWHERE = 8 // blocks closer: we're getting somewhere
const MAX_DETOURS = 6
const TIME_LIMIT_MS = 15 * 60_000
// Blocks to build with, in the Nether (where the ground is made of them):
// for gaps on the way, and to have some left on arrival.
const RESTOCK_TO = 64
const RESTOCK_FAR = 128 // ...with a long way to go: a lava sea can be 70 blocks across
const FAR = 150
// Out of them in the middle of a bridge: back to solid ground for more, more each time.
const STRANDED_BELOW = 8
const MAX_FETCHES = 3
const FETCH_LIMIT_MS = 90_000

// The journey we're on, so that one a fight or a meal interrupts carries on
// the way it was going, instead of running into the same dead end again.
const journeys = new WeakMap() // bot -> { to, what, closest, detours, at }
const JOURNEY_LASTS_MS = 5 * 60_000

/** Where we're on our way to, or null: { what, to, left } (blocks across). */
export function onTheWayTo (bot) {
  const j = journeys.get(bot)
  return j?.walking ? { what: j.what, to: j.to, left: Math.round(across(bot.entity.position, j.to)) } : null
}

/**
 * Walk to within `near` blocks of `to`, not counting height (so the last bit
 * is up to whoever asked). Throws if there's no way there.
 * @param opts.what - what's there, for the log
 */
export async function journeyTo (bot, to, { what = 'the spot', near = STRETCH / 2, signal, log = () => {}, say = log, timeLimit = TIME_LIMIT_MS } = {}) {
  const left = () => across(bot.entity.position, to)
  if (left() <= near) return
  let trip = journeys.get(bot)
  if (!trip?.to.equals(to) || Date.now() - trip.at > JOURNEY_LASTS_MS) {
    trip = { to: to.clone(), what, closest: Infinity, detours: 0, fetches: 0 }
    journeys.set(bot, trip)
    say(`Going to ${what} at ${at(to)}, ${whereTo(bot.entity.position, to)}`)
  }
  if (trip.closest === Infinity) trip.closest = left()
  trip.walking = true
  const until = Date.now() + timeLimit
  const giveUp = (why) => { journeys.delete(bot); throw new Error(`${why} (I'm at ${at(bot.entity.position)}, and it's ${whereTo(bot.entity.position, to)})`) }
  try {
    while (left() > near) {
      signal?.throwIfAborted()
      if (Date.now() > until) giveUp(`Getting to ${what} was taking too long`)
      if (bot.game.dimension === 'the_nether') await getBlocks(bot, trip, left(), { signal, log })
      log(`On my way to ${what} at ${at(to)}: I'm at ${at(bot.entity.position)}, it's ${whereTo(bot.entity.position, to)}`)
      // (A block over: it never stops exactly on the spot, and a hair short looked like being stuck.)
      const closer = () => new GoalCloser(to, Math.max(near, left() - STRETCH) - 1)
      const from = left()
      const gettingOn = () => left() <= Math.max(near, from - SOMEWHERE)
      await walk(bot, closer(), THINK_MS, signal)
      if (!gettingOn()) await walk(bot, closer(), THINK_HARDER_MS, signal)
      if (!gettingOn()) {
        if (trip.detours >= MAX_DETOURS) giveUp(`I can't find a way to ${what}`)
        const round = detour(bot.entity.position, to, trip.detours++)
        log(`No way straight on from ${at(bot.entity.position)}: going round by ${at(round)}`)
        await walk(bot, new goals.GoalNearXZ(round.x, round.z, 6), THINK_MS, signal)
      } else if (left() <= trip.closest - SOMEWHERE) { // past what was in the way
        trip.closest = left()
        trip.detours = 0
      }
      trip.at = Date.now()
    }
    journeys.delete(bot)
  } finally {
    trip.walking = false
    trip.at = Date.now()
  }
}

// More blocks to build with: from under our feet, or if we're out on a
// bridge and have used them all up, from the last solid ground.
async function getBlocks (bot, trip, left, { signal, log }) {
  const have = coverBlocks(bot)
  if (onGround(bot, bot.entity.position.floored())) {
    const enough = left > FAR ? RESTOCK_FAR : left > 2 * STRETCH ? RESTOCK_TO : STRETCH / 2 // (nearly there: not worth it)
    if (have < enough / 2) await stockUpBlocks(bot, enough, { signal, log, timeLimit: FETCH_LIMIT_MS })
    return
  }
  if (have >= STRANDED_BELOW || trip.fetches >= MAX_FETCHES || !canDigNetherrack(bot)) return
  const want = RESTOCK_FAR + RESTOCK_TO * trip.fetches++
  log(`Out of blocks to build with at ${at(bot.entity.position)}: back to solid ground for ${want} more`)
  // (With what little we have left we'd look for ways to build there, all over the place.)
  const { movements } = bot.pathfinder
  const building = movements?.scafoldingBlocks
  if (movements) movements.scafoldingBlocks = []
  try {
    await walk(bot, new GoalSolidGround(bot), THINK_HARDER_MS, signal)
  } finally {
    if (movements) movements.scafoldingBlocks = building
  }
  if (onNetherrack(bot, bot.entity.position.floored())) await stockUpBlocks(bot, want, { signal, log, timeLimit: FETCH_LIMIT_MS })
}

// (By hand it breaks, but gives nothing.)
const canDigNetherrack = (bot) => bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))

// Ground, that is, not a bridge or a thin ledge: two deep with most of its
// neighbours, and five deep in the middle.
const AROUND = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
function onGround (bot, feet, is = (block) => block?.boundingBox === 'block') {
  return [-1, -2].every((dy) => AROUND.filter(([dx, dz]) => is(bot.blockAt(feet.offset(dx, dy, dz)))).length >= 4) &&
    [-3, -4, -5].every((dy) => bot.blockAt(feet.offset(0, dy, 0))?.boundingBox === 'block')
}
const onNetherrack = (bot, feet) => onGround(bot, feet, (block) => block?.name === 'netherrack')

class GoalSolidGround extends goals.Goal {
  constructor (bot) {
    super()
    this.bot = bot
  }

  isEnd (node) {
    return onNetherrack(this.bot, new Vec3(node.x, node.y, node.z))
  }
}

/** Where to go when there's no way straight on: off to one side, then further to the other, and so on. */
export function detour (from, to, tries) {
  const way = new Vec3(to.x - from.x, 0, to.z - from.z).normalize()
  const side = tries % 2 === 0 ? 1 : -1
  return from.plus(new Vec3(-way.z * side, 0, way.x * side).scaled(STRETCH * (tries + 1))).floored()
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

/** Anywhere at most `left` blocks from a spot, not counting height. */
export class GoalCloser extends goals.Goal {
  constructor (to, left) {
    super()
    Object.assign(this, { x: to.x, z: to.z, left })
  }

  // (Steps go straight or diagonally, so that's how the distance left counts.
  // Doubled: a good way soon beats the very best way too late. Over open
  // lava, where every step takes a block, it got 12 blocks planned in 3 seconds.)
  heuristic (node) {
    const dx = Math.abs(this.x - node.x)
    const dz = Math.abs(this.z - node.z)
    return 2 * Math.max(0, Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz) - this.left)
  }

  isEnd (node) {
    return Math.hypot(this.x - node.x, this.z - node.z) <= this.left
  }
}
