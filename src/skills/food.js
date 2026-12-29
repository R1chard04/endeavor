// Getting food: hunt whatever animal is about, then cook the meat.
//
// It used to pick one kind of meal up front (whatever animal was most common
// nearby, or beef when none was in sight) and then searched only for that
// animal, walking past pigs and chickens looking for cows, and starting over
// when it found none.

import { hunt, isBaby, isNamed } from './hunt.js'
import { obtain, planFor } from './obtain.js'
import { countItem } from './inventory.js'
import { foodSupply } from './eat.js'

// Animals worth killing for food, and what they drop. (Hoglins only live in the Nether: see nether/hoglins.js.)
export const FOOD_ANIMALS = { cow: 'beef', mooshroom: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit', hoglin: 'porkchop' }
const COOKED = { beef: 'cooked_beef', porkchop: 'cooked_porkchop', mutton: 'cooked_mutton', chicken: 'cooked_chicken', rabbit: 'cooked_rabbit' }
// Then cook it, then hunt again if that wasn't enough. (Four at a time, it was
// forever putting its furnace down and picking it up again.)
const MEAT_PER_HUNT = 8
const RIGHT_HERE = 32 // blocks: animals this near, get those first and cook it all together
const HUNGRY = 10 // of 20: with nothing else to eat, cook what there is now

const rawMeat = (bot) => Object.keys(COOKED).filter((meat) => countItem(bot, meat) > 0)

/** Can the raw meat we carry be cooked right here, with what we have on us? (There's no wood or coal to be had in the Nether.) */
export function cookableHere (bot, gather, plan = planFor) {
  const [raw] = rawMeat(bot)
  if (!raw) return false
  const meal = COOKED[raw]
  const { ok, steps } = plan(bot, gather, meal, countItem(bot, meal) + countItem(bot, raw))
  return ok && steps.every((step) => step.type === 'craft' || step.type === 'smelt')
}

/**
 * One round of getting food: hunt the nearest food animals (any kind) for a
 * furnace load of meat, or cook the raw meat we carry.
 * @param deps - the hunting and cooking (the tests swap them out)
 */
export async function getFood (bot, gather, opts = {}, { huntAnimals = hunt, cook = obtain } = {}) {
  const have = countItem(bot, Object.keys(COOKED))
  const [raw] = rawMeat(bot)
  const animals = Object.keys(FOOD_ANIMALS).filter((name) => name !== 'hoglin' && bot.registry.entitiesByName[name])
  const moreRightHere = have < MEAT_PER_HUNT && bot.game?.dimension !== 'the_nether' && Object.values(bot.entities ?? {}).some((e) =>
    animals.includes(e.name) && e.position.distanceTo(bot.entity.position) <= RIGHT_HERE && !isBaby(bot, e) && !isNamed(bot, e))
  const cantWait = bot.food <= HUNGRY && foodSupply(bot) === 3 * have // (nothing but the raw meat)
  if (raw && (!moreRightHere || cantWait)) {
    const meal = COOKED[raw]
    return cook(bot, gather, meal, countItem(bot, meal) + countItem(bot, raw), opts)
  }
  await huntAnimals(bot, animals, [...new Set(animals.map((name) => FOOD_ANIMALS[name]))], MEAT_PER_HUNT - have, opts)
}
