// Ender pearls: from endermen, best in a warped forest (they crowd there).
//
// Endermen are neutral: one turns on us when we look it in the eyes, or hit
// it. In Java they don't teleport away from a sword (only from arrows, water,
// and being stared at from closer than 4 blocks), so they can be fought, but
// they're fast and hit hard. The trick: put a boat on the ground between us
// and one, then look it in the eyes. It runs at us, walks into the boat and
// sits down in it, and there it's stuck: it can't teleport while riding, and
// from the boat it can't reach us if we stand just outside its reach (ours is
// longer). Hit it until it dies, then break the boat and take it back. If it
// doesn't get in, fight it behind the shield (aiming low: never at its eyes).
// An enderman drops a pearl half the time.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { countItem } from '../skills/inventory.js'
import { pickUpDrops } from '../skills/drops.js'
import { attack, equipWeapon, holdingShield, reachTo } from '../skills/combat.js'
import { isThreat, handle, release } from '../skills/mobs.js'
import { approach } from '../skills/collect.js'
import { spot, scoutFor } from './scout.js'
import { rememberPlace, recallPlace } from './travel.js'
import { sleep, waitFor } from '../util.js'
import { bestFood } from '../skills/eat.js'

const { goals } = pathfinderPkg
const TIME_LIMIT_MS = 20 * 60_000
const SEARCH = 48 // endermen this close
const MAX_CLIMB = 4 // ...and about level with us
const FOREST = ['warped_nylium', 'warped_wart_block', 'warped_stem']
const FOREST_SEARCH = 3000 // blocks of scouting
const FOREST_NEAR = 16 // in the forest: wait about here for endermen to turn up
const STARE_FROM = 5.5 // look it in the eyes from here (closer than 4, it teleports away)
const TOO_CLOSE_TO_STARE = 4.5
const BOAT_AHEAD = 2 // the boat goes this far from us, toward it
const STARE_MS = 4000
const TRAP_WAIT_MS = 8000 // for it to come and get in the boat
const BOATED_FIGHT_MS = 40_000
const SKIP_MS = 60_000 // one we couldn't get at: leave it this long
const STRAY_BOAT_RANGE = 32
const TRAPPED_REACH = 2 // an enderman in a boat can hit us about this far from it
// From an enderman in a boat, stand this far from the boat (along the
// furthest-apart axis): its reach from the boat is about 1.8 blocks, ours 3.
export const STANDOFF_MIN = 2.2
export const STANDOFF_MAX = 2.7
const REACH = 2.9 // our eyes to the nearest bit of it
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
  while (countItem(bot, 'ender_pearl') < target) {
    signal?.throwIfAborted()
    if (Date.now() > until) throw new Error(`I only got ${count - (target - countItem(bot, 'ender_pearl'))} of ${count} ender pearls in time`)
    // A boat we put down and didn't get back (a fight took us away): fetch it first.
    const stray = strayBoat(bot)
    if (stray && !bot.inventory.items().some(isBoatItem)) await takeBoatBack(bot, stray, { signal })
    if (bot.health < 12 && !bestFood(bot)) throw new Error("I'm out of food and hurt: I need to go home and eat")
    const enderman = pickEnderman(bot, (e) => (skip.get(e.id) ?? 0) > Date.now())
    if (!enderman) {
      await findEndermen(bot, { signal, log })
      continue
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

/** An enderman stuck in a boat, too far off to hit us: the pearl job deals with those. */
export function trappedOutOfReach (bot, entity) {
  return entity.name === 'enderman' && isBoat(entity.vehicle) && riding(entity) &&
    axisDistance(bot.entity.position, entity.vehicle.position) > TRAPPED_REACH
}

/**
 * The enderman to go for: one stuck in a boat first (a sure kill: maybe
 * ours, from before a fight took us away), else the nearest about level with us.
 */
export function pickEnderman (bot, skip = () => false) {
  const me = bot.entity.position
  const near = (e) => e.name === 'enderman' && e.isValid !== false && !skip(e) &&
    e.position.distanceTo(me) <= SEARCH && Math.abs(e.position.y - me.y) <= MAX_CLIMB
  return bot.nearestEntity((e) => near(e) && isBoat(e.vehicle) && riding(e)) ??
    bot.nearestEntity((e) => near(e) && !riding(e))
}

// None about: to a warped forest (scouting for one if none is in sight),
// and wait there for some to turn up.
async function findEndermen (bot, { signal, log }) {
  const forest = spot(bot, FOREST) ?? recallPlace(bot, 'warped forest')
  if (forest && spot(bot, FOREST)) rememberPlace(bot, 'warped forest', forest)
  if (forest && forest.distanceTo(bot.entity.position) > FOREST_NEAR) {
    log(`To the warped forest at ${forest}`)
    await approach(bot, forest, { signal, log, near: FOREST_NEAR / 2 }).catch((err) => { signal?.throwIfAborted(); log(`Couldn't get there: ${err.message}`) })
    return
  }
  if (forest) {
    await waitFor(bot, () => Boolean(pickEnderman(bot)), 10_000)
    return
  }
  if (bot.game.dimension !== 'the_nether') throw new Error('No endermen about: they come out at night here, or crowd the Nether\'s warped forests')
  const found = await scoutFor(bot, () => spot(bot, FOREST) ?? pickEnderman(bot)?.position ?? null, { signal, log, what: 'warped forest', maxDistance: FOREST_SEARCH })
  if (spot(bot, FOREST)) rememberPlace(bot, 'warped forest', found)
}

/** Kill one enderman: trapped in a boat if we have one, else behind the shield. Then pick up what it dropped. */
export async function hunt (bot, enderman, { signal, log = () => {} } = {}) {
  handle(bot, enderman) // the fight reflex would walk right into its reach
  let boat = null
  try {
    if (isBoat(enderman.vehicle) && riding(enderman)) {
      log('An enderman stuck in a boat: going for it')
      boat = enderman.vehicle
      await fightBoated(bot, enderman, boat, signal, log)
    } else if (bot.inventory.items().some(isBoatItem) && !isThreat(bot, enderman)) {
      boat = await boatTrap(bot, enderman, { signal, log })
    }
    if (enderman.isValid) {
      log('Fighting the enderman behind my shield')
      await attack(bot, enderman, { signal, provoke: true, giveUpAfterMs: 30_000 })
    }
  } finally {
    release(bot, enderman)
  }
  if (!enderman.isValid) await pickUpDrops(bot, enderman.position, { signal, radius: 6 })
  if (boat?.isValid) await takeBoatBack(bot, boat, { signal })
}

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
    }, TRAP_WAIT_MS)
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
    if (ground?.boundingBox === 'block' && open) return cell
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
  await bot.equip(bot.inventory.items().find(isBoatItem), 'hand')
  // (Boats are placed with a plain right click at the ground: the server
  // traces our line of sight to the spot. mineflayer's placeEntity doesn't
  // know 1.21's boat names, oak_boat and so on.)
  const spawned = new Promise((resolve) => {
    const near = (e) => isBoat(e) && e.position.distanceTo(cell.offset(0.5, 0, 0.5)) < 2.5
    const onSpawn = (e) => { if (near(e)) { clearTimeout(timer); bot.off('entitySpawn', onSpawn); resolve(e) } }
    const timer = setTimeout(() => { bot.off('entitySpawn', onSpawn); resolve(Object.values(bot.entities).find(near) ?? null) }, 3000)
    bot.on('entitySpawn', onSpawn)
  })
  await bot.lookAt(cell.offset(0.5, 0, 0.5), true)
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

// Hit it from just outside its reach until it's dead (or out of the boat).
async function fightBoated (bot, enderman, boat, signal, log = () => {}) {
  const shield = holdingShield(bot)
  let shieldUp = false
  const raise = (up) => {
    if (!shield || up === shieldUp) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  const started = Date.now()
  let lastSwing = 0
  let hits = 0
  let lastReport = started
  const health = () => enderman.metadata?.[bot.registry.entitiesByName.enderman.metadataKeys.indexOf('health')]
  const report = (move) => `${move}, ${axisDistance(bot.entity.position, boat.position).toFixed(2)} from the boat, reach ${reachTo(bot, seated(enderman, boat)).toFixed(2)}, ${hits} hits, its health ${health() ?? '?'}`
  try {
    while (enderman.isValid && boat.isValid !== false && enderman.vehicle === boat && Date.now() - started < BOATED_FIGHT_MS) {
      signal?.throwIfAborted()
      await bot.lookAt(boat.position.offset(0, enderman.height * LEGS, 0), true)
      const move = standoff(bot, enderman, boat)
      if (Date.now() - lastReport > 2000) { lastReport = Date.now(); log(`Boat fight: ${report(move)}`) }
      bot.setControlState('back', move === 'back' && safeStep(bot, -1))
      bot.setControlState('forward', move === 'in' && safeStep(bot, 1))
      if (move === 'hit' && Date.now() - lastSwing >= SWING_EVERY_MS) {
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
    const why = !enderman.isValid ? 'killed it' : boat.isValid === false ? 'the boat broke' : enderman.vehicle !== boat ? 'it got out' : 'out of time'
    log(`Boat fight over after ${((Date.now() - started) / 1000).toFixed(0)}s: ${why} (${hits} hits)`)
  }
}

// Solid ground (no lava, fire or a drop) a step ahead (1) or behind (-1) the way we face.
function safeStep (bot, direction) {
  const yaw = bot.entity.yaw
  const step = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw)).scaled(direction * 0.8)
  const cell = bot.entity.position.plus(step).floored()
  const bad = (b) => !b || /lava|fire|magma/.test(b.name)
  const ground = bot.blockAt(cell.offset(0, -1, 0))
  return ground?.boundingBox === 'block' && !bad(ground) && !bad(bot.blockAt(cell)) && bot.blockAt(cell)?.boundingBox === 'empty'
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
