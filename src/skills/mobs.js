// Who's a threat right now. Most hostile mobs always are; some mobs only
// attack when provoked, and then a whole group may turn on us. Getting this
// wrong in the Nether is deadly: hit one zombified piglin (even by a sword's
// sweep landing on it) and every one around comes for us.
//
//   always hostile   zombies, skeletons, blazes, ghasts, wither skeletons, magma cubes,
//                    hoglins and zoglins, piglin brutes...
//   neutral          endermen: until angry (they scream: the "creepy" flag) or they hit us
//                    zombified piglins: until one is hit, or one hits us (then the group)
//                    piglins: while we wear a piece of gold armor; hostile otherwise
//                    (and baby piglins never attack; baby zombified ones do)

const NEUTRAL = new Set(['enderman', 'zombified_piglin', 'piglin'])
// Typed "animal" or "mob" in the game's data, but they attack on sight.
const ALSO_HOSTILE = new Set(['slime', 'magma_cube', 'phantom', 'shulker', 'ghast', 'hoglin', 'zoglin', 'piglin_brute'])
// Hostile, but up in the air far off: there's no catching them. Dealt with by the ghast reflex.
const NOT_WORTH_CHASING = new Set(['ghast'])
// Slow, and nothing we want: walk on, and only hit back at one that's on top of
// us. (On its way to the warped forest it turned off to fight a magma cube 8
// blocks to the side, and was knocked off into the lava sea.)
export const LET_BE = new Set(['magma_cube', 'slime'])
const ANGRY_FOR_MS = 30_000 // a provoked neutral mob stays angry about this long
const GROUP_RANGE = 16 // zombified piglins this close to one we angered join in

const angry = new WeakMap() // bot -> Map(entity id -> angry until)

/** Hostile by nature (whatever we do). */
export function alwaysHostile (entity) {
  if (!entity?.name || NEUTRAL.has(entity.name)) return false
  return entity.type === 'hostile' || ALSO_HOSTILE.has(entity.name)
}

/** One of the mobs that only attacks when provoked. */
export function isNeutral (entity) {
  return NEUTRAL.has(entity?.name)
}

/**
 * Killed already, but still falling over: it stays in the world for another
 * second. (Its drops are there at once, and hitting it does nothing.)
 */
export function isDying (bot, entity) {
  const health = flag(bot, entity, 'health')
  return typeof health === 'number' && health <= 0
}

/** Dead or gone from the world. */
export function isGone (bot, entity) {
  return !entity.isValid || isDying(bot, entity)
}

/** A threat to us right now: hostile, or a neutral mob that has turned on us. */
export function isThreat (bot, entity) {
  if (isDying(bot, entity)) return false
  if (alwaysHostile(entity)) return true
  if (!isNeutral(entity)) return false
  if (entity.name === 'piglin' && isBaby(bot, entity)) return false // (baby zombified piglins do attack)
  if (isAngry(bot, entity)) return true
  if (entity.name === 'enderman') return flag(bot, entity, 'creepy') === true
  if (entity.name === 'piglin') return !wearingGold(bot)
  return false // zombified piglin, not provoked
}

/** Worth going after to fight (ghasts aren't: they hang far up in the air). */
export function worthChasing (entity) {
  return !NOT_WORTH_CHASING.has(entity?.name)
}

/** Something hurt us: if it's a neutral mob, it (and for zombified piglins, its group) is angry now. */
export function hurtBy (bot, source) {
  if (!isNeutral(source)) return
  const until = Date.now() + ANGRY_FOR_MS
  const map = angry.get(bot) ?? new Map()
  angry.set(bot, map)
  map.set(source.id, until)
  if (source.name === 'zombified_piglin') {
    for (const e of Object.values(bot.entities ?? {})) {
      if (e.name === 'zombified_piglin' && e.position.distanceTo(source.position) <= GROUP_RANGE) map.set(e.id, until)
    }
  }
}

export function isAngry (bot, entity) {
  const until = angry.get(bot)?.get(entity.id)
  return until !== undefined && until > Date.now()
}

/**
 * Mobs a job is dealing with itself (an enderman we're trapping in a boat,
 * say): the fight reflex leaves those alone. Its own way of fighting would
 * walk right into the enderman's reach.
 */
const handledBy = new WeakMap() // bot -> Set of entity ids
export function handle (bot, entity) {
  if (!handledBy.has(bot)) handledBy.set(bot, new Set())
  handledBy.get(bot).add(entity.id)
}
export function release (bot, entity) {
  handledBy.get(bot)?.delete(entity.id)
}
export function isHandled (bot, entity) {
  return handledBy.get(bot)?.has(entity.id) ?? false
}

/**
 * Mobs we're walking away from for now (the blazes at a spawner, once we
 * have our rods): the fight reflex doesn't turn back for those. It still
 * takes cover from them when hurt.
 */
const leftAlone = new WeakMap() // bot -> Map(mob name -> until)
export function leaveAlone (bot, name, forMs) {
  if (!leftAlone.has(bot)) leftAlone.set(bot, new Map())
  leftAlone.get(bot).set(name, Date.now() + forMs)
}
export function isLeftAlone (bot, entity) {
  return (leftAlone.get(bot)?.get(entity.name) ?? 0) > Date.now()
}

/**
 * What a job is after from the mobs we're fighting (blaze rods), so that the
 * fight ends once we have it. By a spawner there's always another blaze: the
 * bot had its rods, and fought on, and the job never got to look.
 */
const wanted = new WeakMap() // bot -> { item, total, until }
const WANTED_FOR_MS = 2 * 60_000 // (a job that was stopped for good)
export function fightFor (bot, item, total) {
  if (item) wanted.set(bot, { item, total, until: Date.now() + WANTED_FOR_MS })
  else wanted.delete(bot)
}
export function gotWhatWeWanted (bot) {
  const want = wanted.get(bot)
  if (!want || want.until < Date.now()) return false
  const have = bot.inventory.items().filter((i) => i.name === want.item).reduce((n, i) => n + i.count, 0)
  return have >= want.total
}

/** Wearing at least one piece of gold armor (piglins leave you alone then). */
export function wearingGold (bot) {
  return ['head', 'torso', 'legs', 'feet'].some((slot) =>
    bot.inventory.slots[bot.getEquipmentDestSlot(slot)]?.name?.startsWith('golden_'))
}

/**
 * Mobs we mustn't hit that are near enough to `target` for a sword's sweep
 * to catch them: a full-strength sword hit also hits everything within a
 * block of the target. (A swing a little short of full strength doesn't sweep.)
 */
export function bystandersNear (bot, target, range = 2.5) {
  return Object.values(bot.entities ?? {}).filter((e) =>
    e !== target && e !== bot.entity && isNeutral(e) && !isThreat(bot, e) &&
    e.position.distanceTo(target.position) <= range)
}

/** A ghast about to fire at us (it opens its eyes and mouth: the "is_charging" flag). */
export function chargingGhast (bot, range = 64) {
  return bot.nearestEntity((e) => e.name === 'ghast' && flag(bot, e, 'is_charging') === true &&
    e.position.distanceTo(bot.entity.position) <= range)
}

/**
 * A ghast's fireball coming at us and about to arrive: hit it and it flies
 * back. (Not a blaze's small fireballs: the shield takes those.)
 */
export function incomingFireball (bot, range = 4.5) {
  const me = bot.entity.position.offset(0, 1, 0)
  return bot.nearestEntity((e) => {
    if (e.name !== 'fireball') return false
    const toMe = me.minus(e.position)
    if (toMe.norm() > range) return false
    const v = e.velocity
    return !v || (v.x * toMe.x + v.y * toMe.y + v.z * toMe.z) >= 0 // heading our way (or no telling)
  })
}

/** A blaze about to fire: it glows ("charged") for 3 seconds, then shoots three fireballs. */
export function blazeCharging (bot, entity) {
  return entity.name === 'blaze' && (Number(flag(bot, entity, 'flags') ?? 0) & 0x01) !== 0
}

// An entity's metadata flag, by name (e.g. 'creepy' for endermen).
function flag (bot, entity, name) {
  const index = bot.registry?.entitiesByName[entity.name]?.metadataKeys?.indexOf(name)
  return index >= 0 ? entity.metadata?.[index] : undefined
}

function isBaby (bot, entity) {
  return flag(bot, entity, 'baby') === true
}
