// Buckets: fill one with water, and pour water on ourselves to put out
// fire or turn the lava we're standing in into stone.

import { countItem } from './inventory.js'
import { goNear } from './stations.js'
import { explore } from './explore.js'
import { waitFor, sleep } from '../util.js'

const MAX_EXPLORES = 6

/**
 * Still water (a source block, not flowing) at the surface, with open air
 * above it, so a bucket can reach it. Water under ice, under the ground, or
 * behind stone is no use (the bot used to walk to that and fail).
 * @param skip - positions (as strings) that didn't work before
 */
export function findStillWater (bot, maxDistance = 48, skip = new Set()) {
  return bot.findBlock({
    matching: bot.registry.blocksByName.water.id,
    maxDistance,
    // (The level comes back as a string.)
    useExtraInfo: (b) => Number(b.getProperties().level) === 0 && !skip.has(b.position.toString()) &&
      bot.blockAt(b.position.offset(0, 1, 0))?.name === 'air'
  })
}

const WATER_TRIES = 3 // different water blocks, before giving up

/** Walk to the nearest still water and fill an empty bucket. */
export async function fillBucket (bot, { signal, log = () => {} } = {}) {
  const tried = new Set()
  for (let attempt = 0; attempt < WATER_TRIES; attempt++) {
    let water = findStillWater(bot, 48, tried)
    for (let i = 1; !water && i <= MAX_EXPLORES; i++) {
      log(`No water in sight. Exploring (${i}/${MAX_EXPLORES})...`)
      await explore(bot, { signal })
      water = findStillWater(bot, 48, tried)
    }
    if (!water) throw new Error("I couldn't find any water to fill my bucket")
    log(`Filling a bucket at ${water.position}`)
    if (await fillFrom(bot, water, signal)) return
    tried.add(water.position.toString()) // can't get at it from here: try other water
  }
  throw new Error("I couldn't fill my bucket")
}

async function fillFrom (bot, water, signal) {
  const before = countItem(bot, 'water_bucket')
  await goNear(bot, water.position, 2).catch(() => {})
  for (const range of [2, 1]) {
    signal?.throwIfAborted()
    const bucket = bot.inventory.items().find((i) => i.name === 'bucket')
    if (!bucket) throw new Error("I don't have an empty bucket")
    await bot.equip(bucket, 'hand')
    await bot.lookAt(water.position.offset(0.5, 0.9, 0.5), true)
    bot.activateItem()
    if (await waitFor(bot, () => countItem(bot, 'water_bucket') > before, 1500)) return true
    await goNear(bot, water.position, range - 1).catch(() => {}) // maybe too far or at a bad angle: get closer
  }
  return false
}

/** Water works here: in the Nether it boils away the moment it's poured. */
export function waterWorks (bot) {
  return bot.game?.dimension !== 'the_nether'
}

export function lavaNear (bot, distance) {
  return Boolean(bot.findBlock({ matching: bot.registry.blocksByName.lava.id, maxDistance: distance }))
}

export function hasWaterBucket (bot) {
  return countItem(bot, 'water_bucket') > 0
}

/**
 * Pour water at our feet: puts out fire, and turns lava we're standing in
 * into obsidian or stone. Then scoop the water back up to keep the bucket.
 */
/**
 * @param opts.done - stop waiting as soon as this is true (out of the lava);
 *   otherwise wait long enough for the fire to go out
 */
export async function douse (bot, { signal, done } = {}) {
  const full = bot.inventory.items().find((i) => i.name === 'water_bucket')
  if (!full || !waterWorks(bot)) return false
  await bot.equip(full, 'hand')
  await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down
  bot.activateItem()
  // In lava every half second costs 4 health: don't wait about once we're out.
  if (done) await waitFor(bot, done, 1200)
  else await sleep(1200, signal)
  signal?.throwIfAborted()
  // Leave the water while lava is close: it's what's keeping the lava off us.
  if (lavaNear(bot, 3)) return true
  // Scoop the water back up. It may have spread or we may have moved, so aim
  // at the nearest still water rather than straight down.
  const empty = bot.inventory.items().find((i) => i.name === 'bucket')
  const source = findStillWater(bot, 4)
  if (empty && source) {
    await bot.equip(empty, 'hand')
    await bot.lookAt(source.position.offset(0.5, 0.9, 0.5), true)
    bot.activateItem()
    await waitFor(bot, () => hasWaterBucket(bot), 1000)
  }
  return true
}
