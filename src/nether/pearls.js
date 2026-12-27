// Ender pearls: from endermen, best in a warped forest (they crowd there).
//
// Endermen are neutral: one turns on us when we look it in the eyes, or hit
// it. In Java they don't teleport away from a sword (only from arrows, water,
// and being stared at from closer than 4 blocks), so they can be fought, but
// they're fast and hit hard. So trap them in a boat first: a boat picks up
// a mob that's right up against it, and once it's sitting
// in it, it's stuck: it can't teleport while riding, and from the boat it
// can't reach us if we stand just outside its reach (ours is longer). Hit it
// until it dies, then break the boat and take it back.
//
//   a calm one       walk up to about 3 blocks (it doesn't mind, as long as
//                    we don't meet its eyes), and once it stands still put
//                    the boat down right beside it (not on it: the server
//                    won't put a boat down on a mob)
//   an angry one     shield up until it's next to us, then the boat beside it
//   neither worked   the old lure: a boat on the ground between us, then look
//                    it in the eyes so it runs at us (it gets in, or walks
//                    over it: endermen step up a full block)
//   no luck at all   fight it behind the shield, aiming low (never its eyes)
//
// An enderman drops a pearl half the time.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { countItem } from '../skills/inventory.js'
import { pickUpDrops, dropsNear } from '../skills/drops.js'
import { attack, holdingShield, reachTo } from '../skills/combat.js'
import { equipWeapon, swingWait } from '../skills/weapons.js'
import { hasShield } from '../skills/equipment.js'
import { isThreat, handle, release, isDying, isGone } from '../skills/mobs.js'
import { approach } from '../skills/collect.js'
import { scoutFor } from './scout.js'
import { leaveSpawner } from './blaze.js'
import { rememberPlace, recallPlace, forgetPlace } from './travel.js'
import { journeyTo } from '../skills/journey.js'
import { sleep, waitFor, at, whereTo } from '../util.js'
import { eat, bestFood } from '../skills/eat.js'

const { goals } = pathfinderPkg
const TIME_LIMIT_MS = 20 * 60_000
const SEARCH = 48 // endermen this close
const MAX_CLIMB = 4 // ...and about level with us
const FOREST_SEARCH = 3000 // blocks of scouting
const OTHER_FOREST_SEARCH = 300 // ...once we've been all over the one we found
const WAIT_FOR_SOME_MS = 15_000 // in the forest: wait this long for endermen to turn up
const PART_SIZE = 24 // blocks: then on to a part of it this far from where we've been
const FLOOR_BLOCKS = 16 // warped nylium in 8x8x8 blocks, to count as forest floor
const WALK_IN_MS = 45_000
const STARE_FROM = 5.5 // look it in the eyes from here (closer than 4, it teleports away)
const TOO_CLOSE_TO_STARE = 4.5
const BOAT_AHEAD = 2 // the boat goes this far from us, toward it
const STARE_MS = 4000
const BESIDE_TRIES = 3
// A boat (1.375 across) and an enderman (0.6) overlap with their middles
// under 0.99 apart along an axis, and the boat picks it up out to 1.19.
const NEXT_TO = 1.09
const BOAT_HALF = 0.6875 // half a boat's width
const PLACE_REACH = 4.4 // our eyes to where it goes down (the server allows 4.5)
const BESIDE_FROM = 3 // walk up to this far from a calm one...
const BESIDE_REACH = 4.3 // ...to put the boat down beside it (a boat goes down within 4.5 of our eyes)
const FOLLOW_MS = 15_000
const BOAT_APPEARS_MS = 800 // or it isn't going to: the server won't put it there
const CATCH_MS = 1000 // it's in the boat within a tick or two
const EYE_HEIGHT = 1.62
const TRAP_WAIT_MS = 8000 // for it to come and get in the boat
const BOATED_FIGHT_MS = 40_000
const NO_SWING_MS = 6000 // that long without getting a hit in: try something else
const PEARL_RADIUS = 20 // blocks: go back for one this close
const FIT_TO_FIGHT = 17 // health to start a fight with (it hits for up to 7)
const HEAL_FIRST_MS = 30_000
const THREAT_NEAR = 16
const SKIP_MS = 60_000 // one we couldn't get at: leave it this long
const STRAY_BOAT_RANGE = 32
const TRAPPED_REACH = 2 // an enderman in a boat can hit us about this far from it
const CLEAR_OF_BOAT = 4 // well out of its reach, to eat and heal
const CLEAR_MS = 3000
const WALK_TO_BOAT_MS = 15_000
const MAX_MOVES = 2 // times to look for a better place to stand, in one fight
const TOO_HURT = 10 // health: don't trade blows with one in a boat any more
// From an enderman in a boat, stand this far from the boat (along the
// furthest-apart axis): its reach from the boat is about 1.8 blocks, ours 3.
export const STANDOFF_MIN = 2.2
export const STANDOFF_MAX = 2.7
const STEP_IN = 0.4 // (or this much further, and a step closer)
const REACH = 2.9 // our eyes to the nearest bit of it...
const SERVER_REACH = 3 // ...and as far as the server lets us hit
const SWING_EVERY_MS = 650
const LEGS = 0.35 // aim this far up an enderman (of its 2.9): well clear of its eyes
const EYES = 2.55

// (mineflayer never clears `vehicle` when a rider gets off, only when it gets on something else.)
const riding = (e) => Boolean(e.vehicle) && e.vehicle.isValid !== false
const isBoatItem = (item) => /_(boat|raft)$/.test(item.name) && !item.name.includes('chest')
const isBoat = (entity) => /_(boat|raft)$/.test(entity?.name ?? '')

/**
 * Get `count` more ender pearls (until we have `total`, if given: pass it
 * when the job may restart partway).
 */
export async function getEnderPearls (bot, count, { signal, log = () => {}, say = log, timeLimit = TIME_LIMIT_MS, total } = {}) {
  const target = total ?? countItem(bot, 'ender_pearl') + count
  const until = Date.now() + timeLimit
  const skip = new Map() // enderman id -> leave it be until then
  await leaveSpawner(bot, { signal, log })
  while (countItem(bot, 'ender_pearl') < target) {
    signal?.throwIfAborted()
    if (Date.now() > until) throw new Error(`I only got ${count - (target - countItem(bot, 'ender_pearl'))} of ${count} ender pearls in time`)
    // A boat we put down and didn't get back (a fight took us away): fetch it first.
    const stray = strayBoat(bot)
    if (stray && !bot.inventory.items().some(isBoatItem)) await takeBoatBack(bot, stray, { signal })
    if (bot.health < 12 && !bestFood(bot)) throw new Error("I'm out of food and hurt: I need to go home and eat")
    // Pearls still lying about: something else came at us right after the
    // kill, or a reflex made it. (26 endermen killed, and only 4 pearls: it
    // had walked off without the rest.)
    if (pearlOnGround(bot)) {
      log('Picking up an ender pearl')
      const had = countItem(bot, 'ender_pearl')
      await pickUpDrops(bot, bot.entity.position.clone(), { signal, radius: PEARL_RADIUS, names: ['ender_pearl'], settle: 0 })
      if (countItem(bot, 'ender_pearl') > had) say(`Got an ender pearl (${countItem(bot, 'ender_pearl')} of ${target})`)
      continue
    }
    const pick = () => pickEnderman(bot, (e) => (skip.get(e.id) ?? 0) > Date.now())
    const enderman = pick()
    if (!enderman) {
      await findEndermen(bot, () => pick() ?? pearlOnGround(bot), { signal, log, say })
      await sleep(100, signal) // (never round and round without a pause)
      continue
    }
    // Nothing to stop its hits with: calm ones are best left calm.
    if (!hasShield(bot) && !bot.inventory.items().some(isBoatItem) && !isThreat(bot, enderman) && !strayBoat(bot)) {
      throw new Error('I have no shield and no boat: too dangerous to go after endermen')
    }
    if (!isThreat(bot, enderman) || isTrapped(enderman)) {
      if (isTrapped(enderman)) await getClear(bot, enderman.vehicle, { signal })
      await healFirst(bot, { signal, log })
    }
    const had = countItem(bot, 'ender_pearl')
    await hunt(bot, enderman, { signal, log })
    if (enderman.isValid) skip.set(enderman.id, Date.now() + SKIP_MS) // couldn't get at it: another one first
    if (countItem(bot, 'ender_pearl') > had) say(`Got an ender pearl (${countItem(bot, 'ender_pearl')} of ${target})`)
  }
  // Done, but not without the boat (a fight may have taken us away from it).
  const stray = strayBoat(bot)
  if (stray && !bot.inventory.items().some(isBoatItem)) await takeBoatBack(bot, stray, { signal })
}

// One lying about that we haven't just failed to get at.
const pearlOnGround = (bot) => dropsNear(bot, bot.entity.position, PEARL_RADIUS, ['ender_pearl'])[0] ?? null

/**
 * Before picking a fight with a calm enderman, badly hurt: eat, and give it a
 * while to heal. (It once started one with 12 health left, from the last.)
 */
export async function healFirst (bot, { signal, log = () => {}, maxMs = HEAL_FIRST_MS } = {}) {
  if (bot.health >= FIT_TO_FIGHT || !bestFood(bot)) return
  log(`Healing before the next enderman (health ${Math.round(bot.health)})`)
  bot.pathfinder.setGoal(null)
  const until = Date.now() + maxMs
  while (bot.health < FIT_TO_FIGHT && Date.now() < until) {
    signal?.throwIfAborted()
    if (bot.nearestEntity((e) => e.isValid !== false && isThreat(bot, e) && !trappedOutOfReach(bot, e) && e.position.distanceTo(bot.entity.position) < THREAT_NEAR)) return
    // (Health comes back fastest on a full stomach.)
    if (bot.food < 20 && bestFood(bot)) await eat(bot).catch(() => {})
    await sleep(250, signal)
  }
}

/** Is this an enderman stuck in a boat? */
export const isTrapped = (entity) => entity?.name === 'enderman' && isBoat(entity.vehicle) && riding(entity)

/** An enderman stuck in a boat, too far off to hit us: the pearl job deals with those. */
export function trappedOutOfReach (bot, entity) {
  return isTrapped(entity) && axisDistance(bot.entity.position, entity.vehicle.position) > TRAPPED_REACH
}

/**
 * Get out of reach of an enderman stuck in a boat: it can't come after us.
 * (Badly hurt, it walled itself in right beside one, and was hit five times
 * more while it built.)
 */
export async function getClear (bot, boat, { signal } = {}) {
  if (axisDistance(bot.entity.position, boat.position) > TRAPPED_REACH) return
  const { x, y, z } = boat.position
  await walk(bot, new goals.GoalInvert(new goals.GoalNear(x, y, z, CLEAR_OF_BOAT)), signal)
}

// A short walk: a few seconds at most, and it doesn't matter if it's cut short.
async function walk (bot, goal, signal, maxMs = CLEAR_MS) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), maxMs)
  try {
    await bot.pathfinder.goto(goal)
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The enderman to go for: one stuck in a boat first (a sure kill: maybe
 * ours, from before a fight took us away), else the nearest about level with us.
 */
export function pickEnderman (bot, skip = () => false) {
  const me = bot.entity.position
  const near = (e) => e.name === 'enderman' && e.isValid !== false && !isDying(bot, e) && !skip(e) &&
    e.position.distanceTo(me) <= SEARCH && Math.abs(e.position.y - me.y) <= MAX_CLIMB
  return bot.nearestEntity((e) => near(e) && isBoat(e.vehicle) && riding(e)) ??
    bot.nearestEntity((e) => near(e) && !riding(e))
}

/**
 * Real warped forest floor in sight, to stand on: warped nylium with open air
 * above, and plenty more of it around. (There was a single warped block on an
 * islet in the lava sea: the bot dug its way to it, under the lava, and
 * waited there for endermen for good.) One spot for each
 * part of the forest, nearest first.
 */
export function forestFloor (bot) {
  const id = bot.registry.blocksByName.warped_nylium.id
  const parts = new Map() // 8x8x8 part -> its spots
  for (const pos of bot.findBlocks({ matching: id, maxDistance: 128, count: 4000 })) {
    const key = `${pos.x >> 3},${pos.y >> 3},${pos.z >> 3}`
    if (!parts.has(key)) parts.set(key, [])
    parts.get(key).push(pos)
  }
  const open = (pos) => [1, 2, 3].every((dy) => bot.blockAt(pos.offset(0, dy, 0))?.boundingBox === 'empty')
  return [...parts.values()].filter((spots) => spots.length >= FLOOR_BLOCKS)
    .map((spots) => spots.find(open)?.offset(0, 1, 0)).filter(Boolean)
}

// Where we've looked for endermen in the forest we're in.
const looked = new WeakMap() // bot -> [positions]

/** The next part of the forest to look for endermen in: by one we can see but not get at, else the nearest we haven't been to. */
export function nextPart (bot, floor, been) {
  const fresh = floor.filter((spot) => been.every((p) => p.distanceTo(spot) > PART_SIZE))
  const seen = bot.nearestEntity?.((e) => e.name === 'enderman' && e.isValid !== false && !riding(e))
  if (!seen) return fresh[0] ?? null
  return fresh.sort((a, b) => a.distanceTo(seen.position) - b.distanceTo(seen.position))[0] ?? null
}

// To a part of the forest, unless an enderman we can get at turns up on the way.
async function goInForest (bot, spot, pick, { signal, log, say }) {
  const met = new AbortController()
  const watch = setInterval(() => { if (pick()) { met.abort(new Error('met an enderman')); bot.pathfinder.setGoal(null) } }, 500)
  const either = signal ? AbortSignal.any([signal, met.signal]) : met.signal
  try {
    await journeyTo(bot, spot, { what: 'the warped forest', signal: either, log, say })
    const timer = setTimeout(() => bot.pathfinder.setGoal(null), WALK_IN_MS)
    try {
      await bot.pathfinder.goto(new goals.GoalNear(spot.x, spot.y, spot.z, 3))
    } catch {
      either.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
    if (bot.entity.position.distanceTo(spot) > 5) await approach(bot, spot, { signal: either, log, near: 4 })
  } catch (err) {
    signal?.throwIfAborted()
    if (!met.signal.aborted) throw err
  } finally {
    clearInterval(watch)
  }
}

// None about: to a warped forest (scouting for one if none is in sight), and
// wait there a bit for some to turn up; then on to another part of it, and
// once we've been all over it, to another forest.
export async function findEndermen (bot, pick, { signal, log = () => {}, say = log, wait = WAIT_FOR_SOME_MS } = {}) {
  if (bot.game.dimension !== 'the_nether') throw new Error('No endermen about: they come out at night here, or crowd the Nether\'s warped forests')
  const me = bot.entity.position
  const been = looked.get(bot) ?? []
  const floor = forestFloor(bot)
  if (floor[0]) rememberPlace(bot, 'warped forest', floor[0])
  const next = nextPart(bot, floor, been)
  if (next) {
    looked.set(bot, [...been, next]) // (whether we get there or not)
    log(`${been.length ? 'On through' : 'To'} the warped forest, to ${at(next)}, ${whereTo(me, next)}`)
    await goInForest(bot, next, pick, { signal, log, say }).catch((err) => { signal?.throwIfAborted(); log(`Couldn't get there: ${err.message}`) })
    if (pick() || bot.entity.position.distanceTo(next) > PART_SIZE) return
    log(`In the warped forest at ${at(bot.entity.position)}: no endermen I can get at yet, waiting for some`)
    await waitFor(bot, () => Boolean(pick()), wait, signal)
    return
  }
  const known = recallPlace(bot, 'warped forest')
  if (known && !floor.length) {
    if (bot.blockAt(known)) forgetPlace(bot, 'warped forest') // we can see it from here, and it isn't one
    else return goInForest(bot, known, pick, { signal, log, say }).catch((err) => { signal?.throwIfAborted(); log(`Couldn't get there: ${err.message}`); forgetPlace(bot, 'warped forest') })
  }
  if (floor.length) log('Been all over this forest')
  const fresh = () => forestFloor(bot).find((spot) => been.every((p) => p.distanceTo(spot) > PART_SIZE)) ?? pick()?.position ?? null
  try {
    await scoutFor(bot, fresh, { signal, log, what: floor.length ? 'other part of the warped forest' : 'warped forest', maxDistance: floor.length ? OTHER_FOREST_SEARCH : FOREST_SEARCH, awayFrom: recallPlace(bot, 'blaze spawner') })
  } catch (err) {
    if (signal?.aborted || !floor.length) throw err
    looked.set(bot, []) // no other: look round this one again
  }
}

/** Kill one enderman: trapped in a boat if we have one, else behind the shield. Then pick up what it dropped. */
export async function hunt (bot, enderman, { signal, log = () => {} } = {}) {
  handle(bot, enderman) // the fight reflex would walk right into its reach
  let boat = null
  try {
    if (isBoat(enderman.vehicle) && riding(enderman)) {
      log('An enderman stuck in a boat: going for it')
      boat = enderman.vehicle
      const spot = axisDistance(bot.entity.position, boat.position) > STANDOFF_MAX + STEP_IN && standoffSpot(bot, enderman, boat)
      if (spot) await walk(bot, new goals.GoalBlock(Math.floor(spot.x), Math.floor(spot.y), Math.floor(spot.z)), signal, WALK_TO_BOAT_MS)
      await fightBoated(bot, enderman, boat, signal, log)
    } else if (!isThreat(bot, enderman) && bot.inventory.items().some(isBoatItem)) {
      const trap = await boatBeside(bot, enderman, { signal, log })
      boat = trap.boat
      if (trap.caught) {
        await fightBoated(bot, enderman, boat, signal, log)
      } else if (enderman.isValid && !isThreat(bot, enderman) && hasShield(bot) && bot.inventory.items().some(isBoatItem)) {
        boat = await boatTrap(bot, enderman, { signal, log }) ?? boat
      }
    }
    if (!isGone(bot, enderman) && !fairFight(bot, enderman)) {
      log(`Leaving the enderman be: ${isTrapped(enderman) ? "I can't get at it from a safe spot" : 'I have no shield'}`)
    } else if (!isGone(bot, enderman)) {
      log(hasShield(bot) ? 'Fighting the enderman behind my shield' : 'Fighting the enderman: it came at me, and I have no shield')
      await attack(bot, enderman, { signal, provoke: true, giveUpAfterMs: 30_000 })
    }
  } finally {
    release(bot, enderman)
  }
  if (isGone(bot, enderman)) await pickUpDrops(bot, enderman.position, { signal, radius: 6 })
  if (boat?.isValid && !(isTrapped(enderman) && !isGone(bot, enderman))) await takeBoatBack(bot, boat, { signal })
}

// Worth going up to it and trading blows? Behind a shield, yes (one in a boat,
// not when we're hurt). Without one, only if it's after us anyway.
function fairFight (bot, enderman) {
  if (isTrapped(enderman)) return hasShield(bot) && bot.health > TOO_HURT
  return hasShield(bot) || isThreat(bot, enderman)
}

/**
 * Walk up to a calm enderman and put the boat down right beside it, close
 * enough to pick it up. A few tries (it wanders, and a boat that misses we
 * pick up again). Not with an angry one: boats caught 3 of those out of 9,
 * and all the while it stood there, shield down, being hit. Behind the shield
 * it wins. Resolves to { boat, caught }: the boat put down last (to take back
 * afterwards), and whether the enderman is sitting in it.
 */
export async function boatBeside (bot, enderman, { signal, log = () => {}, tries = BESIDE_TRIES } = {}) {
  let boat = null
  const calm = () => enderman.isValid && !isThreat(bot, enderman)
  for (let attempt = 1; attempt <= tries && calm() && bot.inventory.items().some(isBoatItem); attempt++) {
    await walkUpTo(bot, enderman, signal)
    if (!calm()) break
    const reach = placingReach(bot, enderman)
    if (reach > BESIDE_REACH) {
      log(`Couldn't get close enough to put a boat beside the enderman (${reach.toFixed(1)} blocks)`)
      continue
    }
    boat = await dropBoatBeside(bot, enderman, signal, log)
    await equipWeapon(bot)
    if (!boat) {
      log("Couldn't put the boat down beside the enderman")
      continue
    }
    await waitFor(bot, () => !enderman.isValid || enderman.vehicle === boat, CATCH_MS, signal)
    if (enderman.vehicle === boat && riding(enderman)) {
      log(`Got the enderman in the boat (put it down beside a calm one, try ${attempt})`)
      return { boat, caught: true }
    }
    log(`The boat missed the enderman (try ${attempt}): it landed ${boat.position.distanceTo(enderman.position).toFixed(1)} from it`)
    if (calm()) await takeBoatBack(bot, boat, { signal })
  }
  if (enderman.isValid && !calm()) log('The enderman turned on me: no more boats')
  return { boat, caught: false }
}

// From our eyes to the ground at its feet: a boat goes down within 4.5.
function placingReach (bot, enderman) {
  return bot.entity.position.offset(0, EYE_HEIGHT, 0).distanceTo(new Vec3(enderman.position.x, Math.floor(enderman.position.y + 0.01), enderman.position.z))
}

// Up to BESIDE_FROM blocks from a calm one, following it as it wanders (a
// route to where it was, it had walked on 5 blocks by the time we got
// there). Not looking it in the eyes on the way: the pathfinder looks level,
// well under its eyes this close.
async function walkUpTo (bot, enderman, signal) {
  const close = () => !enderman.isValid || isThreat(bot, enderman) ||
    (horizontalDistance(bot.entity.position, enderman.position) <= BESIDE_FROM && Math.abs(enderman.position.y - bot.entity.position.y) < 2)
  if (close()) return
  bot.pathfinder.setGoal(new goals.GoalFollow(enderman, BESIDE_FROM - 1), true)
  try {
    await waitFor(bot, close, FOLLOW_MS, signal)
  } finally {
    bot.pathfinder.setGoal(null)
  }
  signal?.throwIfAborted()
}

// Put the boat down on the ground right beside it, once it stands still.
// Resolves to the boat, or null.
async function dropBoatBeside (bot, enderman, signal, log = () => {}) {
  // Boat in hand first, and where it goes worked out at the last moment:
  // there's a tenth of a block either way to get it in.
  await bot.equip(bot.inventory.items().find(isBoatItem), 'hand')
  await standsStill(bot, enderman, { signal })
  if (isThreat(bot, enderman)) return null
  const fmt = (v) => `${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)}`
  const was = enderman.position.clone()
  const at = besideSpot(bot, enderman)
  if (!at) { log(`No open ground beside the enderman at ${fmt(enderman.position)}`); return null }
  const boat = await useBoat(bot, at, signal)
  log(`Boat aimed at ${fmt(at)}, the enderman at ${fmt(was)} (then ${fmt(enderman.position)}): ${boat ? `landed at ${fmt(boat.position)}` : 'none appeared'}`)
  return boat
}

/**
 * Where the boat's middle goes: NEXT_TO from the enderman's middle along one
 * axis (boxes go by axes). Closer and the boat would overlap it, and the
 * server refuses a boat put down on a mob; a bit further and the boat doesn't
 * reach it (measured live: 1.0 to 1.15 caught it every time, 1.2 never). It
 * mustn't touch us either (the same check), so the sides square to us come
 * first; and it has to be on open ground within reach. Or null.
 */
export function besideSpot (bot, enderman) {
  const e = enderman.position
  const me = bot.entity.position
  const toUs = me.minus(e)
  const facing = (side) => Math.abs(side.x * toUs.x + side.z * toUs.z) // 0 for the sides square to us
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
    .sort((a, b) => facing(a) - facing(b) || (a.x * toUs.x + a.z * toUs.z) - (b.x * toUs.x + b.z * toUs.z))
  for (const side of sides) {
    const at = new Vec3(e.x + side.x * NEXT_TO, Math.floor(e.y + 0.01), e.z + side.z * NEXT_TO)
    const cell = at.floored()
    const open = [0, 1].every((up) => bot.blockAt(cell.offset(0, up, 0))?.boundingBox === 'empty' && !/lava|fire/.test(bot.blockAt(cell.offset(0, up, 0))?.name))
    if (!open || bot.blockAt(cell.offset(0, -1, 0))?.boundingBox !== 'block' || !boatFits(bot, at)) continue
    const touchesUs = Math.abs(at.x - me.x) < BOAT_HALF + 0.3 + 0.05 && Math.abs(at.z - me.z) < BOAT_HALF + 0.3 + 0.05
    const reach = me.offset(0, EYE_HEIGHT, 0).distanceTo(at)
    if (!touchesUs && reach <= PLACE_REACH) return at
  }
  return null
}

// Room for the whole boat, not just its middle: with a block sticking up at
// one corner the server won't put it down. (In a flat test arena 20 boats out
// of 21 went down; in a real warped forest, 4 out of 32.)
function boatFits (bot, at) {
  for (let x = Math.floor(at.x - BOAT_HALF); x <= Math.floor(at.x + BOAT_HALF); x++) {
    for (let z = Math.floor(at.z - BOAT_HALF); z <= Math.floor(at.z + BOAT_HALF); z++) {
      if (bot.blockAt(new Vec3(x, at.y, z))?.boundingBox !== 'empty') return false
    }
  }
  return true
}

// Until it has stood still for a few ticks (or a couple of seconds).
async function standsStill (bot, enderman, { ticks = 3, timeoutMs = 2500, signal } = {}) {
  let last = enderman.position.clone()
  let still = 0
  await waitFor(bot, () => {
    if (!enderman.isValid || isThreat(bot, enderman)) return true
    still = enderman.position.distanceTo(last) < 0.01 ? still + 1 : 0
    last = enderman.position.clone()
    return still >= ticks
  }, timeoutMs, signal)
}

const horizontalDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

/**
 * Lure an enderman into a boat and kill it there. Resolves to the boat we
 * put down (to take back afterwards), or null if we never put one down.
 * The enderman is dead when it worked; still alive (angry, most likely) when not.
 */
export async function boatTrap (bot, enderman, { signal, log = () => {} } = {}) {
  const dist = (a) => a.position.distanceTo(bot.entity.position).toFixed(1)
  await keepDistance(bot, enderman, signal)
  if (!enderman.isValid || isThreat(bot, enderman)) return null
  const boat = await placeBoat(bot, enderman, signal)
  if (!boat) {
    log("Couldn't put the boat down here")
    return null
  }
  log(`Boat down ${dist(boat)} blocks off, the enderman ${dist(enderman)} (${boat.position.distanceTo(enderman.position).toFixed(1)} beyond the boat)`)
  await equipWeapon(bot)
  if (!(await stareDown(bot, enderman, signal))) {
    log(`The enderman wouldn't look my way (${enderman.isValid ? `${dist(enderman)} blocks off` : 'gone'})`)
    return boat
  }
  log(`Stared the enderman down from ${dist(enderman)} blocks`)
  const shield = holdingShield(bot)
  if (shield) bot.activateItem(true) // in case it comes around the boat
  try {
    await waitFor(bot, () => {
      if (enderman.isValid) bot.lookAt(enderman.position.offset(0, enderman.height * LEGS, 0), true)
      return !enderman.isValid || enderman.vehicle === boat || enderman.position.distanceTo(bot.entity.position) < 1.8
    }, TRAP_WAIT_MS, signal)
  } finally {
    if (shield) bot.deactivateItem()
  }
  if (enderman.vehicle !== boat) {
    const where = !enderman.isValid ? 'it vanished' : `it's ${dist(enderman)} blocks off, ${enderman.position.distanceTo(boat.position).toFixed(1)} from the boat`
    log(`The enderman didn't get in the boat: ${where}`)
    return boat
  }
  log('Got the enderman in the boat')
  await fightBoated(bot, enderman, boat, signal, log)
  return boat
}

// Get about STARE_FROM blocks from it: close enough to stare down, not so
// close that staring makes it teleport away.
async function keepDistance (bot, enderman, signal) {
  for (let i = 0; i < 3 && enderman.isValid; i++) {
    const d = enderman.position.distanceTo(bot.entity.position)
    if (d >= TOO_CLOSE_TO_STARE && d <= STARE_FROM + 1.5) return
    const goal = d > STARE_FROM
      ? new goals.GoalNear(enderman.position.x, enderman.position.y, enderman.position.z, STARE_FROM)
      : new goals.GoalInvert(new goals.GoalNear(enderman.position.x, enderman.position.y, enderman.position.z, STARE_FROM))
    const timer = setTimeout(() => bot.pathfinder.setGoal(null), 15_000)
    try {
      await bot.pathfinder.goto(goal)
    } catch {
      signal?.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Where the boat goes: the open spot on the ground BOAT_AHEAD blocks from `from` toward `to`, or null. */
export function boatSpot (bot, from, to) {
  const way = new Vec3(to.x - from.x, 0, to.z - from.z)
  if (way.norm() < BOAT_AHEAD + 1) return null
  const ahead = from.plus(way.scaled(BOAT_AHEAD / way.norm())).floored()
  for (const dy of [0, -1, 1]) {
    const cell = ahead.offset(0, dy, 0)
    const ground = bot.blockAt(cell.offset(0, -1, 0))
    const open = [0, 1].every((up) => bot.blockAt(cell.offset(0, up, 0))?.boundingBox === 'empty' && !/lava|fire/.test(bot.blockAt(cell.offset(0, up, 0))?.name))
    if (ground?.boundingBox === 'block' && open && boatFits(bot, cell.offset(0.5, 0, 0.5))) return cell
  }
  return null
}

// Boats we've put down (by entity id), to take back even after the job restarts.
const ourBoats = new Set()

/** One of our boats still lying about, empty (or with a dead rider), within reach of a short walk. */
export function strayBoat (bot) {
  for (const id of ourBoats) {
    const boat = bot.entities?.[id]
    if (!boat || boat.isValid === false) { ourBoats.delete(id); continue }
    const riders = (boat.passengers ?? []).filter((p) => p.isValid !== false)
    if (riders.length === 0 && boat.position.distanceTo(bot.entity.position) <= STRAY_BOAT_RANGE) return boat
  }
  return null
}

// Put a boat down between us and it. Resolves to the boat, or null.
async function placeBoat (bot, enderman, signal) {
  const cell = boatSpot(bot, bot.entity.position, enderman.position)
  if (!cell) return null
  return useBoat(bot, cell.offset(0.5, 0, 0.5), signal)
}

// Put a boat down on the ground at `at` (a point on a block's top). Resolves
// to the boat, or null. (Boats are placed with a plain right click at the
// ground: the server traces our line of sight to the spot, through any mob.
// mineflayer's placeEntity doesn't know 1.21's boat names, oak_boat and so on.)
async function useBoat (bot, at, signal) {
  if (!isBoatItem(bot.heldItem ?? { name: '' })) await bot.equip(bot.inventory.items().find(isBoatItem), 'hand')
  const spawned = new Promise((resolve) => {
    const near = (e) => isBoat(e) && e.position.distanceTo(at) < 2.5
    const onSpawn = (e) => { if (near(e)) { clearTimeout(timer); bot.off('entitySpawn', onSpawn); resolve(e) } }
    const timer = setTimeout(() => { bot.off('entitySpawn', onSpawn); resolve(Object.values(bot.entities).find(near) ?? null) }, BOAT_APPEARS_MS)
    bot.on('entitySpawn', onSpawn)
  })
  await bot.lookAt(at, true)
  bot.activateItem()
  bot.deactivateItem()
  signal?.throwIfAborted()
  const boat = await spawned
  if (boat) ourBoats.add(boat.id)
  return boat
}

// Look it in the eyes until it turns on us (it screams: the "creepy" flag).
// Not if it's come too close: then it'd teleport away instead.
async function stareDown (bot, enderman, signal) {
  const until = Date.now() + STARE_MS
  while (Date.now() < until && enderman.isValid) {
    if (isThreat(bot, enderman)) return true
    if (enderman.position.distanceTo(bot.entity.position) < TOO_CLOSE_TO_STARE) return false
    await bot.lookAt(enderman.position.offset(0, EYES, 0), true)
    await sleep(50, signal)
  }
  return isThreat(bot, enderman)
}

/** How far apart two spots are along whichever axis they're furthest apart on (boxes reach that way). */
export const axisDistance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z))

/**
 * Where a rider really is: sitting in its boat. (mineflayer doesn't move
 * riders along with what they ride, so its own idea of the position is
 * wherever the rider was before it got in: reaching for that, the bot never
 * swung once in 40 seconds.)
 */
export function seated (rider, boat) {
  return { name: rider.name, width: rider.width ?? 0.6, height: rider.height ?? 2.9, position: boat.position.clone() }
}

/**
 * What to do this moment, against an enderman stuck in a boat: 'back' off
 * (in its reach), step 'in' (out of ours), or 'hit'.
 */
export function standoff (bot, enderman, boat) {
  const apart = axisDistance(bot.entity.position, boat.position)
  if (apart < STANDOFF_MIN) return 'back'
  if (apart > STANDOFF_MAX || reachTo(bot, seated(enderman, boat)) > REACH) return 'in'
  return 'hit'
}

/**
 * Somewhere to stand and hit an enderman in a boat from: out of its reach,
 * inside ours, with nothing in between, and not past the boat to get there.
 * The nearest one's middle, or null.
 */
export function standoffSpot (bot, enderman, boat) {
  const me = bot.entity.position
  const it = seated(enderman, boat)
  const around = Math.ceil(STANDOFF_MAX + STEP_IN)
  let best = null
  for (let dx = -around; dx <= around; dx++) {
    for (let dz = -around; dz <= around; dz++) {
      for (const dy of [0, 1, -1]) {
        const cell = boat.position.floored().offset(dx, dy, dz)
        const spot = cell.offset(0.5, 0, 0.5)
        const apart = axisDistance(spot, boat.position)
        if (apart < STANDOFF_MIN || apart > STANDOFF_MAX + STEP_IN || !standable(bot, cell)) continue
        if (reachTo({ entity: { position: spot } }, it) > REACH + STEP_IN) continue
        if (!openBetween(bot, spot.offset(0, EYE_HEIGHT, 0), boat.position.offset(0, 1, 0))) continue
        if (passes(me, spot, boat.position)) continue
        const cost = spot.distanceTo(me) + (apart > STANDOFF_MAX ? 1 : 0)
        if (!best || cost < best.cost) best = { spot, cost }
      }
    }
  }
  return best?.spot ?? null
}

const dangerous = (block) => !block || /lava|fire|magma/.test(block.name)

// Room to stand in a cell, on solid ground.
function standable (bot, cell) {
  const [ground, feet, head] = [-1, 0, 1].map((dy) => bot.blockAt(cell.offset(0, dy, 0)))
  return ground?.boundingBox === 'block' && !dangerous(ground) && [feet, head].every((b) => !dangerous(b) && b.boundingBox === 'empty')
}

// Every point between two, a fifth of a block apart.
function * between (from, to) {
  const steps = Math.ceil(from.distanceTo(to) * 5)
  for (let i = 1; i < steps; i++) yield from.plus(to.minus(from).scaled(i / steps))
}

const openBetween = (bot, from, to) => [...between(from, to)].every((p) => bot.blockAt(p.floored())?.boundingBox !== 'block')

// Would we walk into the boat on the way there? (The pathfinder doesn't know it's there.)
const passes = (from, to, boat) => [...between(from, to)].some((p) => axisDistance(p, boat) < BOAT_HALF + 0.3)

// Hit it from just outside its reach until it's dead (or out of the boat).
async function fightBoated (bot, enderman, boat, signal, log = () => {}) {
  let shieldUp = false
  const raise = (up) => {
    if (up === shieldUp || (up && !holdingShield(bot))) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  const started = Date.now()
  let lastSwing = 0
  let moves = 0
  let hits = 0
  let lastReport = started
  const health = () => enderman.metadata?.[bot.registry.entitiesByName.enderman.metadataKeys.indexOf('health')]
  const report = (move) => `${move}, ${axisDistance(bot.entity.position, boat.position).toFixed(2)} from the boat, reach ${reachTo(bot, seated(enderman, boat)).toFixed(2)}, ${hits} hits, its health ${health() ?? '?'}`
  try {
    while (enderman.isValid && boat.isValid !== false && enderman.vehicle === boat && Date.now() - started < BOATED_FIGHT_MS) {
      signal?.throwIfAborted()
      await bot.lookAt(boat.position.offset(0, enderman.height * LEGS, 0), true)
      if (await equipWeapon(bot)) lastSwing = Date.now() // (what we had may just have worn out)
      let move = standoff(bot, enderman, boat)
      // In its reach with our back to a wall: don't stand there taking its hits.
      // (It did, for 10 seconds, and then the rest of its health went.)
      if (move === 'back' && !safeStep(bot, -1) && axisDistance(bot.entity.position, boat.position) <= TRAPPED_REACH) {
        const spot = moves++ < MAX_MOVES ? standoffSpot(bot, enderman, boat) : null
        if (spot) {
          log(`In reach of the enderman in the boat, with no room to step back: moving to ${at(spot)}`)
          raise(false)
          await walk(bot, new goals.GoalBlock(Math.floor(spot.x), Math.floor(spot.y), Math.floor(spot.z)), signal)
          continue
        }
        if (!holdingShield(bot) || bot.health <= TOO_HURT) {
          await getClear(bot, boat, { signal })
          break
        }
      }
      // No room to step back (a drop, a wall), or in? Hit it from here, then, if
      // we can at all. It stood on a ledge like that for 40 seconds without a
      // single swing, and a centimetre too far off for as long.
      if (move !== 'hit' && !safeStep(bot, move === 'back' ? -1 : 1) && reachTo(bot, seated(enderman, boat)) < SERVER_REACH) move = 'hit'
      if (Date.now() - Math.max(lastSwing, started) > NO_SWING_MS) break // can't get at it from here
      if (Date.now() - lastReport > 2000) { lastReport = Date.now(); log(`Boat fight: ${report(move)}`) }
      bot.setControlState('back', move === 'back' && safeStep(bot, -1))
      bot.setControlState('forward', move === 'in' && safeStep(bot, 1))
      if (move === 'hit' && Date.now() - lastSwing >= swingWait(bot, SWING_EVERY_MS)) {
        raise(false)
        bot.attack(enderman)
        hits++
        lastSwing = Date.now()
      } else {
        raise(true)
      }
      await sleep(50, signal)
    }
  } finally {
    bot.setControlState('back', false)
    bot.setControlState('forward', false)
    raise(false)
    const why = !enderman.isValid ? 'killed it' : boat.isValid === false ? 'the boat broke' : enderman.vehicle !== boat ? 'it got out' : "couldn't get at it"
    log(`Boat fight over after ${((Date.now() - started) / 1000).toFixed(0)}s: ${why} (${hits} hits)`)
  }
}

// Solid ground (no lava, fire or a drop) a step ahead (1) or behind (-1) the
// way we face. Ahead, a block lower will do.
function safeStep (bot, direction) {
  const yaw = bot.entity.yaw
  const step = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw)).scaled(direction * 0.8)
  const cell = bot.entity.position.plus(step).floored()
  const open = (b) => !dangerous(b) && b.boundingBox === 'empty'
  if (!open(bot.blockAt(cell))) return false
  const below = bot.blockAt(cell.offset(0, -1, 0))
  const ground = direction > 0 && open(below) ? bot.blockAt(cell.offset(0, -2, 0)) : below
  return ground?.boundingBox === 'block' && !dangerous(ground)
}

// Break the boat (a sword hit does it) and pick it up.
async function takeBoatBack (bot, boat, { signal }) {
  const where = boat.position.clone()
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), 10_000)
  try {
    await bot.pathfinder.goto(new goals.GoalNear(where.x, where.y, where.z, 2))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
  for (let i = 0; i < 4 && boat.isValid; i++) {
    await bot.lookAt(boat.position, true)
    bot.attack(boat)
    await sleep(400, signal)
  }
  if (!boat.isValid) ourBoats.delete(boat.id)
  await pickUpDrops(bot, where, { signal, radius: 4 })
}
