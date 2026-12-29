// Hunt animals for meat, wool and leather.

import { attack } from './combat.js'
import { explore } from './explore.js'
import { goUp, underground } from './surface.js'
import { countItem } from './inventory.js'
import { pickUpDrops } from './drops.js'

const SEARCH_RADIUS = 48
const SAME_CAVE = 12 // underground: any further off, and it's most likely up in the open, with rock between us
const MAX_EXPLORES = 6

/**
 * Kill animals until the bot holds `count` more of any of `items`.
 * @param {string[]} mobs - e.g. ['cow', 'mooshroom']
 * @param {string[]} items - e.g. ['beef'], or every wool color
 */
export async function hunt (bot, mobs, items, count, { signal, log = () => {} } = {}) {
  const target = countItem(bot, items) + count
  const gaveUpOn = new Set()
  let secondTry = false
  let explores = 0
  let noWayUp = false

  while (countItem(bot, items) < target) {
    signal?.throwIfAborted()
    // Animals live outside: up there first. (It went for sheep on the grass 20
    // blocks above its cave, one after another, and got to none.)
    const below = !noWayUp && underground(bot)
    const radius = below ? SAME_CAVE : SEARCH_RADIUS
    const prey = bot.nearestEntity((e) =>
      mobs.includes(e.name) && !gaveUpOn.has(e.id) && !isBaby(bot, e) && !isNamed(bot, e) &&
      e.position.distanceTo(bot.entity.position) <= radius)

    if (!prey) {
      const what = mobs.length > 2 ? 'animals to hunt' : mobs.join(' or ')
      if (below) {
        noWayUp = !(await goUp(bot, { signal, log, what }))
        continue
      }
      // The ones we couldn't get to may have come down off their hill by now, or
      // we're standing better. (With one sheep to go, it left the third right
      // there, and walked 250 blocks to look for another.)
      if (gaveUpOn.size > 0 && !secondTry) {
        secondTry = true
        gaveUpOn.clear()
        continue
      }
      if (explores >= MAX_EXPLORES) throw new Error(`I couldn't find any ${what} around here`)
      explores++
      log(`No ${what} in sight. Exploring (${explores}/${MAX_EXPLORES})...`)
      await explore(bot, { signal })
      continue
    }

    log(`Hunting a ${prey.name}`)
    const killed = await attack(bot, prey, { signal })
    if (!killed) {
      gaveUpOn.add(prey.id)
      continue
    }
    explores = 0
    secondTry = false
    await pickUpDrops(bot, prey.position, { signal })
  }
}

// Someone's pet: it has a name tag.
export function isNamed (bot, entity) {
  const index = bot.registry.entitiesByName[entity.name]?.metadataKeys?.indexOf('custom_name')
  return index >= 0 && Boolean(entity.metadata?.[index])
}

// Baby animals drop nothing, so don't bother.
export function isBaby (bot, entity) {
  const index = bot.registry.entitiesByName[entity.name]?.metadataKeys?.indexOf('baby')
  return index >= 0 && entity.metadata?.[index] === true
}
