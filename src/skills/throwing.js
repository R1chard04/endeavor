// Throwing things away so that they stay away. An item can be picked up again
// two seconds after it's thrown, by just coming within a block or so of it,
// through walls too. In the open it lands four blocks off. In a shaft or a
// tunnel it hits the wall and drops at our feet: digging its way up to the
// surface, the bot threw away the same pile over and over, more each time.
//
// So work out first where it would land. If that isn't out of reach in any
// direction, dig a small pocket into the wall and throw it in there, or keep
// it until there's a better place.

import { watchThrown } from './drops.js'
import { meetsEyes } from './gaze.js'
import { wouldFlood } from '../movement.js'
import { sleep, waitFor, across } from '../util.js'

// How a thrown item flies (blocks and ticks, from the game's own rules).
const FROM = 1.32 // blocks above our feet: just under our eyes
const SPEED = 0.3
const LIFT = 0.1 // it goes up a bit more than we aim...
// ...give or take: no two throws go quite the same. [lift, speed], the usual one first.
const VARIES = [[0, 0], ...[-0.1, -0.05, 0.05, 0.1, 0].flatMap((lift) => [[lift, -0.02], [lift, 0]])]
const GRAVITY = 0.04
const DRAG = 0.98
const SLIDE = 0.588 // on the ground
const HALF_WIDTH = 0.125
const HEIGHT = 0.25
const MAX_TICKS = 80

const PICKED_UP_WITHIN = 1.425 // blocks to the side, from our middle to the item's
const CLEAR = PICKED_UP_WITHIN + 0.35 // we never stand quite still, and it never lands quite the same
const FAR_BELOW = 3 // down a hole: out of reach too
const FAR_ENOUGH = 4 // blocks: further makes no difference
const DIRECTIONS = 16
const PITCHES = [0.6, 0.45, 0.3, 0.2, 0.1, -0.1, -0.5, -0.9] // radians, up is positive (0.2 is the one that always makes it into a pocket)
const AHEAD = Math.PI / 3 // this much to either side of where we're going
const GOING_SOMEWHERE = 2 // blocks across: else it's (about) straight up or down
const TURN_MS = 100 // two ticks
const TO_SHOW_UP_MS = 500

const CARDINALS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const POCKET = [1, 2] // blocks into the wall, at head height
const DROPS_COME_MS = 550 // what we dug gets picked up half a second later: throw that in too
// Only natural rock: never a hole in somebody's wall.
const ROCK = new Set([
  'stone', 'deepslate', 'tuff', 'granite', 'diorite', 'andesite', 'calcite', 'dripstone_block', 'dirt', 'coarse_dirt', 'grass_block',
  'clay', 'sandstone', 'red_sandstone', 'moss_block', 'netherrack', 'basalt', 'smooth_basalt', 'blackstone', 'soul_soil', 'end_stone'
])

const direction = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) })
const yawTo = (dx, dz) => Math.atan2(-dx, -dz)
const apart = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

/**
 * Where something thrown that way ends up: { x, y, z }, with `burned` if it
 * goes into lava. `look(x, y, z)` says what's in a block: 'open', 'solid',
 * 'lava' or 'water'. `varies`: [more lift, more speed] than usual.
 */
export function landing (look, feet, yaw, pitch, varies = VARIES[0]) {
  const [lift, faster] = varies
  const way = direction(yaw)
  let { x, z } = feet
  let y = feet.y + FROM
  let vx = way.x * Math.cos(pitch) * (SPEED + faster)
  let vz = way.z * Math.cos(pitch) * (SPEED + faster)
  let vy = Math.sin(pitch) * SPEED + LIFT + lift
  const fits = (px, py, pz) => {
    for (const bx of new Set([Math.floor(px - HALF_WIDTH), Math.floor(px + HALF_WIDTH)])) {
      for (const by of new Set([Math.floor(py + 1e-6), Math.floor(py + HEIGHT)])) {
        for (const bz of new Set([Math.floor(pz - HALF_WIDTH), Math.floor(pz + HALF_WIDTH)])) {
          if (look(bx, by, bz) === 'solid') return false
        }
      }
    }
    return true
  }
  for (let tick = 0; tick < MAX_TICKS; tick++) {
    vy -= GRAVITY
    let landed = false
    if (fits(x, y + vy, z)) y += vy
    else {
      if (vy < 0) {
        landed = true
        y = Math.min(y, Math.floor(y + vy + 1e-6) + 1) // on top of what's under it
      }
      vy = 0
    }
    if (fits(x + vx, y, z)) x += vx
    else vx = 0
    if (fits(x, y, z + vz)) z += vz
    else vz = 0
    const inside = look(Math.floor(x), Math.floor(y + 1e-6), Math.floor(z))
    if (inside === 'lava') return { x, y, z, burned: true }
    if (inside === 'water') return { x, y, z }
    vx *= landed ? SLIDE : DRAG
    vz *= landed ? SLIDE : DRAG
    vy *= DRAG
    if (landed && Math.hypot(vx, vz) < 0.01) break
  }
  return { x, y, z }
}

// What's in a block, looked up once each. `dug`: blocks to pretend are gone.
function lookAround (bot, dug = []) {
  const seen = new Map(dug.map((p) => [`${p.x},${p.y},${p.z}`, 'open']))
  const at = bot.entity.position.floored()
  return (x, y, z) => {
    const key = `${x},${y},${z}`
    let what = seen.get(key)
    if (what === undefined) {
      const block = bot.blockAt(at.offset(x - at.x, y - at.y, z - at.z))
      what = !block || block.boundingBox === 'block' ? 'solid' : block.name === 'lava' ? 'lava' : block.name === 'water' ? 'water' : 'open'
      seen.set(key, what)
    }
    return what
  }
}

// How far out of the way it lands, in blocks to the side: the nearest it might.
// (No need to know exactly, once that's `atMost`.)
function howFar (look, feet, yaw, pitch, atMost) {
  let far = FAR_ENOUGH
  for (const varies of VARIES) {
    const end = landing(look, feet, yaw, pitch, varies)
    if (end.burned || feet.y - end.y >= FAR_BELOW) continue
    far = Math.min(far, Math.max(Math.abs(end.x - feet.x), Math.abs(end.z - feet.z)))
    if (far <= atMost) break
  }
  return far
}

// The way we're going, unless that's (about) straight up or down.
function headingTo (bot, toward) {
  const from = bot.entity.position
  return toward && across(from, toward) > GOING_SOMEWHERE ? yawTo(toward.x - from.x, toward.z - from.z) : null
}

/**
 * The best way to throw something from here: { yaw, pitch, far }. The
 * furthest off, and rather behind us than not; never ahead, where we're going.
 * @param opts.toward - where we're going
 * @param opts.yaws - only look at these directions
 * @param opts.dug - blocks to pretend are gone
 */
export function bestThrow (bot, { toward, yaws, dug } = {}) {
  const feet = bot.entity.position
  const look = lookAround(bot, dug)
  const heading = headingTo(bot, toward)
  const behind = (heading ?? bot.entity.yaw) + Math.PI
  let best = null
  for (const yaw of yaws ?? Array.from({ length: DIRECTIONS }, (_, i) => behind + i * 2 * Math.PI / DIRECTIONS)) {
    if (heading !== null && apart(yaw, heading) < AHEAD) continue
    for (const pitch of PITCHES) {
      const nicer = 0.5 * Math.cos(apart(yaw, behind))
      const far = howFar(look, feet, yaw, pitch, (best?.score ?? 0) - nicer)
      const score = far + nicer
      if (best && score <= best.score) continue
      const way = direction(yaw)
      if (meetsEyes(bot, feet.offset(way.x * 5 * Math.cos(pitch), 1.62 + 5 * Math.sin(pitch), way.z * 5 * Math.cos(pitch)))) continue
      best = { yaw, pitch, far, score }
    }
  }
  return best
}

const isClear = (way) => way !== null && way.far >= CLEAR

/** Where to dig a pocket to throw things into, the least work first: { blocks, yaw }, or null. */
export function pocketFor (bot, { toward } = {}) {
  const feet = bot.entity.position.floored()
  const solid = (pos) => bot.blockAt(pos)?.boundingBox === 'block'
  const canDig = (pos) => {
    const block = bot.blockAt(pos)
    return ROCK.has(block.name) && bot.pathfinder.movements.safeToBreak(block) && !wouldFlood(bot, pos) &&
      (!block.harvestTools || bot.inventory.items().some((item) => block.harvestTools[item.type]))
  }
  const pockets = []
  for (const [dx, dz] of CARDINALS) {
    const cells = POCKET.map((n) => feet.offset(dx * n, 1, dz * n))
    const blocks = cells.filter(solid)
    if (blocks.length === 0 || !blocks.every(canDig)) continue
    const middle = cells.at(-1).offset(0.5, 0, 0.5)
    const yaw = yawTo(middle.x - bot.entity.position.x, middle.z - bot.entity.position.z)
    if (isClear(bestThrow(bot, { toward, yaws: [yaw], dug: blocks }))) pockets.push({ blocks, yaw })
  }
  // (Between equals, the one furthest round from where we're going.)
  const { x, z } = bot.entity.position
  const ahead = toward ? yawTo(toward.x - x, toward.z - z) : bot.entity.yaw
  return pockets.sort((a, b) => a.blocks.length - b.blocks.length || apart(b.yaw, ahead) - apart(a.yaw, ahead))[0] ?? null
}

async function digPocket (bot, { toward, signal }) {
  const pocket = pocketFor(bot, { toward })
  if (!pocket) return null
  for (const pos of pocket.blocks) {
    signal?.throwIfAborted()
    const block = bot.blockAt(pos)
    await bot.tool.equipForBlock(block)
    await bot.dig(block)
  }
  await sleep(DROPS_COME_MS, signal)
  return bestThrow(bot, { toward, yaws: [pocket.yaw] })
}

/**
 * Throw things away, to where we won't pick them up again. Resolves to how
 * many went: 0 if there's nowhere to throw them (they'd be back in our pockets
 * two seconds later).
 * @param {() => { name: string, count: number }[]} what - looked up at the last moment
 * @param opts.toward - where we're going: not that way
 * @param opts.dig - nowhere to throw it? Then dig a pocket for it
 * @param opts.force - it has to go, even if it may come back
 */
export async function throwAway (bot, what, { toward, dig = false, force = false, signal } = {}) {
  if (what().length === 0) return 0
  await waitFor(bot, () => bot.entity.onGround || bot.entity.isInWater, 1000, signal)
  let way = bot.entity.isInWater ? null : bestThrow(bot, { toward }) // (in water it floats along with us)
  if (!isClear(way) && dig && !bot.entity.isInWater) way = await digPocket(bot, { toward, signal }) ?? way
  if (!isClear(way) && !force) return 0
  way ??= { yaw: bot.entity.yaw + Math.PI, pitch: PITCHES[0] }

  await bot.look(way.yaw, way.pitch, true)
  // The server hears that we've turned a tick later. Thrown straight away,
  // the first stack went wherever we were looking before: at the wall we'd
  // just been digging, more often than not.
  await sleep(TURN_MS, signal)
  const items = what()
  const end = landing(lookAround(bot), bot.entity.position, way.yaw, way.pitch)
  const stopWatching = watchThrown(bot, items.map((i) => i.name), end.burned ? null : end)
  let thrown = 0
  try {
    for (const { name, count } of items) {
      await bot.toss(bot.registry.itemsByName[name].id, null, count)
      thrown += count
    }
  } finally {
    setTimeout(stopWatching, TO_SHOW_UP_MS).unref?.()
  }
  return thrown
}
