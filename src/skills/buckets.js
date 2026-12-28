// Buckets: fill one with water, and pour water on ourselves to put out
// fire or turn the lava we're standing in into stone.

import { countItem } from './inventory.js'
import { goNear } from './stations.js'
import { explore } from './explore.js'
import { at, waitFor, sleep } from '../util.js'

const MAX_EXPLORES = 6

/**
 * Still water (a source block, not flowing) at the surface, with open air
 * above it, so a bucket can reach it. Water under ice, under the ground, or
 * behind stone is no use (the bot used to walk to that and fail).
 * @param skip - positions (as strings) that didn't work before
 * @param point - look around here, not around us
 */
export function findStillWater (bot, maxDistance = 48, skip = new Set(), point = bot.entity.position) {
  return bot.findBlock({
    point,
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

export function lavaNear (bot, distance, point = bot.entity.position) {
  return Boolean(bot.findBlock({ matching: bot.registry.blocksByName.lava.id, maxDistance: distance, point }))
}

export function hasWaterBucket (bot) {
  return countItem(bot, 'water_bucket') > 0
}

// Water we poured out and haven't got back: bot -> { dimension, spot, at, tries }.
const poured = new WeakMap()
const GET_BACK_AFTER_MS = 3000 // whoever poured it is still busy with it before that
const GIVE_UP_AFTER_MS = 2 * 60_000
const GET_BACK_WITHIN = 24 // blocks
const GET_BACK_TRIES = 3
const TO_SHOW_MS = 1000

/** We're pouring our water out, at `spot`: remember that, to get it back. */
export function notePoured (bot, spot = bot.entity.position) {
  poured.set(bot, { dimension: bot.game?.dimension, spot: spot.floored(), at: Date.now(), tries: 0 })
}

/**
 * The water we poured out and left behind (called away, or it wasn't there
 * yet when we looked), if it's close and we can take it back now. Else null.
 */
export function waterLeft (bot) {
  const left = poured.get(bot)
  if (!left) return null
  const age = Date.now() - left.at
  if (age < GET_BACK_AFTER_MS) return null
  if (hasWaterBucket(bot) || left.dimension !== bot.game?.dimension || age > GIVE_UP_AFTER_MS) {
    poured.delete(bot) // got it, or it's a world away
    return null
  }
  if (left.tries >= GET_BACK_TRIES || countItem(bot, 'bucket') === 0) return null
  if (left.spot.distanceTo(bot.entity.position) > GET_BACK_WITHIN || lavaNear(bot, 3, left.spot)) return null // (it's holding the lava off)
  return findStillWater(bot, 4, undefined, left.spot)
}

/** Go and get that water back. */
export async function fetchWater (bot, { signal, log = () => {} } = {}) {
  const water = waterLeft(bot)
  if (!water) return false
  poured.get(bot).tries++
  log(`Getting my water back, from ${at(water.position)}`)
  if (await fillFrom(bot, water, signal)) return true
  log("Couldn't get my water back")
  return false
}

/**
 * Pour water at our feet: puts out fire, and turns lava we're standing in
 * into obsidian or stone. Then scoop the water back up to keep the bucket.
 * @param opts.done - stop waiting as soon as this is true (out of the lava);
 *   otherwise wait long enough for the fire to go out
 */
export async function douse (bot, { signal, done } = {}) {
  const full = bot.inventory.items().find((i) => i.name === 'water_bucket')
  if (!full || !waterWorks(bot)) return false
  await bot.equip(full, 'hand')
  if (done?.()) return false // no need any more
  await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down
  notePoured(bot)
  bot.activateItem()
  // In lava every half second costs 4 health: don't wait about once we're out.
  if (done) await waitFor(bot, done, 1200)
  else await sleep(1200, signal)
  signal?.throwIfAborted()
  // Leave the water while lava is close: it's what's keeping the lava off us.
  if (lavaNear(bot, 3)) return true
  // Scoop the water back up. It may have spread or we may have moved, so aim
  // at the nearest still water rather than straight down. (Give it time to
  // show: we hear of our own water a moment after we pour it, and looking at
  // once, it found none and went off without it.)
  let source = null
  await waitFor(bot, () => Boolean(source = findStillWater(bot, 4)), TO_SHOW_MS, signal)
  const empty = bot.inventory.items().find((i) => i.name === 'bucket')
  if (empty && source) {
    await bot.equip(empty, 'hand')
    await bot.lookAt(source.position.offset(0.5, 0.9, 0.5), true)
    bot.activateItem()
    await waitFor(bot, () => hasWaterBucket(bot), 1000)
  }
  return true
}
