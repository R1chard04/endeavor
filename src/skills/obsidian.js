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
const LAVA_CANDIDATES = 200 // lava blocks to look over for one we can get at
const DRAIN_MS = 4000 // flowing water dries up a second or two after its source is gone
const SAFE_FROM_LAVA = 3 // blocks: make obsidian at least this far from any lava
const WALK_TIME_LIMIT_MS = 8000
const NATURAL_CLOSE = 16 // blocks: natural obsidian this close is worth mining (it's often in a sheet of it)
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
// Lava sets these alight from a block or two away.
const FLAMMABLE = /log|wood|planks|leaves|wool|carpet|hay|bookshelf|fence|stairs|slab|vine|grass$|fern|flower|bush|sapling/

/**
 * Do we have what it takes to make obsidian here: both buckets, and lava in sight?
 * @param skip - positions (as strings) of lava we couldn't get to before
 */
export function canCastObsidian (bot, skip = new Set()) {
  if (bot.game?.dimension === 'the_nether') return false // no water there
  return countItem(bot, 'bucket') > 0 && countItem(bot, 'water_bucket') > 0 && Boolean(findLavaToScoop(bot, skip))
}

/**
 * Make obsidian from lava rather than mine natural obsidian? Whenever we can:
 * natural obsidian sits by lava lakes, and the bot spent 90 seconds on each
 * of several blocks there that it couldn't get to, with lava right beside it
 * to make its own from, about 11 seconds a block. Unless the natural block
 * is right next to us.
 */
export function castRatherThanMine (bot, natural, skip = new Set()) {
  if (!canCastObsidian(bot, skip)) return false
  return !natural || natural.position.distanceTo(bot.entity.position) > NATURAL_CLOSE
}

/**
 * Lava we can scoop up, and the spot to stand on to do it: still lava at the
 * edge of its pool, open to the air above, with solid ground right beside
 * it to stand on. The bot sees lava through walls (as it sees ore), and kept
 * going for lava behind a wall or under a ceiling, where the bucket can't
 * reach: it walked near, missed, and tried the next block of the same pool.
 */
export function findLavaToScoop (bot, skip = new Set(), maxDistance = LAVA_SEARCH) {
  const open = (pos) => { const b = bot.blockAt(pos); return b?.boundingBox === 'empty' && !isLiquid(b) }
  const positions = bot.findBlocks({ matching: bot.registry.blocksByName.lava.id, maxDistance, count: LAVA_CANDIDATES })
  for (const pos of positions) {
    if (skip.has(pos.toString())) continue
    const lava = bot.blockAt(pos)
    if (Number(lava.getProperties().level) !== 0 || !open(pos.offset(0, 1, 0))) continue
    for (const dir of SIDES) {
      const ground = pos.plus(dir) // level with the lava
      const stand = ground.offset(0, 1, 0)
      if (bot.blockAt(ground)?.boundingBox === 'block' && open(stand) && open(stand.offset(0, 1, 0))) return { lava, stand }
    }
  }
  return null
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
  // The water we pour floods our spot too and pushes us back: never with
  // lava about (it pushed the bot into a lava hole, which killed it).
  if (bot.findBlock({ matching: bot.registry.blocksByName.lava.id, maxDistance: SAFE_FROM_LAVA })) return null
  const floorAt = (pos) => bot.blockAt(pos.offset(0, -1, 0))
  const open = (pos) => bot.blockAt(pos)?.boundingBox === 'empty' && !isLiquid(bot.blockAt(pos)) &&
    floorAt(pos)?.boundingBox === 'block' && !FLAMMABLE.test(floorAt(pos).name)
  const standable = (pos) => open(pos) && bot.blockAt(pos.offset(0, 1, 0))?.boundingBox === 'empty'
  for (const dir of SIDES) {
    const middle = feet.plus(dir)
    const spot = middle.plus(dir)
    if (!open(middle) || !open(spot) || bot.blockAt(spot.offset(0, 1, 0))?.boundingBox !== 'empty') continue
    // Where the water pushes us: solid ground to be pushed onto, no hole to fall in.
    const behind = feet.minus(dir)
    if (!standable(behind) || !standable(behind.minus(dir))) continue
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
  const found = findLavaToScoop(bot, skip)
  if (!found) throw new Error("I can't see any lava I can get at to make obsidian from")
  const { lava, stand } = found
  const before = countItem(bot, 'obsidian')

  // 1. Scoop up the lava, standing right beside it on the bank.
  log(`Getting lava at ${lava.position}`)
  try {
    await bot.pathfinder.goto(new goals.GoalBlock(stand.x, stand.y, stand.z))
  } catch (err) {
    signal?.throwIfAborted()
    skip.add(lava.position.toString())
    throw new Error(`I couldn't get to the lava (${err.message})`)
  }
  signal?.throwIfAborted()
  await useBucket(bot, 'bucket', lava.position.offset(0.5, 0.9, 0.5), () => countItem(bot, 'lava_bucket') > 0)
  if (countItem(bot, 'lava_bucket') === 0) {
    skip.add(lava.position.toString()) // out of reach, or something in the way: try other lava
    throw new Error("I couldn't scoop up the lava")
  }

  // 2. A dry spot away from the pool: step back from it until there is one.
  let cast = null
  for (let tries = 0; !cast && tries < 4; tries++) {
    signal?.throwIfAborted()
    await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(lava.position.x, lava.position.y, lava.position.z, 5 + 3 * tries))).catch(() => {})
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

/** Lava right under this block, and none beside or above it. */
export function lavaOnlyBelow (bot, pos) {
  const lava = (dx, dy, dz) => bot.blockAt(pos.offset(dx, dy, dz))?.name === 'lava'
  return lava(0, -1, 0) && !lava(0, 1, 0) && !SIDES.some((s) => lava(s.x, 0, s.z))
}

/**
 * Mine natural obsidian with lava under it: the usual kind, made where water
 * ran over a lava lake. Mined as it is, the block drops straight into the
 * lava and burns. So pour water on top of it first: once it's dug, the water
 * runs down into the hole and turns the lava under it to obsidian too, which
 * catches the drop. Then take the water back. Needs a water bucket.
 */
export async function mineObsidianOverLava (bot, block, { signal, log = () => {} } = {}) {
  const pos = block.position
  // Room to stand, or to pour water into: open, or shallow water (water we
  // poured on the last one is still running off), never lava.
  const open = (p) => { const b = bot.blockAt(p); return b?.boundingBox === 'empty' && b.name !== 'lava' }
  const stand = SIDES.map((s) => pos.plus(s).offset(0, 1, 0))
    .find((p) => bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block' && open(p) && open(p.offset(0, 1, 0)))
  if (!stand) throw new Error('nowhere to stand beside it')
  if (!open(pos.offset(0, 1, 0))) throw new Error('something on top of it')
  const before = countItem(bot, 'obsidian')
  log(`Mining obsidian over lava at ${pos}`)
  if (!(await walkTo(bot, stand))) throw new Error("I couldn't get next to it")
  signal?.throwIfAborted()

  const above = pos.offset(0, 1, 0)
  if (!(await useBucket(bot, 'water_bucket', pos.offset(0.5, 1, 0.5), () => bot.blockAt(above)?.name === 'water'))) {
    throw new Error("I couldn't get water on top of it")
  }
  try {
    await bot.tool.equipForBlock(bot.blockAt(pos), { requireHarvest: true })
    await bot.dig(bot.blockAt(pos))
    // Step down into the hole, onto the new obsidian, to pick the drop up.
    if (await waitFor(bot, () => bot.blockAt(pos.offset(0, -1, 0))?.name !== 'lava', 2000)) {
      await walkTo(bot, pos)
      await waitFor(bot, () => countItem(bot, 'obsidian') > before, 1500)
    }
  } finally {
    // Take the water back, from where we stood: from down in the hole the
    // bucket missed it, under the water (and with no water left, the bot
    // couldn't mine the next one).
    await walkTo(bot, stand)
    await refillWaterBucket(bot, above)
  }
  return countItem(bot, 'obsidian') > before
}

// Walk to a block, giving up after a few seconds (a plain goto hung for
// minutes once, digging about, trying to get back to the bank).
async function walkTo (bot, pos, ms = WALK_TIME_LIMIT_MS) {
  if (bot.entity.position.floored().equals(pos)) return true
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), ms)
  try {
    await bot.pathfinder.goto(new goals.GoalBlock(pos.x, pos.y, pos.z))
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// Scoop water back up: from `where` if it's still water there, else any still water in reach.
async function refillWaterBucket (bot, where) {
  const full = () => countItem(bot, 'water_bucket') > 0
  const targets = [where]
  const near = bot.findBlock({
    matching: bot.registry.blocksByName.water.id,
    maxDistance: 4,
    useExtraInfo: (b) => Number(b.getProperties().level) === 0 && !b.position.equals(where)
  })
  if (near) targets.push(near.position)
  for (const pos of targets) {
    if (full()) return true
    if (bot.blockAt(pos)?.name !== 'water') continue
    await useBucket(bot, 'bucket', pos.offset(0.5, 0.9, 0.5), full).catch(() => {})
  }
  return full()
}
