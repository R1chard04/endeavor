// Finding the stronghold, and opening the End portal in it.
//
// Thrown, an eye of ender flies 12 blocks straight toward the nearest
// stronghold. One throw gives a line it's on; a second, from well off to one
// side, gives another, and they cross at the stronghold (measured live: right
// to within a block or two, from 2200 blocks away). Four eyes in five can be
// picked up again. Once there, the portal's frame shows up through the walls,
// like everything in the chunks around us, so we dig straight to it.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { countItem } from '../skills/inventory.js'
import { pickUpDrops } from '../skills/drops.js'
import { journeyTo } from '../skills/journey.js'
import { approach } from '../skills/collect.js'
import { goUp, outside } from '../skills/surface.js'
import { placeNearby } from '../skills/stations.js'
import { endState, noteEnd } from '../nether/travel.js'
import { sleep, waitFor, at, whereTo, across } from '../util.js'

const { goals } = pathfinderPkg
export const FRAMES = 12
const EYE = 'ender_eye'
const EYE_SHOWS_MS = 2000
const EYE_FLIES_MS = 6000 // about 4 seconds, then it drops or shatters
const EYE_DROPS_MS = 1500
const EYE_LANDS = 16 // blocks round where it stopped (it drops from 8 up)
const EYE_LIES_MS = 5 * 60_000 // then it's gone, like anything left lying
const EYE_WITHIN = 64 // go back for it from this far
const RIGHT_HERE = 11 // it flies 12 blocks, or less if the stronghold is closer than that
const SIDESTEP = 96 // blocks to the side for the second throw
const LEAST_SIDESTEP = 32 // closer to the first line than this, they cross too vaguely
const FARTHEST = 30_000
const BED_WITHIN = 10
const TRAVEL_LIMIT_MS = 60 * 60_000 // it's 1300 to 2800 blocks from the middle of the world
const SEE_FRAMES = 128
const REACH = 3
const WALK_MS = 30_000
const PARTWAY = 6
const WELL_ABOVE = 12 // blocks over the portal: go down from dry land
const DRY_WITHIN = 48
const CLEAR_OF_ROOM = 9 // not through the portal room's ceiling
const COLUMN = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => [dx, dz]))
const ENTER_MS = 15_000

const v = (p) => (p ? new Vec3(p.x, p.y, p.z) : null)

/**
 * Throw an eye of ender and watch where it goes. Resolves to a sighting:
 * { x, z, dx, dz } (where we threw it, and which way it went), or
 * { here: true, x, z } if the stronghold is right around us. Only from out
 * in the open: it flies through rock, and drops where we can't get it back.
 * @param opts.seen - called with the sighting as soon as there is one, before
 *   we go and pick the eye up (a fight on the way there lost it)
 */
export async function throwEye (bot, { signal, log = () => {}, seen = () => {} } = {}) {
  if (!bot.inventory.items().some((i) => i.name === EYE)) throw new Error("I don't have an eye of ender to throw")
  await goUp(bot, { signal, log, why: 'No throwing eyes of ender in here', open: true })
  if (!outside(bot)) throw new Error("I couldn't get out into the open to throw an eye of ender")
  const item = bot.inventory.items().find((i) => i.name === EYE)
  const had = countItem(bot, EYE)
  bot.pathfinder.setGoal(null)
  await bot.equip(item, 'hand')
  // Up, so that it's not used on something in front of us.
  await bot.look(bot.entity.yaw, 1.2, true)
  let eye = null
  const onSpawn = (e) => { if (e.name === 'eye_of_ender' && e.position.distanceTo(bot.entity.position) < 6) eye ??= e }
  bot.on('entitySpawn', onSpawn)
  let from, last
  try {
    bot.activateItem()
    if (!(await waitFor(bot, () => eye !== null, EYE_SHOWS_MS, signal))) throw new Error("The eye of ender didn't fly")
    noteEnd({ thrown: true })
    from = eye.position.clone()
    last = from
    await waitFor(bot, () => {
      if (eye.isValid) last = eye.position.clone()
      return !eye.isValid
    }, EYE_FLIES_MS, signal)
  } finally {
    bot.off('entitySpawn', onSpawn)
  }
  const flew = across(from, last)
  const here = flew < RIGHT_HERE
  const sighting = here ? { here, x: last.x, z: last.z } : { x: from.x, z: from.z, dx: (last.x - from.x) / flew, dz: (last.z - from.z) / flew }
  noteEnd({ landed: { x: last.x, y: last.y, z: last.z, at: Date.now() } })
  seen(sighting)
  if (!here) log(`The eye of ender flew ${whereTo(from, from.offset(sighting.dx * 1000, 0, sighting.dz * 1000)).replace(/^\d+ blocks/, 'off')} from ${at(from)}`)
  await fetchEye(bot, { signal, settle: EYE_DROPS_MS })
  const left = countItem(bot, EYE)
  log(left >= had ? `Got the eye of ender back: ${left} left` : `The eye of ender broke (one in five does), or I couldn't get to it: ${left} left`)
  return sighting
}

/** Pick up the eye we threw, also if something came up before we got to it. */
export async function fetchEye (bot, { signal, settle = 0 } = {}) {
  const { landed } = endState()
  if (!landed) return
  if (Date.now() - landed.at < EYE_LIES_MS && bot.game.dimension === 'overworld' && across(bot.entity.position, landed) < EYE_WITHIN) {
    await pickUpDrops(bot, v(landed), { signal, radius: EYE_LANDS, names: [EYE], settle })
  }
  noteEnd({ landed: null })
}

/** Where two sightings cross, or null if they (nearly) don't, or behind us. */
export function crossing (a, b) {
  const turn = a.dx * b.dz - a.dz * b.dx
  if (Math.abs(turn) < 1e-4) return null
  const along = ((b.x - a.x) * b.dz - (b.z - a.z) * b.dx) / turn
  const alongB = ((b.x - a.x) * a.dz - (b.z - a.z) * a.dx) / turn
  if (along < 0 || alongB < 0 || along > FARTHEST) return null
  return { x: a.x + a.dx * along, z: a.z + a.dz * along }
}

// How far a spot is off to the side of the line of a sighting.
const offLine = (s, p) => Math.abs((p.x - s.x) * s.dz - (p.z - s.z) * s.dx)

/** Work out where the stronghold is, throwing as few eyes as we can. Remembers it. */
export async function locateStronghold (bot, { signal, log = () => {}, say = log } = {}) {
  const known = endState().stronghold
  if (known) return new Vec3(known.x, bot.entity.position.y, known.z)
  const note = (p) => { if (p) noteEnd({ stronghold: { x: Math.round(p.x), z: Math.round(p.z) } }) }
  const found = (p) => {
    note(p)
    const spot = new Vec3(Math.round(p.x), Math.round(bot.entity.position.y), Math.round(p.z))
    say(`The stronghold is at about (${spot.x}, ${spot.z}), ${whereTo(bot.entity.position, spot)}`)
    return spot
  }
  let first = endState().sighting
  if (!first) {
    first = await throwEye(bot, { signal, log, seen: (s) => (s.here ? note(s) : noteEnd({ sighting: s })) })
    if (first.here) return found(first)
  }
  // Off to one side for the second throw, or if that's no good, the other.
  for (const side of [1, -1]) {
    const spot = new Vec3(first.x - first.dz * SIDESTEP * side, bot.entity.position.y, first.z + first.dx * SIDESTEP * side).floored()
    try {
      if (offLine(first, bot.entity.position) < SIDESTEP * 0.75) await journeyTo(bot, spot, { what: 'the spot for a second throw', near: 12, signal, log })
    } catch (err) {
      signal?.throwIfAborted()
      log(`Couldn't get there: ${err.message}`)
    }
    if (offLine(first, bot.entity.position) >= LEAST_SIDESTEP) break
  }
  if (offLine(first, bot.entity.position) < LEAST_SIDESTEP) throw new Error("I couldn't get far enough to the side to tell where the stronghold is")
  const second = await throwEye(bot, { signal, log, seen: (s) => note(s.here ? s : crossing(first, s)) })
  if (second.here) return found(second)
  const spot = crossing(first, second)
  if (!spot) {
    noteEnd({ sighting: second }) // it pointed at another stronghold from there: start from this one
    throw new Error("The eyes of ender didn't agree on where the stronghold is")
  }
  return found(spot)
}

/** The End portal's frame, as far as it's in sight: the positions of its blocks. */
export const frames = (bot) => bot.findBlocks({ matching: bot.registry.blocksByName.end_portal_frame.id, maxDistance: SEE_FRAMES, count: FRAMES })

const emptyFrames = (bot) => frames(bot).filter((p) => bot.blockAt(p)?.getProperties().eye === false)

/** The middle of the portal, from its frame (all 12 blocks of it). */
export function portalMiddle (positions) {
  const mid = (axis) => Math.round((Math.min(...positions.map((p) => p[axis])) + Math.max(...positions.map((p) => p[axis]))) / 2)
  return new Vec3(mid('x'), positions[0].y, mid('z'))
}

/** Find the stronghold and its portal room, and go there. Remembers where the portal is. */
export async function goToPortalRoom (bot, { signal, log = () => {}, say = log } = {}) {
  let middle = v(endState().portal)
  await fetchEye(bot, { signal })
  if (!middle) {
    let seen = frames(bot) // (no need to throw any eyes with it in sight)
    if (seen.length < FRAMES) {
      const spot = await locateStronghold(bot, { signal, log, say })
      if (frames(bot).length < FRAMES) await journeyTo(bot, spot, { what: 'the stronghold', signal, log, say, timeLimit: TRAVEL_LIMIT_MS })
      await bot.waitForChunksToLoad?.()
      seen = frames(bot)
    }
    if (seen.length < FRAMES) {
      const known = endState().stronghold
      if (known && across(bot.entity.position, known) < 24) noteEnd({ stronghold: null, sighting: null })
      throw new Error("I'm at the stronghold, but I can't find the End portal")
    }
    middle = portalMiddle(seen)
    noteEnd({ portal: { x: middle.x, y: middle.y, z: middle.z } })
    say(`Found the End portal at ${at(middle)}, ${whereTo(bot.entity.position, middle)}`)
  }
  await journeyTo(bot, middle, { what: 'the End portal', signal, log, say, timeLimit: TRAVEL_LIMIT_MS })
  // (Never to the middle: that's over lava, or the way out once it's open.)
  if (bot.entity.position.distanceTo(middle) > 10) {
    if (bot.entity.position.y > middle.y + WELL_ABOVE) await goDown(bot, middle, { signal, log })
    await approach(bot, middle, { signal, log, near: 9 })
  }
  await toFrame(bot, middle, signal)
  return middle
}

// Down to the portal's level first, from dry land, by a way that stays clear
// of water and lava. (The first stronghold it found was under a lake: it swam
// about over it, and there's no digging while swimming.)
async function goDown (bot, middle, { signal, log }) {
  const top = dryWayDown(bot, middle)
  if (!top) return log('No dry way down in sight: trying from here')
  log(`Digging down to the End portal from ${at(top)}`)
  // (Partway down already, after a fight say: no need to climb up to the top again.)
  if (across(bot.entity.position, top) > 3 && bot.entity.position.y > top.y - PARTWAY) {
    const there = new goals.GoalNear(top.x, top.y, top.z, 1)
    if (!(await go(bot, there, signal, 2 * WALK_MS)) && across(bot.entity.position, top) > 6) return log(`Couldn't get to ${at(top)}`)
  }
  await approach(bot, new Vec3(top.x, middle.y + 2, top.z), { signal, log, near: 4 })
}

/** The nearest spot to `middle` on dry land with nothing wet or hot beside the way straight down from it, or null. */
export function dryWayDown (bot, middle) {
  const wet = (x, y, z) => /water|lava|kelp|seagrass|bubble/.test(bot.blockAt(new Vec3(x, y, z), false)?.name ?? 'water')
  const spots = []
  for (let dx = -DRY_WITHIN; dx <= DRY_WITHIN; dx += 3) {
    for (let dz = -DRY_WITHIN; dz <= DRY_WITHIN; dz += 3) {
      const d = Math.hypot(dx, dz)
      if (d >= CLEAR_OF_ROOM && d <= DRY_WITHIN) spots.push({ x: middle.x + dx, z: middle.z + dz, d })
    }
  }
  const { y: from } = bot.entity.position
  for (const { x, z } of spots.sort((a, b) => a.d - b.d)) {
    let y = Math.floor(from) + 24
    while (y > middle.y && bot.blockAt(new Vec3(x, y, z), false)?.boundingBox !== 'block' && !wet(x, y, z)) y--
    if (y <= middle.y + WELL_ABOVE || wet(x, y, z)) continue
    let dry = true
    for (let down = y; dry && down > middle.y; down--) dry = !COLUMN.some(([dx, dz]) => wet(x + dx, down, z + dz))
    if (dry) return new Vec3(x, y + 1, z)
  }
  return null
}

// Standing room by the portal: out of its middle, on something solid.
class GoalByPortal extends goals.Goal {
  constructor (middle, range = 5) {
    super()
    Object.assign(this, { middle, range })
  }

  heuristic (node) {
    return Math.max(0, Math.hypot(node.x - this.middle.x, node.y - this.middle.y, node.z - this.middle.z) - this.range)
  }

  isEnd (node) {
    const out = Math.max(Math.abs(node.x - this.middle.x), Math.abs(node.z - this.middle.z))
    return out >= 2 && Math.hypot(node.x - this.middle.x, node.y - this.middle.y, node.z - this.middle.z) <= this.range
  }
}

async function go (bot, goal, signal, maxMs = WALK_MS) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), maxMs)
  try {
    await bot.pathfinder.goto(goal)
    return true
  } catch (err) {
    signal?.throwIfAborted()
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function toFrame (bot, middle, signal) {
  if (!(await go(bot, new GoalByPortal(middle), signal))) throw new Error(`I can't get to the End portal at ${at(middle)}`)
}

/** Break the silverfish spawner by the portal: they keep coming, and hit us while we work. */
export async function breakSpawner (bot, middle, { signal, log = () => {} } = {}) {
  const id = bot.registry.blocksByName.spawner.id
  const pos = bot.findBlocks({ matching: id, maxDistance: 32, count: 8 }).find((p) => p.distanceTo(middle) < 12)
  if (!pos) return
  log(`Breaking the silverfish spawner at ${at(pos)}`)
  if (!(await go(bot, new goals.GoalNear(pos.x, pos.y, pos.z, REACH), signal))) return log("Couldn't get to the spawner; leaving it")
  const block = bot.blockAt(pos)
  if (block?.type !== id) return
  await bot.tool.equipForBlock(block)
  await bot.dig(block)
}

// On open floor, away from the portal and its lava. Beside a drop like that we
// sneak, and sneaking, you can't use a bed.
async function placeBed (bot, item, middle, signal) {
  const spot = bedSpot(bot, middle)
  if (!spot || !(await go(bot, new goals.GoalBlock(spot.stand.x, spot.stand.y, spot.stand.z), signal))) return null
  await bot.equip(item, 'hand')
  // (Its head end goes the way we're looking.)
  await bot.lookAt(spot.head.offset(0.5, 0, 0.5), true)
  await sleep(100, signal)
  await bot.placeBlock(bot.blockAt(spot.foot.offset(0, -1, 0)), new Vec3(0, 1, 0)).catch(() => {}) // (it can time out though the bed's there)
  const placed = bot.blockAt(spot.foot)
  return bot.isABed(placed) ? placed : null
}

/** Where to put a bed near the portal: { stand, foot, head }, three in a row of open floor, or null. */
export function bedSpot (bot, middle) {
  const open = (p) => bot.blockAt(p)?.boundingBox === 'empty' && !/water|lava|portal/.test(bot.blockAt(p).name)
  const floor = (p) => open(p) && open(p.offset(0, 1, 0)) && bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block'
  const deep = (p) => open(p) && [1, 2, 3].every((down) => open(p.offset(0, -down, 0)) || /lava/.test(bot.blockAt(p.offset(0, -down, 0))?.name))
  const sides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
  let best = null
  for (let dx = -BED_WITHIN; dx <= BED_WITHIN; dx++) {
    for (let dz = -BED_WITHIN; dz <= BED_WITHIN; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) < 4) continue
      for (let dy = -4; dy <= 2; dy++) {
        const stand = middle.offset(dx, dy, dz)
        const d = stand.distanceTo(middle)
        if ((best && d >= best.d) || !floor(stand) || sides.some((side) => deep(stand.plus(side)))) continue
        for (const side of sides) {
          const [foot, head] = [stand.plus(side), stand.plus(side.scaled(2))]
          const clear = [foot, head].every((p) => floor(p) && Math.max(Math.abs(p.x - middle.x), Math.abs(p.z - middle.z)) >= 4)
          if (clear) { best = { stand, foot, head, d }; break }
        }
      }
    }
  }
  return best
}

/**
 * Put our bed down by the portal and click it, so that dying in the End
 * brings us back here instead of to the other side of the world. It stays there.
 */
export async function setRespawnHere (bot, middle, { signal, log = () => {}, say = log } = {}) {
  const placed = v(endState().bed)
  if (placed && placed.distanceTo(middle) < 24 && bot.isABed(bot.blockAt(placed))) return true
  const item = bot.inventory.items().find((i) => i.name.endsWith('_bed'))
  if (!item) {
    log("I have no bed to respawn at: if I die, it's a long way back")
    return false
  }
  const foot = (await placeBed(bot, item, middle, signal)) ?? (await placeNearby(bot, item.name, { twoLong: true, log }))
  await waitFor(bot, () => bot.isABed(bot.blockAt(foot.position)), 2000, signal)
  let set = false
  const heard = (text) => { if (/respawn point set/i.test(text)) set = true }
  bot.on('messagestr', heard)
  try {
    await go(bot, new goals.GoalNear(foot.position.x, foot.position.y, foot.position.z, 2), signal)
    for (let i = 0; i < 3 && !set; i++) {
      await bot.activateBlock(bot.blockAt(foot.position))
      await waitFor(bot, () => set || bot.isSleeping, 1000, signal)
      if (bot.isSleeping) await bot.wake().catch(() => {}) // (at night it lies down)
    }
  } finally {
    bot.off('messagestr', heard)
  }
  noteEnd({ bed: { x: foot.position.x, y: foot.position.y, z: foot.position.z } })
  if (set) say(`Set my respawn point by the End portal, at ${at(foot.position)}`)
  else log("Clicked my bed, but the game didn't say my respawn point changed")
  return set
}

/** Is the End portal here open? */
export const portalOpen = (bot) => bot.findBlock({ matching: bot.registry.blocksByName.end_portal.id, maxDistance: SEE_FRAMES }) !== null

/** Put an eye of ender in every empty block of the frame. Throws if we run short (and remembers how many are missing). */
export async function fillPortal (bot, middle, { signal, log = () => {}, say = log } = {}) {
  let missed = 0
  while (!portalOpen(bot)) {
    signal?.throwIfAborted()
    const empty = emptyFrames(bot).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
    noteEnd({ empty: empty.length })
    if (empty.length === 0) {
      if (await waitFor(bot, () => portalOpen(bot), 3000, signal)) break
      throw new Error("The End portal's frame is full, but it didn't open")
    }
    const eyes = countItem(bot, EYE)
    if (eyes === 0) throw new Error(`I need ${empty.length} more eyes of ender to open the End portal`)
    // (The same one again and again gets us nowhere: the next, after a few misses.)
    const pos = empty[missed % empty.length]
    log(`Eye of ender in the frame at ${at(pos)} (${empty.length} to fill, ${eyes} eyes)`)
    if (await go(bot, new goals.GoalNear(pos.x, pos.y, pos.z, REACH), signal) || bot.entity.position.distanceTo(pos) < 4.5) {
      await bot.equip(bot.inventory.items().find((i) => i.name === EYE), 'hand')
      await bot.activateBlock(bot.blockAt(pos), new Vec3(0, 1, 0), new Vec3(0.5, 0.8, 0.5)).catch(() => {})
    }
    const filled = await waitFor(bot, () => bot.blockAt(pos)?.getProperties().eye === true || portalOpen(bot), 1500, signal)
    if (!filled && ++missed > 2 * FRAMES) throw new Error("I can't get the eyes of ender into the End portal's frame")
  }
  noteEnd({ open: true, empty: 0 })
  say('The End portal is open')
}

/** Step into the open End portal, and wait to arrive in the End. */
export async function enterEnd (bot, middle, { signal, log = () => {} } = {}) {
  if (bot.game.dimension === 'the_end') return
  if (!portalOpen(bot)) throw new Error("The End portal isn't open")
  // Up onto the frame, then a step forward and down into it. (To the
  // pathfinder the portal is a hole with lava under it.)
  const tops = frames(bot).filter((p) => p.x === middle.x || p.z === middle.z)
    .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
  let up = false
  for (const top of tops) if ((up = await go(bot, new goals.GoalBlock(top.x, top.y + 1, top.z), signal))) break
  if (!up) throw new Error("I couldn't get up onto the End portal's frame")
  log('Stepping into the End portal')
  await bot.lookAt(middle.offset(0.5, 1.5, 0.5), true)
  // (Sprinting: otherwise it sneaks beside a drop onto lava, and can't step off.)
  bot.setControlState('sprint', true)
  bot.setControlState('forward', true)
  try {
    if (!(await waitFor(bot, () => bot.game.dimension === 'the_end', ENTER_MS, signal))) throw new Error("The End portal didn't take me anywhere")
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('sprint', false)
  }
  await sleep(1000)
  await bot.waitForChunksToLoad?.()
  log(`Arrived in the End at ${at(bot.entity.position)}`)
}

/** The lot: find it, make it safe, open it. */
export async function openEndPortal (bot, opts = {}) {
  const middle = await goToPortalRoom(bot, opts)
  await breakSpawner(bot, middle, opts)
  await setRespawnHere(bot, middle, opts)
  await fillPortal(bot, middle, opts)
}

/** Into the End, by the portal we opened. */
export async function goToEnd (bot, opts = {}) {
  if (bot.game.dimension === 'the_end') return
  if (bot.game.dimension !== 'overworld') throw new Error('The End portal is in the overworld')
  const middle = await goToPortalRoom(bot, opts)
  await setRespawnHere(bot, middle, opts)
  if (!portalOpen(bot)) await fillPortal(bot, middle, opts)
  await enterEnd(bot, middle, opts)
}
