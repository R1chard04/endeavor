// Getting through the night: sleep in a bed if we have one, otherwise dig a
// sealed hole and wait for morning.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { placeNearby, goNear, pickUp } from './stations.js'
import { nearestHostile } from './combat.js'
import { getAshore, inOrOnWater } from './swimming.js'
import { pickUpDrops } from './drops.js'
import { journeyTo } from './journey.js'
import { loadState, saveState } from '../state.js'
import { sleep, waitFor, at, across } from '../util.js'

const { goals } = pathfinderPkg

const DUSK = 12541 // beds work, and monsters spawn, from here...
const DAWN = 23458 // ...until here
const DANGER_RANGE = 12 // blocks: don't settle down for the night with a monster this close
const PLACES = { the_nether: 'the Nether', the_end: 'the End' }
const PICK_UP_WHEN_WOKEN_MS = 4000 // under the task runner's wait for a stopped job

/**
 * True from dusk until dawn in the overworld, when monsters spawn and beds
 * work. The Nether and the End have no night (their clock follows the
 * overworld's, but it doesn't matter there), and beds explode in them.
 */
export function isNight (bot) {
  if (bot.game.dimension !== 'overworld') return false
  const t = bot.time.timeOfDay
  return t >= DUSK && t <= DAWN
}

/** Which night it is: they're numbered from the start of the world. */
export function nightNumber (bot) {
  return Math.floor((bot.time.time - DUSK) / 24000)
}

/** Why we can't sleep (or dig in) in this dimension at all, or null. */
export function noNightHere (bot) {
  if (bot.game.dimension === 'overworld') return null
  return `There's no night in ${PLACES[bot.game.dimension] ?? bot.game.dimension}, and beds explode there`
}

/** Why it isn't safe to settle down for the night right now, or null if it is. */
export function danger (bot) {
  if (inOrOnWater(bot)) return "I'm in the water"
  if (bot.entity.isInLava) return "I'm in lava"
  const mob = nearestHostile(bot, DANGER_RANGE)
  if (mob) return `there's a ${mob.name.replace(/_/g, ' ')} nearby`
  return null
}

/** Morning is when the sun is up properly and zombies are burning. */
function isMorning (bot) {
  return bot.time.timeOfDay < 12000
}

export function bedBlockNames (bot) {
  return bot.registry.blocksArray.filter((b) => b.name.endsWith('_bed')).map((b) => b.name)
}

function bedHalves (bot, pos) {
  let n = 0
  for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (bot.isABed(bot.blockAt(pos.offset(dx, 0, dz)))) n++
  }
  return n
}

const bedItem = (bot) => bot.inventory.items().find((i) => i.name.endsWith('_bed'))

// A bed nearby that nobody is sleeping in.
function freeBed (bot) {
  const ids = bedBlockNames(bot).map((name) => bot.registry.blocksByName[name].id)
  return bot.findBlock({ matching: ids, maxDistance: 16, useExtraInfo: (b) => !bot.parseBedMetadata(b).occupied })
}

export function hasBed (bot) {
  return Boolean(bedItem(bot)) || Boolean(freeBed(bot))
}

const BED_DROPS = 8 // blocks
const FAR_FROM_BED = 48 // walk back a stretch at a time from here on
const TOO_FAR_FOR_BED = 400 // there'll be sheep closer than that

// Where we had to leave our bed (in the state file: a restart used to make it
// forget, and off it went looking for sheep after all).
function leftBed () {
  const bed = loadState().bed
  return bed ? new Vec3(bed.x, bed.y, bed.z) : null
}

function noteLeftBed (pos) {
  const { bed, ...state } = loadState()
  if (pos) state.bed = { x: pos.x, y: pos.y, z: pos.z }
  if (pos || bed) saveState(state)
}

/** Is there a bed of ours to go back for? */
export const bedLeftBehind = (bot) => !bedItem(bot) && leftBed() !== null

/**
 * Go back for the bed we had to leave (woken by a zombie, there are only a
 * few seconds to pack it up). Resolves to true if we have it again. It used
 * to go looking for sheep to make another, from deep underground.
 */
export async function fetchBed (bot, { signal, log = () => {} } = {}) {
  const spot = leftBed()
  if (!spot) return false
  if (bedItem(bot)) { noteLeftBed(null); return true }
  if (across(bot.entity.position, spot) > TOO_FAR_FOR_BED) { noteLeftBed(null); return false }
  log(`Going back for the bed I left at ${at(spot)}`)
  try {
    if (across(bot.entity.position, spot) > FAR_FROM_BED) await journeyTo(bot, spot, { what: 'my bed', signal, log })
    await goNear(bot, spot, 2)
    if (bot.isABed(bot.blockAt(spot))) await pickUp(bot, bot.blockAt(spot), log)
    else await pickUpDrops(bot, spot, { signal, radius: BED_DROPS, names: bedBlockNames(bot) })
  } catch (err) {
    signal?.throwIfAborted() // (a fight on the way: try again after it)
    log(`Couldn't get back to my bed: ${err.message}`)
  }
  signal?.throwIfAborted()
  noteLeftBed(null)
  return Boolean(bedItem(bot))
}

/**
 * Sleep until morning: in our own bed if we carry one (put down, then taken
 * along in the morning), otherwise in a free one nearby. Our own first, so
 * we don't take the bed of a player who wants to sleep too.
 */
export async function sleepInBed (bot, { signal, log = () => {} } = {}) {
  const nowhere = noNightHere(bot)
  if (nowhere) throw new Error(nowhere)
  // It used to just refuse, drop its work to try again ten seconds later,
  // and float there like that all night.
  await getAshore(bot, { signal, log })
  const why = danger(bot)
  if (why) throw new Error(`I can't go to bed yet: ${why}`)

  let bed = null
  let placed = false
  const item = bedItem(bot)
  if (item) {
    log('Placing my bed')
    try {
      const foot = await placeNearby(bot, item.name, { twoLong: true, log })
      placed = true
      // The server sends the bed's two halves separately; wait for both.
      await waitFor(bot, () => bedHalves(bot, foot.position) === 2, 2000)
      bed = bot.blockAt(foot.position)
    } catch (err) {
      signal?.throwIfAborted()
      log(`Couldn't place my bed (${err.message}); looking for another`)
    }
  }
  bed ??= freeBed(bot)
  if (!bed) throw new Error(item ? "I couldn't find room for my bed" : "I don't have a bed")
  try {
    await goNear(bot, bed.position, 1)
    await bot.sleep(bed) // throws if monsters are close; the reflexes deal with them first
    log('Sleeping')
    while (bot.isSleeping && !isMorning(bot)) await sleep(1000, signal)
  } finally {
    if (bot.isSleeping) await bot.wake().catch(() => {})
    // Take our bed along, also when a command or !stop woke us: it's right
    // next to us. Quickly then, since the next job is waiting to start.
    if (placed) {
      const timer = signal?.aborted && setTimeout(() => bot.collectBlock.cancelTask().catch(() => {}), PICK_UP_WHEN_WOKEN_MS)
      try {
        await pickUp(bot, bed, log)
      } finally {
        clearTimeout(timer)
        if (!bedItem(bot)) noteLeftBed(bed.position)
      }
    }
  }
}

/**
 * No bed: dig three blocks straight down, put a block over our head, and
 * wait for morning in the dark. Mobs can't reach us in a sealed 1x1 hole.
 */
export async function shelter (bot, { signal, log = () => {} } = {}) {
  const nowhere = noNightHere(bot)
  if (nowhere) throw new Error(nowhere)
  await getAshore(bot, { signal, log })
  const spot = findShelterSpot(bot)
  if (!spot) throw new Error("I couldn't find solid ground to dig a shelter in")
  log(`Digging in for the night at ${spot}`)

  if (!bot.entity.position.floored().equals(spot)) await bot.pathfinder.goto(new goals.GoalBlock(spot.x, spot.y, spot.z))
  await digDown(bot, spot, 3, { signal })
  await sealAbove(bot, spot.offset(0, -1, 0))

  while (!isMorning(bot)) await sleep(2000, signal)
  log('Morning! Climbing out')
  await climbOut(bot, spot, { signal, log })
}

// Dig straight down `depth` blocks from `top`, dropping into the hole each time.
async function digDown (bot, top, depth, { signal }) {
  for (let d = 1; d <= depth; d++) {
    signal?.throwIfAborted()
    await centerOn(bot, top, signal) // off-center, we'd stay standing on the edge
    const below = bot.blockAt(top.offset(0, -d, 0))
    if (below && below.boundingBox === 'block') {
      await bot.tool.equipForBlock(below)
      await bot.dig(below)
    }
    const fell = await waitFor(bot, () => bot.entity.onGround && bot.entity.position.y <= top.y - d + 0.1, 2000)
    if (!fell) throw new Error(`I couldn't dig down at ${top}`)
  }
}

// Shuffle (sneaking, so we can't slip off an edge) until we're in the
// middle of the block column.
export async function centerOn (bot, column, signal) {
  const target = new Vec3(column.x + 0.5, 0, column.z + 0.5)
  bot.setControlState('sneak', true)
  try {
    for (let i = 0; i < 60; i++) {
      const p = bot.entity.position
      if (Math.hypot(target.x - p.x, target.z - p.z) < 0.12) return
      await bot.lookAt(new Vec3(target.x, p.y + bot.entity.height * 0.9, target.z), true)
      bot.setControlState('forward', true)
      await sleep(50, signal)
      bot.setControlState('forward', false)
      await sleep(50, signal)
    }
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sneak', false)
  }
}

// Open the lid, then pillar up: jump, and at the top of each jump put a
// block where our feet were. Three times gets us back to the surface, and
// fills the hole in behind us.
async function climbOut (bot, top, { signal, log }) {
  const lid = bot.blockAt(top.offset(0, -1, 0))
  if (lid && lid.boundingBox === 'block') await bot.dig(lid)

  while (bot.entity.position.y < top.y - 0.5) {
    signal?.throwIfAborted()
    const block = scaffoldItem(bot)
    if (!block) break
    await bot.equip(block, 'hand')
    await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down
    const feetY = Math.floor(bot.entity.position.y + 0.01)
    bot.setControlState('jump', true)
    const rose = await waitFor(bot, () => bot.entity.position.y >= feetY + 1, 1500)
    bot.setControlState('jump', false)
    if (!rose) break
    const floor = bot.blockAt(new Vec3(Math.floor(bot.entity.position.x), feetY - 1, Math.floor(bot.entity.position.z)))
    try {
      await bot.placeBlock(floor, new Vec3(0, 1, 0))
    } catch {}
    await waitFor(bot, () => bot.entity.onGround, 1500)
  }

  if (bot.entity.position.y < top.y - 0.5) {
    // Out of blocks or the jump didn't work: let the pathfinder have a go.
    try {
      await bot.pathfinder.goto(new goals.GoalNear(top.x, top.y, top.z, 2))
    } catch (err) {
      throw new Error(`I'm stuck in my shelter: ${err.message}`)
    }
  }
}

function scaffoldItem (bot) {
  return bot.inventory.items().find((i) => SEAL_BLOCKS.includes(i.name) || i.name.endsWith('_planks'))
}

// A column next to us we can dig 3 deep that's solid all around, so nothing
// can get in from the side and no water or lava can flow in.
function findShelterSpot (bot) {
  const feet = bot.entity.position.floored()
  const solid = (pos) => {
    const b = bot.blockAt(pos)
    return b && b.boundingBox === 'block' && !b.name.includes('leaves')
  }
  const diggable = (pos) => {
    const b = bot.blockAt(pos)
    return solid(pos) && b.diggable && b.hardness !== null && b.hardness < 5 &&
      !['sand', 'gravel', 'red_sand'].includes(b.name) // these would fall on us
  }
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]

  for (let r = 0; r <= 6; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
        for (const dy of [0, 1, -1]) {
          const top = feet.offset(dx, dy, dz) // where we'd stand before digging
          const air = bot.blockAt(top)
          if (!air || air.boundingBox !== 'empty' || air.name.includes('water') || air.name.includes('lava')) continue
          const shaft = [1, 2, 3].map((d) => top.offset(0, -d, 0))
          if (!shaft.every(diggable)) continue
          if (!solid(top.offset(0, -4, 0))) continue // something to stand on
          const walls = shaft.flatMap((p) => sides.map((s) => p.plus(s)))
          if (!walls.every(solid)) continue
          return top
        }
      }
    }
  }
  return null
}

const SEAL_BLOCKS = ['dirt', 'cobblestone', 'cobbled_deepslate', 'stone', 'granite', 'diorite', 'andesite', 'tuff', 'netherrack']

async function sealAbove (bot, pos) {
  const block = scaffoldItem(bot)
  if (!block) throw new Error('I have no blocks to seal my shelter with')
  await bot.equip(block, 'hand')
  // Place it against one of the solid walls around the hole's top.
  for (const side of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
    const wall = bot.blockAt(pos.plus(side))
    if (wall?.boundingBox !== 'block') continue
    try {
      await bot.placeBlock(wall, side.scaled(-1))
    } catch {}
    if (bot.blockAt(pos)?.boundingBox === 'block') return
  }
  throw new Error("I couldn't seal the shelter")
}
