// Making obsidian from lava, one block at a time, on dry ground.
//
// Pouring water over a lava pool makes obsidian too, but mining it there is
// dangerous: there's often more lava underneath, which the block falls into
// and burns (and the bot can follow). Instead: scoop up a bucket of lava,
// pour it on solid floor two blocks away, and pour water between us and it
// straight away. The lava turns to obsidian with floor under it, safe to
// mine. Then scoop the water back up. Needs an empty bucket and a water
// bucket, and a diamond pickaxe for the mining.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { countItem } from './inventory.js'
import { pickUpDrops } from './drops.js'
import { waitFor } from '../util.js'

const { goals } = pathfinderPkg
const LAVA_SEARCH = 48
const DRAIN_MS = 4000 // flowing water dries up a second or two after its source is gone
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
// Lava sets these alight from a block or two away.
const FLAMMABLE = /log|wood|planks|leaves|wool|carpet|hay|bookshelf|fence|stairs|slab|vine|grass$|fern|flower|bush|sapling/

/**
 * Do we have what it takes to make obsidian here: both buckets, and lava in sight?
 * @param skip - positions (as strings) of lava we couldn't get to before
 */
export function canCastObsidian (bot, skip = new Set()) {
  return countItem(bot, 'bucket') > 0 && countItem(bot, 'water_bucket') > 0 && Boolean(findLavaSource(bot, skip))
}

/** Still lava with open air above it, so a bucket can scoop it from the side of the pool. */
export function findLavaSource (bot, skip = new Set(), maxDistance = LAVA_SEARCH) {
  return bot.findBlock({
    matching: bot.registry.blocksByName.lava.id,
    maxDistance,
    useExtraInfo: (b) => Number(b.getProperties().level) === 0 && !skip.has(b.position.toString()) &&
      bot.blockAt(b.position.offset(0, 1, 0))?.boundingBox === 'empty'
  })
}

/**
 * Where to cast, from where we stand: straight ahead, a block of open floor
 * for the water (`middle`) and one more for the lava (`spot`), with nothing
 * that burns around the lava. Null if there's no such place here.
 */
export function castingSpot (bot) {
  const feet = bot.entity.position.floored()
  const floorAt = (pos) => bot.blockAt(pos.offset(0, -1, 0))
  const open = (pos) => bot.blockAt(pos)?.boundingBox === 'empty' && !isLiquid(bot.blockAt(pos)) &&
    floorAt(pos)?.boundingBox === 'block' && !FLAMMABLE.test(floorAt(pos).name)
  for (const dir of SIDES) {
    const middle = feet.plus(dir)
    const spot = middle.plus(dir)
    if (!open(middle) || !open(spot) || bot.blockAt(spot.offset(0, 1, 0))?.boundingBox !== 'empty') continue
    // Nothing around the lava that it could set alight, or other water or lava to mix with.
    const around = [...SIDES.map((s) => spot.plus(s)), spot.offset(0, 1, 0)].filter((p) => !p.equals(middle))
    if (around.some((p) => FLAMMABLE.test(bot.blockAt(p)?.name ?? '') || isLiquid(bot.blockAt(p)))) continue
    return { middle, spot }
  }
  return null
}

const isLiquid = (b) => b?.name === 'water' || b?.name === 'lava'

/**
 * Make one obsidian and pick it up. Resolves to true if we got one.
 * Walks to the nearest lava pool first, then to a dry spot nearby.
 */
export async function castObsidian (bot, { signal, log = () => {}, skip = new Set() } = {}) {
  const lava = findLavaSource(bot, skip)
  if (!lava) throw new Error("I can't see any lava to make obsidian from")
  const before = countItem(bot, 'obsidian')

  // 1. Scoop up the lava, from the side of the pool.
  log(`Getting lava at ${lava.position}`)
  await bot.pathfinder.goto(new goals.GoalNear(lava.position.x, lava.position.y + 1, lava.position.z, 2))
  signal?.throwIfAborted()
  await useBucket(bot, 'bucket', lava.position.offset(0.5, 0.9, 0.5), () => countItem(bot, 'lava_bucket') > 0)
  if (countItem(bot, 'lava_bucket') === 0) {
    skip.add(lava.position.toString()) // out of reach, or something in the way: try other lava
    throw new Error("I couldn't scoop up the lava")
  }

  // 2. A dry spot: here, or step back from the pool until there is one.
  let cast = castingSpot(bot)
  for (let tries = 0; !cast && tries < 3; tries++) {
    signal?.throwIfAborted()
    await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(lava.position.x, lava.position.y, lava.position.z, 4 + 2 * tries))).catch(() => {})
    cast = castingSpot(bot)
  }
  if (!cast) {
    await useBucket(bot, 'lava_bucket', lava.position.offset(0.5, 0.9, 0.5), () => countItem(bot, 'bucket') > 0).catch(() => {}) // put it back
    throw new Error("I couldn't find a dry spot to make obsidian")
  }

  // 3. Lava on the floor two blocks ahead, then water right in front of it at once.
  const { middle, spot } = cast
  log(`Making obsidian at ${spot}`)
  await useBucket(bot, 'lava_bucket', spot.offset(0.5, 0, 0.5), () => bot.blockAt(spot)?.name === 'lava')
  await useBucket(bot, 'water_bucket', middle.offset(0.5, 0, 0.5), () => bot.blockAt(spot)?.name !== 'lava')
  if (bot.blockAt(spot)?.name === 'lava') {
    // The water missed: put it straight on the lava instead (it replaces it), and get away.
    await useBucket(bot, 'water_bucket', spot.offset(0.5, 0, 0.5), () => bot.blockAt(spot)?.name !== 'lava').catch(() => {})
    throw new Error("I couldn't get water onto the lava in time")
  }

  // 4. Take the water back, then mine the obsidian once the water has drained
  // from around our feet: digging in water takes five times as long.
  await useBucket(bot, 'bucket', middle.offset(0.5, 0.9, 0.5), () => countItem(bot, 'water_bucket') > 0).catch(() => {})
  await waitFor(bot, () => !bot.entity.isInWater && bot.entity.onGround, DRAIN_MS)
  const obsidian = bot.blockAt(spot)
  if (obsidian?.name === 'obsidian') {
    await bot.tool.equipForBlock(obsidian, { requireHarvest: true })
    await bot.dig(obsidian)
    await pickUpDrops(bot, spot, { radius: 3 })
  }
  return countItem(bot, 'obsidian') > before
}

// Hold a bucket, look at a point, use it, and wait until `done` says it worked.
async function useBucket (bot, name, point, done) {
  const bucket = bot.inventory.items().find((i) => i.name === name)
  if (!bucket) throw new Error(`I don't have a ${name.replace('_', ' ')}`)
  await bot.equip(bucket, 'hand')
  await bot.lookAt(point, true)
  bot.activateItem()
  return waitFor(bot, done, 1500)
}
