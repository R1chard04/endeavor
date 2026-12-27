// Fighting: pick the best weapon, chase a mob and hit it until it dies.

import pathfinderPkg from 'mineflayer-pathfinder'
import { watch } from './gaze.js' // (looking past the one we fight, we'd anger the endermen behind it)
import { Vec3 } from 'vec3'
import { sleep, at, whereTo } from '../util.js'
import { reachableInWater } from './swimming.js'
import { hideFrom } from './hide.js'
import { canTakeCover } from './blocks.js'
import { dropsNear } from './drops.js'
import { spawnerHere } from '../movement.js'
import { WEAPONS, equipWeapon, swingWait } from './weapons.js'
import { alwaysHostile, isThreat, isNeutral, isDying, isGone, worthChasing, bystandersNear, blazeCharging, gotWhatWeWanted, leaveAlone, LET_BE } from './mobs.js'
import { nearDrop, firmGround } from './footing.js'

export { equipWeapon } from './weapons.js'

const { goals } = pathfinderPkg

export const REACH = 3 // blocks
const SWING_EVERY_MS = 650 // a sword's full-strength cooldown is 0.625s
const TICK_MS = 50
// A melee mob this close is about to hit: have the shield up. Further off,
// keep it down: walking with it up is as slow as sneaking, and they come to us.
const SHIELD_UP_WITHIN = REACH + 2
const MELEE_REACH = 2.9 // our eyes to the nearest bit of it (the server allows 3)
const OVERHEAD = 1.5 // blocks up: one in reach but this high (a spider on a wall) is hit from where we are, not climbed up to
const TOO_HIGH_MS = 6000 // up out of our reach this long: leave it (spiders sit up there)
const NO_ROUTE_MS = 5000 // give up once the pathfinder has found no way to the mob for this long
// A creeper blows up 1.5 seconds after it starts hissing, and stops if you
// get more than 7 blocks away. The blast hurts up to about 6 blocks out.
export const CREEPER_DANGER = 7 // blocks
const SAFE_FROM_BLAST = 9 // blocks

// A sword sweeps from about 0.85 of a full recharge. Swing well before that
// (it does a bit less damage)...
const NO_SWEEP = 0.65
const MAY_SWEEP = 0.8 // ...and not any more from here on
// Fliers (blazes) hover and shoot: fought their own way (fightFliers).
export const FLIERS = new Set(['blaze'])
// Fight every flier this close: blazes shoot from up to 48 blocks, and
// ones that see us hang back where they are (16 left some shooting at us
// from 20 blocks while the bot thought the fight was over).
export const FLIER_RANGE = 32
// ...until none has been about for this long. (Not longer: the job picks up
// the drops. It used to stand there for 3 seconds after every last kill.)
const QUIET_MS = 300
const DRAW_WITHIN = 5 // blocks: have the weapon back in hand by the time a mob is this close
const EYE_HEIGHT = 1.62
const FLIER_REACH = 2.9 // eyes to the nearest bit of it (a player's reach is 3)
export const FLIER_HEIGHT = 3 // feet above ours: higher than this we can't reach one, even right under it
// Then the reflexes take over (take cover, heal). Several blazes hurt fast,
// walling in takes a couple of seconds with the shield down, and a fire
// keeps burning for several seconds after: at 10, and at 12, it died in its
// box more than once.
export const HOLD_UNTIL_HEALTH = 14
export const HOLD_UNTIL_HEALTH_BURNING = 16
// With too few blocks to wall ourselves in, fight on for longer: backing off
// from a blaze right beside us, it only got shot in the back.
export const HOLD_WITHOUT_COVER = 9
const STALEMATE_MS = 8000
// Nothing we can get at (over a drop, too high up) for this long: hide from
// them instead of standing there behind the shield...
const STANDOFF_MS = 2000
// At a spawner: more of them come right to us, so stay by it. (With the near
// ones dead it set off after one 18 blocks away and 8 down, away from the
// spawner and the rods it had just won, and got shot at from all sides.)
const LEASH = 8 // blocks: one further from the spawner than this can come to us...
const LEASH_LEVEL = 12 // ...or than this, if it's about level with it and easy to get to
const LEVEL = 3
const RIGHT_BY_US = 5 // ...unless it's this close to us
const LEAVE_BE_MS = 5000
const STRAYED = 5 // blocks from the spawner: back to it
const OUT_OF_RANGE = 8 // that much past the spawner's range (16), we're not at it any more
// What they drop we pick up at once, in the middle of the fight: by a
// spawner there's always another one, and the rods lay there till they were gone.
const LOOT = ['blaze_rod']
const LOOT_WITHIN = 12
const LOOT_MS = 3000 // to get to one, plus...
const LOOT_MS_PER_BLOCK = 700
const FACE_SHOOTER_WITHIN = 14 // blocks
const LAND_MS = 1000 // a jump takes about half a second
const LET_GO_MS = 500 // a magma cube that's hopped out of reach: walk on
const HOLD_GROUND_MS = 8000 // by a drop, wait this long for a mob to come to us
const MAX_HIDES = 2 // ...and after this many times, leave them be
const TRY_AGAIN_MS = 6000 // it moves about: look for a way to one again after this
const CHARGE_MS = 3000 // a blaze glows this long before it fires...
const FACE_SHOOTER_AFTER_MS = 2000 // ...so turn the shield to it after this
const FIREBALL_WATCH = 10 // blocks: turn to face a fireball coming at us from this close
const FIREBALL_LANDING = 4 // ...or, while pressing on, this close
const NOTE_EVERY_MS = 1000
const DEFEND_MAX_MS = 2500 // facing shots this long without a break...
const PRESS_MS = 1500 // ...then press on for this long

// Mobs that shoot from range. They keep firing while you chase them.
export const ARCHERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager', 'piglin', 'witch', 'blaze'])

/** Hostile by nature. (Whether a mob is after us right now: isThreat in mobs.js.) */
export function isHostile (entity) {
  return alwaysHostile(entity)
}

/**
 * The closest mob within `range` blocks that's a threat to us and worth
 * fighting, or null. `skip` leaves some out. Neutral mobs only once they've
 * turned on us; ghasts never (we can't get at them).
 */
export function nearestHostile (bot, range, skip = () => false) {
  return bot.nearestEntity((e) => isThreat(bot, e) && worthChasing(e) &&
    e.position.distanceTo(bot.entity.position) <= range && !skip(e))
}

// Digging or building its way to a mob, the pathfinder takes a pickaxe or a
// block in hand, and leaves it there. (Leave it to it until it's done.)
const handsBusy = (bot) => Boolean(bot.pathfinder.isMining?.() || bot.pathfinder.isBuilding?.())

/**
 * Chase an entity and hit it until it's gone (dead or despawned).
 * Returns true if it went away, false if we gave up: it's deep under water,
 * or there's no way to get to it (across a ravine, up a cliff...).
 * The timing options exist so the tests can run fast.
 */
export async function attack (bot, entity, {
  signal,
  giveUpAfterMs = 30_000,
  noRouteMs = NO_ROUTE_MS,
  tooHighMs = TOO_HIGH_MS,
  swingEveryMs = SWING_EVERY_MS,
  tickMs = TICK_MS,
  log = () => {},
  provoke = false // for going after a neutral mob on purpose (endermen, for pearls)
} = {}) {
  if (!reachableInWater(bot, entity)) return false
  // Never start a fight with a mob that leaves us alone, unless asked to.
  if (isNeutral(entity) && !isThreat(bot, entity) && !provoke) return false
  let lastSwing = 0
  // Whatever we got there with is still in our hand: have the weapon out
  // before every swing. (It fought blazes with its pickaxe, and with
  // cobblestone.) A weapon only just in hand has to charge up first.
  const draw = async () => { if (await equipWeapon(bot)) lastSwing = Date.now() }
  await draw()
  if (FLIERS.has(entity.name)) return fightFliers(bot, entity, { signal, giveUpAfterMs: Math.max(giveUpAfterMs, 60_000), swingEveryMs, tickMs, lastSwing, log })
  // "Can't get there" has to come from the pathfinder, not from how fast
  // we're closing in: a slow approach (shield raised, a skeleton backing off)
  // looks just like a dead end otherwise.
  let tooHighSince = null
  let closest = Infinity
  let noRouteSince = null
  const onPath = ({ status }) => {
    if (status === 'partial') return // still working it out
    if (status === 'noPath' || status === 'timeout') noRouteSince ??= Date.now()
    else noRouteSince = null
  }
  bot.on('path_update', onPath)
  // Never after these: hit it for as long as it's in reach, and that's it.
  const letBe = LET_BE.has(entity.name)
  let gotAwaySince = null
  // By a deep drop or lava, let the mob come to us, on firm ground: on the way
  // to it, one hit could knock us in. (Archers and creepers won't come and be
  // hit; endermen have their own way of being fought.)
  const comesToUs = !letBe && !provoke && !ARCHERS.has(entity.name) && entity.name !== 'creeper' && entity.name !== 'enderman'
  let holdingSince = null
  let firm = null
  const byDrop = () => comesToUs && (nearDrop(bot, bot.entity.position) || nearDrop(bot, entity.position))
  const holdGround = () => {
    holdingSince ??= Date.now()
    firm ??= nearDrop(bot, bot.entity.position) ? firmGround(bot, 1)[0] ?? false : false
    if (chasing !== 'hold') bot.pathfinder.setGoal(firm ? new goals.GoalBlock(firm.x, firm.y, firm.z) : null)
    chasing = 'hold'
  }
  bot.pathfinder.setGoal(letBe || byDrop() ? null : new goals.GoalFollow(entity, 1.5), true) // keeps following as it moves
  // With a shield, keep it up facing the mob and lower it only to swing:
  // it stops arrows, blaze fireballs and melee hits from the front. Against
  // archers, walk in behind it too.
  const archer = ARCHERS.has(entity.name)
  const tick = Math.min(tickMs, swingEveryMs)
  let shieldUp = false
  let chasing = !letBe && !byDrop()
  const chase = (on) => {
    if (on === chasing) return
    chasing = on
    bot.pathfinder.setGoal(on ? new goals.GoalFollow(entity, 1.5) : null, on)
  }
  const raise = (up) => {
    if (up === shieldUp) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  const started = Date.now()
  try {
    while (!isGone(bot, entity) && Date.now() - started < giveUpAfterMs) {
      signal?.throwIfAborted()
      const distance = bot.entity.position.distanceTo(entity.position)
      // (Not feet to feet: with a spider on the wall 3 blocks up, right over
      // it and well in reach, it jumped about under it and never swung.)
      const reach = reachTo(bot, entity)
      // Building itself up to one, the top of every jump brings it in reach for
      // a moment: it stopped building to hit it, fell back down, and started
      // over, for ever. Up on the block first.
      const standing = bot.entity.onGround !== false || bot.entity.isInWater
      const inReach = reach <= MELEE_REACH && (standing || !handsBusy(bot))
      const up = entity.position.y - bot.entity.position.y
      if (inReach || up <= MELEE_REACH || (standing && reach < closest - 0.5)) { // (on our way up to it is fine)
        tooHighSince = null
        closest = reach
      } else {
        tooHighSince ??= Date.now()
      }
      const aim = entity.position.offset(0, entity.height * aimAt(entity), 0)
      // With a mob we mustn't hit right by it, swing a little short of full
      // strength: a full-strength sword hit sweeps onto it too.
      const gently = bystandersNear(bot, entity).length > 0
      const fullStrength = swingWait(bot, swingEveryMs)
      const wait = gently ? fullStrength * NO_SWEEP : fullStrength
      const useShield = holdingShield(bot) // (it may break, or a spare take its place)
      // In reach, stop digging or building to get closer: the weapon comes out.
      if (letBe) {
        if (inReach) gotAwaySince = null
        else if (Date.now() - (gotAwaySince ??= Date.now()) > LET_GO_MS) break
      } else if (!inReach && byDrop()) {
        if (Date.now() - (holdingSince ?? Date.now()) > HOLD_GROUND_MS) break // it isn't coming: let it be
        holdGround()
      } else if (!inReach) chase(true)
      else if (handsBusy(bot) || up > OVERHEAD) chase(false)
      if (distance <= DRAW_WITHIN && !handsBusy(bot)) await draw()
      if (inReach && Date.now() - lastSwing >= wait) {
        raise(false) // can't swing with the shield up
        await watch(bot, aim)
        // Fully charged already (the first swing always is)? Swing at the air: that starts it over.
        if (gently && Date.now() - lastSwing >= fullStrength * MAY_SWEEP) bot.swingArm('right')
        else bot.attack(entity)
        lastSwing = Date.now()
      } else if (inReach) {
        // Waiting for the sword to recharge: block, facing it.
        if (useShield) {
          await watch(bot, aim)
          raise(true)
        }
      } else {
        if (useShield) raise(archer || distance <= SHIELD_UP_WITHIN)
        // Give up if it dived out of reach, or the pathfinder keeps finding no way to it.
        if (!reachableInWater(bot, entity)) break
        if (noRouteSince !== null && Date.now() - noRouteSince > noRouteMs) break
        if (tooHighSince !== null && Date.now() - tooHighSince > tooHighMs) break
      }
      await sleep(tick, signal)
    }
  } finally {
    raise(false)
    bot.removeListener('path_update', onPath)
    bot.pathfinder.setGoal(null)
  }
  return isGone(bot, entity)
}

// How far up a mob to aim. Not an enderman's eyes: meeting them up close makes it teleport away.
const aimAt = (entity) => (entity.name === 'enderman' ? 0.4 : 0.7)

/** Run directly away from a mob for a few seconds, or until `far` says we're far enough. */
export async function runFrom (bot, entity, { signal, seconds = 4, far = () => false } = {}) {
  bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(entity, 16)), true)
  try {
    const until = Date.now() + seconds * 1000
    while (Date.now() < until && !far()) await sleep(100, signal)
  } finally {
    bot.pathfinder.setGoal(null)
  }
}

export function holdingShield (bot) {
  return bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]?.name === 'shield'
}

/** Is this a creeper about to blow up: hissing, or lit with flint and steel? */
export function isHissing (bot, entity) {
  if (entity?.name !== 'creeper' || !entity.metadata) return false
  const keys = bot.registry.entitiesByName.creeper?.metadataKeys ?? []
  return entity.metadata[keys.indexOf('swell_dir')] === 1 || entity.metadata[keys.indexOf('is_ignited')] === true
}

/** The nearest creeper within `range` blocks that's about to blow up, or null. */
export function hissingCreeper (bot, range = CREEPER_DANGER) {
  return bot.nearestEntity((e) => isHissing(bot, e) && e.position.distanceTo(bot.entity.position) <= range)
}

/**
 * Hold up a shield toward a mob until the danger's over: a hissing creeper
 * until it has blown up (a shield facing the blast stops all of it) or
 * calmed down, a ghast while it fires.
 * @param opts.keepUp - while this is true (default: the creeper is hissing)
 */
export async function shieldFrom (bot, mob, { signal, maxMs = 4000, keepUp = () => isHissing(bot, mob) } = {}) {
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  await bot.lookAt(mob.position.offset(0, mob.height / 2, 0), true)
  bot.activateItem(true) // off hand
  try {
    const until = Date.now() + maxMs
    while (mob.isValid && keepUp() && Date.now() < until) {
      await bot.lookAt(mob.position.offset(0, mob.height / 2, 0), true)
      await sleep(50, signal)
    }
    if (!mob.isValid) await sleep(300, signal) // a creeper's blast lands a moment after it disappears
  } finally {
    bot.deactivateItem()
  }
}

/** Hit a ghast's fireball as it comes at us: it flies back the way it came. */
export async function deflect (bot, fireball) {
  bot.deactivateItem() // can't swing with the shield up
  await bot.lookAt(fireball.position, true)
  bot.attack(fireball)
}

/**
 * Get away from a hissing creeper, far enough that its fuse stops and the
 * blast can't reach. If it's in reach and we hold a weapon, hit it first,
 * like a player would: the knockback buys time, and a few rounds of this
 * kill it. (A creeper starts hissing just as we get close enough to swing,
 * so without the hit we'd only ever back off from it.)
 */
export async function escapeCreeper (bot, creeper, { signal } = {}) {
  if (WEAPONS.includes(bot.heldItem?.name) && creeper.position.distanceTo(bot.entity.position) <= REACH) {
    await bot.lookAt(creeper.position.offset(0, creeper.height * 0.7, 0), true)
    bot.attack(creeper)
  }
  const far = () => !creeper.isValid || creeper.position.distanceTo(bot.entity.position) > SAFE_FROM_BLAST
  await runFrom(bot, creeper, { signal, seconds: 4, far })
}

/**
 * Fight fliers (blazes) behind the shield. A blaze that can see us hangs
 * back 6-8 blocks and keeps shooting (it only comes in when it can't), so
 * standing still they just pile up: go to the nearest one we can get under,
 * shield up all the way (it blocks the fireballs from in front), and lower it
 * only to swing once it's in reach. One that's out of reach (too high, no
 * way there), face it behind the shield until it comes down or another is
 * closer. Whatever we're doing, a fireball coming at us or another blaze
 * about to fire comes first: stop and face it, shield up. Ends when none has been about for a few seconds, or health gets
 * low (the reflexes then take cover and heal). Resolves to true if `first` is dead.
 */
export async function fightFliers (bot, first, {
  signal, giveUpAfterMs = 60_000, swingEveryMs = SWING_EVERY_MS, tickMs = TICK_MS, noRouteMs = NO_ROUTE_MS,
  lastSwing = 0, // (or when the weapon came to hand)
  log = () => {}
} = {}) {
  bot.pathfinder.setGoal(null)
  let shieldUp = false
  const raise = (up) => {
    if (up === shieldUp || (up && !holdingShield(bot))) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  // Which mob the pathfinder is taking us to, and since when it's found no way there.
  let following = null
  const noRoute = new Map()
  const onPath = ({ status }) => {
    if (!following || status === 'partial') return
    if (status === 'noPath' || status === 'timeout') { if (!noRoute.has(following.id)) noRoute.set(following.id, Date.now()) } else noRoute.delete(following.id)
  }
  const head = (to, goal) => {
    if (to === following) return
    following = to
    bot.pathfinder.setGoal(to ? goal() : null, Boolean(to))
  }
  const follow = (mob) => head(mob, () => new GoalBelow(mob, 1))
  const triedLoot = new Map() // rod id -> until when to try for it
  const lootNear = () => dropsNear(bot, bot.entity.position, LOOT_WITHIN, LOOT)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
    .find((rod) => {
      if (!triedLoot.has(rod.id)) triedLoot.set(rod.id, Date.now() + LOOT_MS + LOOT_MS_PER_BLOCK * rod.position.distanceTo(bot.entity.position))
      return triedLoot.get(rod.id) > Date.now()
    })
  let spawner = null // the one we're at
  const home = { id: 'spawner' } // (to head for)
  const leash = (mob) => (Math.abs(mob.position.y - spawner.y) <= LEVEL ? LEASH_LEVEL : LEASH)
  const tooFar = (mob) => spawner && mob.position.distanceTo(spawner) > leash(mob) && mob.position.distanceTo(bot.entity.position) > RIGHT_BY_US
  const gettable = (mob) => {
    if (Date.now() - noRoute.get(mob.id) > noRouteMs + TRY_AGAIN_MS) noRoute.delete(mob.id)
    if (tooFar(mob)) return false
    return mob.position.y - bot.entity.position.y <= FLIER_HEIGHT &&
      !(noRoute.has(mob.id) && Date.now() - noRoute.get(mob.id) > noRouteMs)
  }
  let standoffSince = null
  let hides = 0
  let landingSince = Date.now() // when we were last on the ground
  bot.on('path_update', onPath)
  const started = Date.now()
  const draw = async () => { if (await equipWeapon(bot)) lastSwing = Date.now() } // (as in attack)
  let quietSince = null
  let target = null
  // Progress: a swing, a shot blocked, or getting closer. Without any for a
  // while it's a standoff (one hanging above a fortress floor we're under,
  // say, that can't see us either): leave it to the reflexes to let it be.
  let progressAt = Date.now()
  let closest = Infinity
  const chargedSince = new Map() // blaze id -> when we saw it start glowing
  let defendingSince = null // facing shots, without a break, since then
  let pressUntil = 0 // ...and so pressing on, regardless, until then
  const seen = new Map() // fireball id -> where it was last tick
  // Say what we're up to when that changes (from outside it can look like it's just standing there).
  let doing = null
  let saidAt = 0
  const note = (what, mob, why = '') => {
    if (doing === `${what} ${mob.id}` || Date.now() - saidAt < NOTE_EVERY_MS) return
    doing = `${what} ${mob.id}`
    saidAt = Date.now()
    log(`${what} at ${at(mob.position)}, ${whereTo(bot.entity.position, mob.position)}${why} (I'm at ${at(bot.entity.position)}, health ${Math.round(bot.health)})`)
  }
  try {
    while (Date.now() - started < giveUpAfterMs && bot.health > coverAt(bot) && Date.now() - progressAt < STALEMATE_MS) {
      signal?.throwIfAborted()
      // Halfway through a jump on the way to one: land first.
      if (following && bot.entity.onGround === false && !bot.entity.isInWater && Date.now() - landingSince < LAND_MS) {
        await sleep(tickMs, signal)
        continue
      }
      landingSince = bot.entity.onGround === false ? landingSince : Date.now()
      // Stick with the one we're after while we can get at it; else the nearest we can; else the nearest.
      const fliers = fliersNear(bot)
      for (const f of fliers) {
        // (One already glowing when we first see it may be about to fire: assume so.)
        if (!blazeCharging(bot, f)) chargedSince.delete(f.id)
        else if (!chargedSince.has(f.id)) chargedSince.set(f.id, Date.now() - (Date.now() - started < tickMs * 2 ? CHARGE_MS : 0))
      }
      if (gotWhatWeWanted(bot)) {
        log('Got all I came for: leaving the blazes be')
        leaveAlone(bot, first.name, LEAVE_BE_MS) // (until the job is on its way out)
        break
      }
      spawner = spawnerHere(bot, OUT_OF_RANGE)
      const rod = lootNear()
      if (rod) {
        quietSince = standoffSince = null
        progressAt = Date.now()
        // (Only stopping for a fireball that's about to land; one in reach on the way gets a swing.)
        const shot = incoming(bot, seen, FIREBALL_LANDING)
        const close = fliers.find((f) => reachTo(bot, f) <= FLIER_REACH)
        if (shot) {
          note('Shield up: a fireball', shot)
          follow(null)
          raise(true)
          await bot.lookAt(shot.position, true)
        } else {
          note('Getting the blaze rod', rod)
          head(rod, () => new goals.GoalFollow(rod, 0))
          if (close && Date.now() - lastSwing >= swingWait(bot, swingEveryMs)) {
            await bot.lookAt(close.position.offset(0, close.height * 0.5, 0), true)
            await draw()
            if (Date.now() - lastSwing >= swingWait(bot, swingEveryMs)) {
              raise(false)
              bot.attack(close)
              lastSwing = Date.now()
            }
          } else raise(true)
        }
        await sleep(tickMs, signal)
        continue
      }
      if (!(target?.isValid && fliers.includes(target) && gettable(target))) {
        const next = fliers.find(gettable) ?? fliers[0] ?? null
        if (next !== target) closest = Infinity
        target = next
      }
      if (!target) {
        follow(null)
        raise(false)
        quietSince ??= Date.now()
        if (Date.now() - quietSince > QUIET_MS) break
        await sleep(tickMs, signal)
        continue
      }
      quietSince = null
      // None we can get at? Out of their sight they come closer, or lose interest.
      const strayed = spawner && bot.entity.position.distanceTo(spawner) > STRAYED && !noRoute.has(home.id)
      if (gettable(target) || reachTo(bot, target) <= FLIER_REACH || strayed) standoffSince = null
      else standoffSince ??= Date.now()
      if (standoffSince && Date.now() - standoffSince > STANDOFF_MS) {
        if (hides++ >= MAX_HIDES) break
        note("Can't get to the blaze: getting out of its sight", target, tooFar(target) ? ', too far from the spawner' : target.position.y - bot.entity.position.y > FLIER_HEIGHT ? ', too high up' : ', no way there')
        follow(null)
        raise(false)
        await hideFrom(bot, fliers, { signal, near: spawner && { spot: spawner, radius: LEASH } })
        standoffSince = progressAt = Date.now()
        closest = Infinity
        continue
      }
      const aim = target.position.offset(0, target.height * 0.5, 0)
      const reach = reachTo(bot, target)
      // Something about to hit us comes next: a fireball on its way, or
      // another blaze about to fire (it glows for 3 seconds first): stop and
      // turn the shield to it (it covers the side we face). But a swing at
      // the one in reach comes first (the shield's only down for a moment),
      // and defending can't go on for ever: with blazes all round one is
      // always about to fire, and the bot stood behind its shield and never
      // hit back. After a while of it, press on regardless, turning only for
      // a fireball that's about to land.
      const canSwing = reach <= FLIER_REACH && Date.now() - lastSwing >= swingWait(bot, swingEveryMs)
      const pressing = Date.now() < pressUntil
      const fireball = incoming(bot, seen, pressing ? FIREBALL_LANDING : FIREBALL_WATCH)
      const danger = canSwing ? null : fireball ?? (pressing ? null : aboutToFire(bot, fliers, target, chargedSince))
      if (danger) {
        // (Only blocking shots from ones we can't get to, we're getting nowhere.)
        if (!standoffSince) progressAt = Date.now()
        defendingSince ??= Date.now()
        if (Date.now() - defendingSince > DEFEND_MAX_MS) {
          pressUntil = Date.now() + PRESS_MS
          defendingSince = null
        }
        note(danger === fireball ? 'Shield up: a fireball' : 'Shield up: a blaze about to fire', danger)
        follow(null)
        raise(true)
        await bot.lookAt(danger.position, true)
        await draw()
        await sleep(tickMs, signal)
        continue
      }
      defendingSince = null
      if (reach < closest - 0.5) {
        closest = reach
        progressAt = Date.now()
      }
      if (reach <= FLIER_REACH) {
        note('Hitting the blaze', target)
        follow(null)
        await bot.lookAt(aim, true)
        await draw()
        if (Date.now() - lastSwing >= swingWait(bot, swingEveryMs)) {
          raise(false) // can't swing with the shield up
          bot.attack(target)
          lastSwing = progressAt = Date.now()
        } else {
          raise(true)
        }
      } else {
        raise(true)
        if (reach <= DRAW_WITHIN && !handsBusy(bot)) await draw()
        if (gettable(target)) {
          note('Going for the blaze', target)
          follow(target) // the pathfinder turns us toward it as we go, so the shield faces it
        } else if (strayed) {
          note('Back to the spawner, not after the blaze', target)
          head(home, () => new goals.GoalNear(spawner.x, spawner.y, spawner.z, 2))
        } else {
          follow(null)
          await bot.lookAt(aim, true)
        }
      }
      await sleep(tickMs, signal)
    }
    const stuck = hides > MAX_HIDES || Date.now() - progressAt >= STALEMATE_MS
    const over = bot.health <= coverAt(bot) ? `health ${Math.round(bot.health)}: time to heal` : stuck && "getting nowhere: can't get to any of them"
    if (over) log(`Broke off the blaze fight at ${at(bot.entity.position)}, ${over}`)
  } finally {
    bot.removeListener('path_update', onPath)
    if (following) bot.pathfinder.setGoal(null)
    raise(false)
  }
  return isGone(bot, first)
}

// A blaze that isn't the one we're after and is about to fire: the one closest
// to it. (Not one far off: they aim badly from there, and it stopped and put
// its shield up for each of them, 25 blocks away. A shot that does come at us
// it still turns to.)
function aboutToFire (bot, fliers, target, chargedSince) {
  const soonest = fliers.filter((f) => f !== target && chargedSince.has(f.id) && Date.now() - chargedSince.get(f.id) >= FACE_SHOOTER_AFTER_MS &&
    f.position.distanceTo(bot.entity.position) <= FACE_SHOOTER_WITHIN)
    .sort((a, b) => chargedSince.get(a.id) - chargedSince.get(b.id))
  return soonest[0] ?? null
}

// A blaze's fireball coming our way: it moved toward us since the last tick
// (`seen` keeps where each was). One we've only just seen counts if it's close.
function incoming (bot, seen, range = FIREBALL_WATCH) {
  const me = bot.entity.position.offset(0, 1, 0)
  let found = null
  for (const e of Object.values(bot.entities ?? {})) {
    if (e.name !== 'small_fireball') continue
    const toMe = me.minus(e.position)
    const distance = toMe.norm()
    const before = seen.get(e.id)
    seen.set(e.id, e.position.clone())
    if (distance > range) continue
    const coming = before ? before.distanceTo(me) > distance + 0.05 : distance < range / 2
    if (coming && (!found || distance < found.distance)) found = { position: e.position, distance }
  }
  for (const id of seen.keys()) if (!bot.entities?.[id]) seen.delete(id)
  return found
}

/** The health to stop fighting fliers at and wall ourselves in: higher while on fire (it keeps burning), lower if we can't. */
export function coverAt (bot) {
  if (!canTakeCover(bot)) return HOLD_WITHOUT_COVER
  const flags = bot.entity?.metadata?.[0]
  const burning = typeof flags === 'number' && (flags & 0x01) !== 0
  return burning ? HOLD_UNTIL_HEALTH_BURNING : HOLD_UNTIL_HEALTH
}

// Fliers within range, nearest first.
function fliersNear (bot) {
  const here = bot.entity.position
  return Object.values(bot.entities ?? {})
    .filter((e) => FLIERS.has(e.name) && e.isValid !== false && !isDying(bot, e) && e.position.distanceTo(here) <= FLIER_RANGE)
    .sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))
}

/** How far a mob is from our eyes to the nearest point of it: what a player's reach is measured by. */
export function reachTo (bot, entity) {
  const eye = bot.entity.position.offset(0, EYE_HEIGHT, 0)
  const p = entity.position
  const half = (entity.width ?? 0.6) / 2
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  const nearest = new Vec3(clamp(eye.x, p.x - half, p.x + half), clamp(eye.y, p.y, p.y + (entity.height ?? 1.8)), clamp(eye.z, p.z - half, p.z + half))
  return eye.distanceTo(nearest)
}

// To the ground under (or right by) a mob that hovers: within `range` across, any height up to FLIER_HEIGHT.
class GoalBelow extends goals.GoalFollow {
  heuristic (node) {
    return Math.hypot(this.x - node.x, this.z - node.z) + Math.max(0, Math.abs(this.y - node.y) - FLIER_HEIGHT)
  }

  isEnd (node) {
    const dx = this.x - node.x
    const dz = this.z - node.z
    const dy = this.y - node.y
    return dx * dx + dz * dz <= this.rangeSq && dy >= -1 && dy <= FLIER_HEIGHT
  }
}
