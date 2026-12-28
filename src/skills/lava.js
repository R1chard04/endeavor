// What counts as touching lava.
//
// The game sets you alight for 15 seconds (about 15 health) if any part of you
// so much as brushes it. Our own physics only notices once we're 0.1 blocks
// in: leaning out to bridge, the bot had its side 0.05 into a sheet of
// flowing lava, noticed nothing, and burned to death.

import { Vec3 } from 'vec3'

const HALF_WIDTH = 0.299 // from our middle to our side
const HEIGHT = 1.8

/** Is any part of us in lava, standing at `pos`? */
export function touchesLava (bot, pos = bot.entity.position) {
  const xs = new Set([pos.x - HALF_WIDTH, pos.x + HALF_WIDTH].map(Math.floor))
  const zs = new Set([pos.z - HALF_WIDTH, pos.z + HALF_WIDTH].map(Math.floor))
  for (let y = Math.floor(pos.y); y <= Math.floor(pos.y + HEIGHT); y++) {
    for (const x of xs) {
      for (const z of zs) {
        const block = bot.blockAt(new Vec3(x, y, z))
        if (block?.name === 'lava' && pos.y < y + heightOf(block, bot.blockAt(new Vec3(x, y + 1, z)))) return true
      }
    }
  }
  return false
}

const PORTAL_ABOVE = 4 // blocks: how far we fall, by our own reckoning, before we hear that we're elsewhere

/**
 * Dropping through an End portal? There's a pool of lava under it, but we
 * never get there: the portal has taken us already, and we just haven't
 * heard yet.
 */
export function throughEndPortal (bot) {
  const feet = bot.entity.position.floored()
  for (let up = 0; up <= PORTAL_ABOVE; up++) if (bot.blockAt(feet.offset(0, up, 0))?.name === 'end_portal') return true
  return false
}

// How far up its block the lava comes: all the way with lava above it, less for each step it has flowed.
function heightOf (block, above) {
  if (above?.name === 'lava') return 1
  const level = Number(block.getProperties?.().level ?? 0)
  return (level >= 8 ? 8 : 8 - level) / 9
}

// --- Lava on its way -------------------------------------------------------
//
// In the Nether, springs in the rock start to flow when we first come near,
// 7 blocks far and 2 a second. We walk twice as fast, but the bot used to
// stop and think about a new route until the lava had reached it, and then
// ran downhill, the way the lava was going. So: work out where the lava can
// get to, and go to the nearest place it can't.

const LOOK = 13 // blocks around us
const LOOK_UP = 8
const LOOK_DOWN = 6
const MAX_COST = 26 // of a way out, about in steps
const THROUGH_LAVA_COST = 6 // a step in lava: slow, and it hurts
const PAST_LAVA_COST = 3
const MAX_STEP_DOWN = 3
const STEP_LIMIT_MS = 1500
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
const HOT = new Set(['fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire'])

const key = (x, y, z) => `${x},${y},${z}`

/** How far lava flows along a floor from this block of it. */
function reachOf (bot, block) {
  const level = Number(block.getProperties?.().level ?? 0)
  const from = level >= 8 ? 0 : level // falling lava spreads again where it lands
  return bot.game?.dimension === 'the_nether' ? 7 - from : Math.max(0, 3 - Math.ceil(from / 2))
}

/** Every block the lava near us is in, or could flow to: a Set of "x,y,z". */
export function lavaReach (bot, around = bot.entity.position, blockAt = (x, y, z) => bot.blockAt(new Vec3(x, y, z))) {
  const c = around.floored()
  const reached = new Map() // -> how much further it goes from there
  const queue = []
  const open = (b) => b?.boundingBox === 'empty' && b.name !== 'water'
  const flow = (x, y, z, left) => {
    if (Math.abs(x - c.x) > LOOK || Math.abs(z - c.z) > LOOK || y < c.y - LOOK_DOWN) return
    const k = key(x, y, z)
    if ((reached.get(k) ?? -1) >= left) return
    reached.set(k, left)
    queue.push([x, y, z, left])
  }
  for (let x = c.x - LOOK; x <= c.x + LOOK; x++) {
    for (let z = c.z - LOOK; z <= c.z + LOOK; z++) {
      for (let y = c.y - LOOK_DOWN; y <= c.y + LOOK_UP; y++) {
        const block = blockAt(x, y, z)
        if (block?.name === 'lava') flow(x, y, z, reachOf(bot, block))
      }
    }
  }
  const furthest = bot.game?.dimension === 'the_nether' ? 7 : 3
  for (let i = 0; i < queue.length; i++) {
    const [x, y, z, left] = queue[i]
    const below = blockAt(x, y - 1, z)
    if (open(below)) {
      if (below.name !== 'lava') flow(x, y - 1, z, furthest)
      if (left < furthest) continue // down a hole, rather than on past it
    }
    if (left > 0) for (const [dx, dz] of SIDES) if (open(blockAt(x + dx, y, z + dz))) flow(x + dx, y, z + dz, left - 1)
  }
  return new Set(reached.keys())
}

/**
 * The quickest way on foot to somewhere the lava can't get to: a list of
 * places to stand, from here on (just this one if it's fine already), or
 * null. Goes through lava only if we're in it already.
 */
export function wayOut (bot) {
  const seen = new Map()
  const blockAt = (x, y, z) => {
    const k = key(x, y, z)
    if (!seen.has(k)) seen.set(k, bot.blockAt(new Vec3(x, y, z)))
    return seen.get(k)
  }
  const danger = lavaReach(bot, bot.entity.position, blockAt)
  const inIt = touchesLava(bot)
  const lava = (x, y, z) => blockAt(x, y, z)?.name === 'lava'
  const clear = (x, y, z) => blockAt(x, y, z)?.boundingBox === 'empty' && !HOT.has(blockAt(x, y, z).name) && (inIt || !lava(x, y, z))
  const standable = (x, y, z) => blockAt(x, y - 1, z)?.boundingBox === 'block' && !HOT.has(blockAt(x, y - 1, z).name) && clear(x, y, z) && clear(x, y + 1, z)
  const safe = (x, y, z) => !danger.has(key(x, y, z)) && !danger.has(key(x, y + 1, z))
  const from = bot.entity.position.floored()
  const best = new Map([[key(from.x, from.y, from.z), 0]])
  const open = [{ x: from.x, y: from.y, z: from.z, cost: 0, before: null }]
  let nextBest = null // safe, but with the lava coming to right beside it
  while (open.length > 0) {
    let least = 0
    for (let i = 1; i < open.length; i++) if (open[i].cost < open[least].cost) least = i
    const [at] = open.splice(least, 1)
    if (at.cost > MAX_COST) break
    if (at.cost > best.get(key(at.x, at.y, at.z))) continue
    if (safe(at.x, at.y, at.z)) {
      if (SIDES.every(([dx, dz]) => safe(at.x + dx, at.y, at.z + dz))) return steps(at)
      nextBest ??= at
      if (at.cost > nextBest.cost + 3) break
    }
    const go = (x, y, z, cost) => {
      if (lava(x, y, z)) cost += THROUGH_LAVA_COST
      else if (SIDES.some(([dx, dz]) => lava(x + dx, y, z + dz))) cost += PAST_LAVA_COST
      const total = at.cost + cost
      if ((best.get(key(x, y, z)) ?? Infinity) <= total) return
      best.set(key(x, y, z), total)
      open.push({ x, y, z, cost: total, before: at })
    }
    for (const [dx, dz] of SIDES) {
      const [x, z] = [at.x + dx, at.z + dz]
      if (standable(x, at.y, z)) go(x, at.y, z, 1)
      else if (standable(x, at.y + 1, z) && clear(at.x, at.y + 2, at.z)) go(x, at.y + 1, z, 1.5)
      else if (clear(x, at.y, z) && clear(x, at.y + 1, z)) {
        for (let down = 1; down <= MAX_STEP_DOWN && clear(x, at.y - down, z); down++) {
          if (standable(x, at.y - down, z)) { go(x, at.y - down, z, 1 + down / 2); break }
        }
      }
    }
    for (const [dx, dz] of CORNERS) {
      const clean = (x, z) => standable(x, at.y, z) && !lava(x, at.y, z)
      if (clean(at.x + dx, at.z) && clean(at.x, at.z + dz) && standable(at.x + dx, at.y, at.z + dz)) go(at.x + dx, at.y, at.z + dz, 1.4)
    }
  }
  return nextBest && steps(nextBest)
}

function steps (end) {
  const list = []
  for (let at = end; at; at = at.before) list.unshift(new Vec3(at.x, at.y, at.z))
  return list
}

/** Could this new block of lava be on its way to us? (A quick guess: lavaComes knows.) */
export function mightCome (bot, block) {
  const feet = bot.entity.position.offset(0, 0.01, 0).floored()
  const { x, y, z } = block.position
  const across = Math.abs(x - feet.x) + Math.abs(z - feet.z)
  return y >= feet.y && y <= feet.y + 4 && across <= (y > feet.y ? 7 : reachOf(bot, block))
}

/** Can the lava around here flow to where we stand? */
export function lavaComes (bot) {
  const feet = bot.entity.position.offset(0, 0.01, 0).floored()
  const danger = lavaReach(bot, feet)
  return danger.has(key(feet.x, feet.y, feet.z)) || danger.has(key(feet.x, feet.y + 1, feet.z))
}

/** Walk a way out, without the pathfinder (it would stop to think). Resolves to true once at the end of it. */
export async function walkOut (bot, path, { signal, sleep }) {
  bot.pathfinder.setGoal(null)
  try {
    for (const step of path.slice(1)) {
      const middle = step.offset(0.5, 0, 0.5)
      const until = Date.now() + STEP_LIMIT_MS
      while (true) {
        signal?.throwIfAborted()
        const p = bot.entity.position
        if (Math.hypot(middle.x - p.x, middle.z - p.z) < 0.3 && Math.abs(p.y - step.y) < 1) break
        if (Date.now() > until) return false
        await bot.lookAt(middle.offset(0, 1.62, 0), true)
        bot.setControlState('forward', true)
        bot.setControlState('jump', step.y > p.y + 0.6 || touchesLava(bot))
        await sleep(50, signal)
      }
    }
    return true
  } finally {
    for (const k of ['forward', 'jump']) bot.setControlState(k, false)
  }
}
