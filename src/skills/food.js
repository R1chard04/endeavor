// Getting food: hunt whatever animal is about, then cook the meat.
//
// It used to pick one kind of meal up front (whatever animal was most common
// nearby, or beef when none was in sight) and then searched only for that
// animal, walking past pigs and chickens looking for cows, and starting over
// when it found none.

import { hunt } from './hunt.js'
import { obtain } from './obtain.js'
import { countItem } from './inventory.js'

// Animals worth killing for food, and what they drop.
export const FOOD_ANIMALS = { cow: 'beef', mooshroom: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit' }
const COOKED = { beef: 'cooked_beef', porkchop: 'cooked_porkchop', mutton: 'cooked_mutton', chicken: 'cooked_chicken', rabbit: 'cooked_rabbit' }
const MEAT_PER_HUNT = 4 // then cook it, then hunt again if that wasn't enough

/**
 * One round of getting food: cook any raw meat we carry, or else hunt the
 * nearest food animals (any kind) for a few pieces of meat.
 * @param deps - the hunting and cooking (the tests swap them out)
 */
export async function getFood (bot, gather, opts = {}, { huntAnimals = hunt, cook = obtain } = {}) {
  const raw = Object.keys(COOKED).find((meat) => countItem(bot, meat) > 0)
  if (raw) {
    const meal = COOKED[raw]
    return cook(bot, gather, meal, countItem(bot, meal) + countItem(bot, raw), opts)
  }
  const animals = Object.keys(FOOD_ANIMALS).filter((name) => bot.registry.entitiesByName[name])
  const meats = [...new Set(Object.values(FOOD_ANIMALS))]
  await huntAnimals(bot, animals, meats, MEAT_PER_HUNT, opts)
}
