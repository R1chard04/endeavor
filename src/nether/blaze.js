// Blaze rods: from the blaze spawner in a Nether fortress.
//
// Find the fortress (nether bricks), then its spawner (in the Nether only
// fortresses have spawners, and theirs are blaze spawners), then stay within
// a few blocks of it: a spawner only spawns with a player close by. The
// survival reflexes do the fighting (shield up against the fireballs,
// lowered to swing), and between fights we pick up the rods. Blazes drop a
// rod half the time.

import pathfinderPkg from 'mineflayer-pathfinder'
import { countItem } from '../skills/inventory.js'
import { pickUpDrops, dropsNear } from '../skills/drops.js'
import { leaveAlone, fightFor } from '../skills/mobs.js'
import { spot, scoutFor } from './scout.js'
import { rememberPlace, recallPlace, forgetPlace } from './travel.js'
import { approach } from '../skills/collect.js'
import { journeyTo } from '../skills/journey.js'
import { sleep, at, whereTo } from '../util.js'
import { eat, bestFood } from '../skills/eat.js'
import { takeCover, canTakeCover, stockUpBlocks, coverBlocks, COVER_BLOCKS } from '../skills/cover.js'
import { noBuildingNear, inSpawnerRange } from '../movement.js'

const { goals } = pathfinderPkg
// Right by the spawner: blazes appear within 4 blocks of it, so most are in
// reach as they come. (5 off, in a real fortress that was often a floor
// below or a corridor away, and none came in reach.)
const STAY_WITHIN = 2
const DROPS_RADIUS = 12
const TIME_LIMIT_MS = 15 * 60_000
const BRICKS = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs']
const FORTRESS_HOPS = 6
// Fortresses (or bastions) stand one to a region about 430 blocks across,
// and we see about 160 blocks either side as we go: far enough in a
// straight line, one nearly always shows up.
const FORTRESS_SEARCH = 3000
const RECOVER_BELOW = 14 // health: back off from the spawner, eat and heal
const RECOVERED = 18
const SPAWNER_RANGE = 16 // a spawner stops spawning with nobody this close
const BLAZE_SHOOTS_FROM = 48
const PATH_TIME_LIMIT_MS = 20_000
const SPAWNER_CAMP = 40 // blocks from it, across: out of the way of its blazes, to get ready
const CLIMB_BLOCKS = 16 // to build up to the spawner with, plus a block a block of height
const CLEAR_OF_SPAWNER = 32 // done with the blazes: get this far from their spawner
const LEAVE_LEG_MS = 15_000
const DIG_TIME_LIMIT_MS = 3 * 60_000

let lastSpawner = null
let saidWaiting = null // for how many rods we last said we're waiting

/**
 * Get `count` more blaze rods: until we have `total` (default: `count` more
 * than now; pass it when the job may be restarted partway).
 */
export async function getBlazeRods (bot, count, { signal, log = () => {}, say = log, timeLimit = TIME_LIMIT_MS, total } = {}) {
  if (bot.game.dimension !== 'the_nether') throw new Error('Blazes live in the Nether: take me there first (!nether)')
  const target = total ?? countItem(bot, 'blaze_rod') + count
  const spawner = await findBlazeSpawner(bot, { signal, log })
  // (The task restarts after every fight: say so the first time only.)
  if (!spawner.equals(lastSpawner ?? spawner.offset(1, 0, 0))) say(`Found a blaze spawner at ${at(spawner)}, ${whereTo(bot.entity.position, spawner)}`)
  lastSpawner = spawner
  noBuildingNear(bot, spawner, SPAWNER_RANGE)
  const until = Date.now() + timeLimit
  fightFor(bot, 'blaze_rod', target)
  try {
    while (countItem(bot, 'blaze_rod') < target) {
      signal?.throwIfAborted()
      if (Date.now() > until) throw new Error(`I only got ${countItem(bot, 'blaze_rod') - (target - count)} of ${count} blaze rods in time`)
      // Healing takes food: without any, stop while we can still get home.
      if (bot.health < RECOVER_BELOW && !bestFood(bot)) throw new Error("I'm out of food and hurt: I need to go home and eat")
      if (bot.health < RECOVER_BELOW) await recover(bot, spawner, { signal, log })
      // Rods first, wherever the fight took us, then back to the spawner. Only
      // rods: it used to go round for every bit of junk it had thrown away too.
      const around = [bot.entity.position.clone(), spawner].find((spot) => dropsNear(bot, spot, DROPS_RADIUS, ['blaze_rod']).length > 0)
      if (around) {
        log('Picking up blaze rods')
        await pickUpDrops(bot, around, { signal, radius: DROPS_RADIUS, names: ['blaze_rod'], settle: 0 })
        continue
      }
      if (bot.entity.position.distanceTo(spawner) > STAY_WITHIN + 2) await goToSpawner(bot, spawner, { signal, log, say })
      // Blazes come to us; the reflexes take them on. (A spawner takes 10 to 40 seconds between lots.)
      const have = countItem(bot, 'blaze_rod')
      if (saidWaiting !== have) log(`Waiting for more blazes at ${at(bot.entity.position)} (the spawner is ${whereTo(bot.entity.position, spawner)}; ${have} of ${target} rods)`)
      saidWaiting = have
      await sleep(250, signal)
    }
  } finally {
    if (!signal?.aborted) fightFor(bot, null) // (a fight interrupts us: we carry on after it)
  }
}

/**
 * Done with the blazes: get well away from their spawner, without turning
 * back to fight. A spawner keeps making more for as long as we're within 16
 * blocks of it, so with its rods in hand the bot fought on there for
 * minutes. Those that follow us out are fought once we're clear.
 */
export async function leaveSpawner (bot, { signal, log = () => {} } = {}) {
  const spawner = bot.game.dimension === 'the_nether' && recallPlace(bot, 'blaze spawner')
  const distance = () => bot.entity.position.distanceTo(spawner)
  if (!spawner || distance() >= CLEAR_OF_SPAWNER) return
  const there = bot.blockAt(spawner)
  if (there && there.name !== 'spawner') return forgetPlace(bot, 'blaze spawner') // someone broke it
  log(`Leaving the blaze spawner (${distance().toFixed(0)} blocks off)`)
  const before = distance()
  leaveAlone(bot, 'blaze', LEAVE_LEG_MS)
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), LEAVE_LEG_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(spawner.x, spawner.y, spawner.z, CLEAR_OF_SPAWNER)))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
    // Clear of it, or getting nowhere: fight whatever is still after us.
    if (!signal?.aborted || distance() < before + 3) leaveAlone(bot, 'blaze', 0)
  }
}

// To the spawner: a stretch at a time while it's far off, then stock up on
// blocks, and then the pathfinder, or if that gets nowhere, dig toward it a
// few blocks at a time. (A fortress is walls and bridges high over lava;
// from under one, a single search for the way up to its spawner kept timing
// out, and the bot stood at the foot of a pillar for minutes.)
export async function goToSpawner (bot, spawner, { signal, log, say }) {
  await journeyTo(bot, spawner, { what: 'the blaze spawner', near: SPAWNER_CAMP, signal, log, say })
  log(`To the spawner at ${at(spawner)}: I'm at ${at(bot.entity.position)}, it's ${whereTo(bot.entity.position, spawner)}`)
  // Getting up to one takes blocks to build with, and so does walling
  // ourselves in to heal. (The way there may have used them all up: it got
  // there with none, and could only run when it was hurt.)
  // Not within its range, though: it'd be making more blazes all the while.
  if (inSpawnerRange(bot, undefined, 2) && !canTakeCover(bot)) {
    log(`Too few blocks to wall myself in with (${coverBlocks(bot)}): out of the spawner's range to get some`)
    await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(spawner.x, spawner.y, spawner.z, SPAWNER_RANGE + 4))).catch(() => signal?.throwIfAborted())
  }
  const want = CLIMB_BLOCKS + 2 * COVER_BLOCKS + Math.max(0, spawner.y - bot.entity.position.y)
  if (!inSpawnerRange(bot) && coverBlocks(bot) < want * 0.75) await stockUpBlocks(bot, want, { signal, log })
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), PATH_TIME_LIMIT_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalNear(spawner.x, spawner.y, spawner.z, STAY_WITHIN))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
  if (bot.entity.position.distanceTo(spawner) <= STAY_WITHIN + 2) return
  await approach(bot, spawner, { signal, log, near: STAY_WITHIN + 1, timeLimit: DIG_TIME_LIMIT_MS }).catch((err) => {
    signal?.throwIfAborted()
    log(`Couldn't get to the spawner: ${err.message}`)
  })
}

/**
 * A blaze spawner: one in sight, or else find the fortress and go through
 * it until one shows up: to the bricks we saw, then on to the part of it
 * furthest from where we've been, a few times.
 */
export async function findBlazeSpawner (bot, { signal, log = () => {} } = {}) {
  const found = (pos) => { rememberPlace(bot, 'blaze spawner', pos); return pos }
  const inSight = () => spot(bot, 'spawner', 96)
  if (inSight()) return found(inSight())
  // One we found before: trust it (the job gets us there), unless it's in
  // sight and gone. (From under a fortress the spawner can be out of sight;
  // searching the fortress again from down there, the bot gave up and went
  // off for pearls instead.)
  const known = recallPlace(bot, 'blaze spawner')
  if (known) {
    const block = bot.blockAt(known)
    if (!block || block.name === 'spawner') return known
    log(`The blaze spawner I remembered at ${known} isn't there any more`)
    forgetPlace(bot, 'blaze spawner')
  }
  const bricks = await scoutFor(bot, () => spot(bot, BRICKS), { signal, log, what: 'Nether fortress', maxDistance: FORTRESS_SEARCH })
  log(`Found a fortress at ${bricks}`)
  const visited = [bot.entity.position.clone()]
  let next = bricks
  for (let hop = 0; hop < FORTRESS_HOPS; hop++) {
    await toBricks(bot, next, { signal, log }).catch((err) => { signal?.throwIfAborted(); log(`On through the fortress: ${err.message}`) })
    visited.push(bot.entity.position.clone())
    if (inSight()) return found(inSight())
    next = furthestPart(bot, visited)
    if (!next) break
  }
  throw new Error("I couldn't find the fortress's blaze spawner")
}

async function toBricks (bot, bricks, { signal, log }) {
  await journeyTo(bot, bricks, { what: 'the fortress', signal, log })
  await approach(bot, bricks, { signal, log, near: 6 })
}

// The bit of fortress (in sight) furthest from everywhere we've been, within reason.
export function furthestPart (bot, visited) {
  const ids = BRICKS.map((n) => bot.registry.blocksByName[n].id)
  const blocks = bot.findBlocks({ matching: ids, maxDistance: 96, count: 400 })
  let best = null
  for (const pos of blocks) {
    const away = Math.min(...visited.map((v) => v.distanceTo(pos)))
    if (away > 12 && (!best || away > best.away)) best = { pos, away }
  }
  return best?.pos ?? null
}

// Heal before going back: with blazes about (they shoot from up to 48
// blocks), walled in where we are; otherwise out of the spawner's range (so
// no more come), eating. (Walking off in the open with blazes 20 blocks off
// still shooting killed it once.)
async function recover (bot, spawner, { signal, log }) {
  const blaze = bot.nearestEntity((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) <= BLAZE_SHOOTS_FROM)
  if (blaze && canTakeCover(bot)) return takeCover(bot, { signal, log, from: blaze, healTo: RECOVERED })
  log(`Backing off from the spawner to heal (health ${Math.round(bot.health)})`)
  await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(spawner.x, spawner.y, spawner.z, SPAWNER_RANGE + 4))).catch(() => signal?.throwIfAborted())
  const until = Date.now() + 60_000
  while (bot.health < RECOVERED && Date.now() < until) {
    if (bot.food < 20 && bestFood(bot)) await eat(bot).catch(() => {})
    await sleep(1000, signal)
  }
}
