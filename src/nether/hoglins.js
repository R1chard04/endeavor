// Food in the Nether: hoglins. They live in the crimson forests, usually a
// few together, and each gives two to four porkchops. They hit hard (up to 8
// a blow, and throw us in the air), so only with a shield, a good weapon, and
// in good health; the fight itself is the same as with anything else
// (combat.js).

import pathfinderPkg from 'mineflayer-pathfinder'
import { attack } from '../skills/combat.js'
import { dropsNear, pickUpDrops } from '../skills/drops.js'
import { getFood, FOOD_ANIMALS, cookableHere } from '../skills/food.js'
import { isBaby } from '../skills/hunt.js'
import { journeyTo } from '../skills/journey.js'
import { countItem } from '../skills/inventory.js'
import { hasShield } from '../skills/equipment.js'
import { hasWeapon } from '../skills/weapons.js'
import { rememberPlace, forgetPlace, recallPlace, rememberedPortal } from './travel.js'
import { spot } from './scout.js'
import { sleep, across, at, whereTo } from '../util.js'

const { goals } = pathfinderPkg
const FOREST = 'crimson forest'
const IN_SIGHT = 32
const MEAT = [FOOD_ANIMALS.hoglin, `cooked_${FOOD_ANIMALS.hoglin}`]
const MEAT_WITHIN = 16
const FIT_FOR_IT = 14 // health
const IT_NOTICES = 10 // blocks
const WALK_MS = 30_000
const TRIES = 4
const NOT_WORTH_IT = 64 // blocks further than the way home, with all the animals up there
const WAIT_FOR_THEM_MS = 20_000
const LOOK_EVERY_MS = 1000

/** The nearest grown hoglin around (the little ones give nothing), or null. */
export function hoglinNear (bot, within = IN_SIGHT, skip = new Set()) {
  return Object.values(bot.entities ?? {})
    .filter((e) => e.name === 'hoglin' && e.isValid !== false && !skip.has(e.id) && !isBaby(bot, e) && e.position.distanceTo(bot.entity.position) <= within)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null
}

/** Is there a hoglin's meat lying about? (The fight reflex may have got to it before us.) */
export const porkNear = (bot) => dropsNear(bot, bot.entity.position, MEAT_WITHIN, MEAT).length > 0

/** Do we have pork to cook, and what it takes? (Cooked it's worth almost three times as much.) */
export const porkToCook = (bot) => countItem(bot, FOOD_ANIMALS.hoglin) > 0 && countItem(bot, ['coal', 'charcoal']) > 0 && countItem(bot, 'furnace') > 0

/** Are we up to fighting one? */
export const fitForHoglins = (bot) => bot.health >= FIT_FOR_IT && hasShield(bot) && hasWeapon(bot)

/**
 * One round of getting food in the Nether: pick up meat that's lying there,
 * cook what we have if we can, or get a hoglin. None about: to the nearest
 * crimson forest, if we know of one. Throws if there's none.
 * @param deps - the fighting (the tests swap it out)
 */
export async function huntHoglins (bot, gather, { signal, log = () => {}, say = log } = {}, { fight = attack } = {}) {
  const had = countItem(bot, MEAT)
  if (porkNear(bot)) await pickUpDrops(bot, bot.entity.position.clone(), { signal, radius: MEAT_WITHIN, names: MEAT })
  // (What we walked over in the fight we have already.)
  if (cookableHere(bot, gather)) return getFood(bot, gather, { signal, log, say })
  if (countItem(bot, MEAT) > had) return
  const passed = new Set() // ones we couldn't get at
  for (let tries = 0; tries < TRIES; tries++) {
    const prey = hoglinNear(bot, IN_SIGHT, passed) ?? await findHoglins(bot, { signal, log, say, skip: passed })
    log(`Hunting a hoglin at ${at(prey.position)}, ${whereTo(bot.entity.position, prey.position)}`)
    // (Up to it first: a fight waits for the mob to come, by a drop, and from
    // 32 blocks off it doesn't.)
    await walkUpTo(bot, prey, signal)
    if (await fight(bot, prey, { signal, log })) {
      await pickUpDrops(bot, prey.position, { signal, radius: MEAT_WITHIN, names: MEAT })
      log(`Got ${countItem(bot, MEAT) - had} porkchops from it`)
      return
    }
    log("Couldn't get at that hoglin: trying another")
    passed.add(prey.id)
  }
  throw new Error("I couldn't get at any of the hoglins")
}

async function walkUpTo (bot, prey, signal) {
  if (bot.entity.position.distanceTo(prey.position) <= IT_NOTICES) return
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), WALK_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalNear(prey.position.x, prey.position.y, prey.position.z, IT_NOTICES - 2))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

async function findHoglins (bot, { signal, log, say, skip }) {
  const forest = spot(bot, 'crimson_nylium') ?? recallPlace(bot, FOREST)
  if (!forest) throw new Error("there are no hoglins about, and I don't know of a crimson forest")
  rememberPlace(bot, FOREST, forest)
  const me = bot.entity.position
  const home = rememberedPortal(bot)
  if (home && across(me, home) + NOT_WORTH_IT < across(me, forest)) throw new Error("there are no hoglins about, and home is nearer than the crimson forest I know")
  await journeyTo(bot, forest, { what: 'the crimson forest', signal, log, say })
  for (const until = Date.now() + WAIT_FOR_THEM_MS; Date.now() < until; await sleep(LOOK_EVERY_MS, signal)) {
    const prey = hoglinNear(bot, 2 * IN_SIGHT, skip)
    if (prey) return prey
  }
  if (!spot(bot, 'crimson_nylium', IN_SIGHT)) forgetPlace(bot, FOREST) // (nothing left of it)
  throw new Error('there are no hoglins in the crimson forest just now')
}
