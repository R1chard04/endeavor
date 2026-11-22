// Fighting: pick the best weapon, chase a mob and hit it until it dies.

import pathfinderPkg from 'mineflayer-pathfinder'
import { sleep } from '../util.js'
import { reachableInWater } from './swimming.js'

const { goals } = pathfinderPkg

// Best first. Axes hit hard but swing slowly; swords are the safer pick.
const WEAPONS = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'copper_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'copper_axe', 'stone_axe', 'golden_axe', 'wooden_axe'
]
export const REACH = 3 // blocks
const SWING_EVERY_MS = 650 // a sword's full-strength cooldown is 0.625s
const TICK_MS = 50
// A melee mob this close is about to hit: have the shield up. Further off,
// keep it down: walking with it up is as slow as sneaking, and they come to us.
const SHIELD_UP_WITHIN = REACH + 2
const NO_ROUTE_MS = 5000 // give up once the pathfinder has found no way to the mob for this long
// A creeper blows up 1.5 seconds after it starts hissing, and stops if you
// get more than 7 blocks away. The blast hurts up to about 6 blocks out.
export const CREEPER_DANGER = 7 // blocks
const SAFE_FROM_BLAST = 9 // blocks

// Hostile mobs worth fighting. Endermen and zombified piglins only attack if
// you provoke them, so the bot leaves them alone.
const NEUTRAL = new Set(['enderman', 'zombified_piglin', 'piglin', 'piglin_brute'])
const EXTRA_HOSTILE = new Set(['slime', 'magma_cube', 'phantom', 'shulker', 'ghast'])

// Mobs that shoot from range. They keep firing while you chase them.
export const ARCHERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager', 'piglin', 'witch', 'blaze'])

export function isHostile (entity) {
  if (!entity?.name || NEUTRAL.has(entity.name)) return false
  return entity.type === 'hostile' || EXTRA_HOSTILE.has(entity.name)
}

/** The closest hostile mob within `range` blocks, or null. `skip` leaves some out. */
export function nearestHostile (bot, range, skip = () => false) {
  return bot.nearestEntity((e) => isHostile(e) && e.position.distanceTo(bot.entity.position) <= range && !skip(e))
}

export async function equipWeapon (bot) {
  const items = bot.inventory.items()
  const best = WEAPONS.map((name) => items.find((i) => i.name === name)).find(Boolean)
  if (best && bot.heldItem?.name !== best.name) await bot.equip(best, 'hand')
}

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
  swingEveryMs = SWING_EVERY_MS,
  tickMs = TICK_MS
} = {}) {
  if (!reachableInWater(bot, entity)) return false
  await equipWeapon(bot)
  // "Can't get there" has to come from the pathfinder, not from how fast
  // we're closing in: a slow approach (shield raised, a skeleton backing off)
  // looks just like a dead end otherwise.
  let noRouteSince = null
  const onPath = ({ status }) => {
    if (status === 'noPath' || status === 'timeout') noRouteSince ??= Date.now()
    else noRouteSince = null
  }
  bot.on('path_update', onPath)
  bot.pathfinder.setGoal(new goals.GoalFollow(entity, 1.5), true) // keeps following as it moves
  // With a shield, keep it up facing the mob and lower it only to swing:
  // it stops arrows, blaze fireballs and melee hits from the front. Against
  // archers, walk in behind it too.
  const useShield = holdingShield(bot)
  const archer = ARCHERS.has(entity.name)
  const tick = Math.min(tickMs, swingEveryMs)
  let lastSwing = 0
  let shieldUp = false
  const raise = (up) => {
    if (up === shieldUp) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  const started = Date.now()
  try {
    while (entity.isValid && Date.now() - started < giveUpAfterMs) {
      signal?.throwIfAborted()
      const distance = bot.entity.position.distanceTo(entity.position)
      const aim = entity.position.offset(0, entity.height * 0.7, 0)
      if (distance <= REACH && Date.now() - lastSwing >= swingEveryMs) {
        raise(false) // can't swing with the shield up
        await bot.lookAt(aim, true)
        bot.attack(entity)
        lastSwing = Date.now()
      } else if (distance <= REACH) {
        // Waiting for the sword to recharge: block, facing it.
        if (useShield) {
          await bot.lookAt(aim, true)
          raise(true)
        }
      } else {
        if (useShield) raise(archer || distance <= SHIELD_UP_WITHIN)
        // Give up if it dived out of reach, or the pathfinder keeps finding no way to it.
        if (!reachableInWater(bot, entity)) break
        if (noRouteSince !== null && Date.now() - noRouteSince > noRouteMs) break
      }
      await sleep(tick, signal)
    }
  } finally {
    raise(false)
    bot.removeListener('path_update', onPath)
    bot.pathfinder.setGoal(null)
  }
  return !entity.isValid
}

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
 * Hold up a shield toward a hissing creeper until it has blown up (a shield
 * facing the blast stops all of it) or calmed down.
 */
export async function shieldFrom (bot, creeper, { signal, maxMs = 4000 } = {}) {
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
  await bot.lookAt(creeper.position.offset(0, creeper.height / 2, 0), true)
  bot.activateItem(true) // off hand
  try {
    const until = Date.now() + maxMs
    while (creeper.isValid && isHissing(bot, creeper) && Date.now() < until) {
      await bot.lookAt(creeper.position.offset(0, creeper.height / 2, 0), true)
      await sleep(50, signal)
    }
    if (!creeper.isValid) await sleep(300, signal) // the blast lands a moment after the creeper disappears
  } finally {
    bot.deactivateItem()
  }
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
