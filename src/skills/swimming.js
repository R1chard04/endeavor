// Swimming. The pathfinder holds jump while it's swimming along a path, but
// lets go whenever it stops: between jobs, while fighting or eating, and
// every time it pauses to work out the next stretch of a path. Then the bot
// sinks to the bottom and starts to drown. Like a player holding space,
// keep it at the surface. (Climbing out onto the bank is in movement.js.)
//
// But only in water deep enough to need it. In shallow water (floor under
// us, head out) holding jump just hops us about with no grip, and a current
// carries us off: it pushed the bot about around lava lakes, and into a lava
// hole once.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { wouldFlood } from '../movement.js'

const { goals } = pathfinderPkg

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
// How hard a current pushes, next to how hard the bot swims (0.014 / 0.02 in the game's physics).
const CURRENT_VS_SWIMMING = 0.7

/** Hold jump whenever the bot is in water over its head, or with nothing to stand on. */
export function keepAfloat (bot) {
  let floating = false
  bot.on('physicsTick', () => {
    const shouldFloat = Boolean(bot.entity?.isInWater) && !bot.isSleeping && deepWater(bot)
    if (shouldFloat) {
      floating = true
      bot.setControlState('jump', true)
    } else if (floating) {
      // Let go only of the jump we pressed, once we're out of the water or the pathfinder takes over.
      floating = false
      if (!bot.pathfinder.isMoving()) bot.setControlState('jump', false)
    }
  })
}

/** Is this entity entirely under water (its head included)? */
export function isSubmerged (bot, entity) {
  const head = entity.position.offset(0, (entity.height ?? 1.8) * 0.9, 0)
  return bot.blockAt(head)?.name === 'water'
}

// Floating at the surface, the bot can still hit things about this far below it.
const REACH_BELOW_SURFACE = 2.5

/** Can the bot get at this mob, or is it out of reach under the water? */
export function reachableInWater (bot, entity) {
  return !(isSubmerged(bot, entity) && entity.position.y < bot.entity.position.y - REACH_BELOW_SURFACE)
}

/** Water we'd sink in: over our head, or nothing solid under our feet. */
export function deepWater (bot) {
  const feet = bot.entity.position.floored()
  const water = (dy) => isWaterBlock(bot.blockAt(feet.offset(0, dy, 0)))
  return water(1) || (water(0) && bot.blockAt(feet.offset(0, -1, 0))?.boundingBox !== 'block')
}

const isWaterBlock = (b) => b?.name === 'water' || b?.name === 'bubble_column' || b?.getProperties?.().waterlogged === true

// How high the water stands in a block: full for still water and water
// falling from above, less for each step it has flowed.
function waterHeight (block) {
  const level = Number(block.getProperties?.().level ?? 0)
  if (level === 0) return 8 / 9
  if (level >= 8) return 1
  return (8 - level) / 9
}

/**
 * Which way the water at `pos` flows, as a horizontal vector of length 1
 * (or 0, still). Like the game works it out: from higher water toward lower
 * water, or open space.
 */
export function waterFlow (bot, pos) {
  const here = bot.blockAt(pos)
  if (here?.name !== 'water') return new Vec3(0, 0, 0)
  const height = waterHeight(here)
  let x = 0
  let z = 0
  for (const [dx, dz] of SIDES) {
    const side = bot.blockAt(pos.offset(dx, 0, dz))
    if (!side) continue
    let sideHeight
    if (side.name === 'water') sideHeight = waterHeight(side)
    else if (side.boundingBox === 'empty') sideHeight = 0 // it runs off into open space
    else continue
    x += dx * (height - sideHeight)
    z += dz * (height - sideHeight)
  }
  const length = Math.hypot(x, z)
  return length < 0.01 ? new Vec3(0, 0, 0) : new Vec3(x / length, 0, z / length)
}

/**
 * Aim a little upstream when walking or swimming through a current, so it
 * carries us onto our route instead of off it. The pathfinder looks straight
 * at the next step of its route, every tick; a current pushes about 70% as
 * hard as the bot swims, so it drifted sideways, overshot, and turned back.
 * Only the pathfinder's own looks are adjusted (ours use force).
 */
export function steerAgainstCurrents (bot) {
  const look = bot.look.bind(bot)
  bot.look = (yaw, pitch, force) => {
    if (!force && bot.entity?.isInWater && bot.pathfinder?.isMoving()) yaw = upstreamYaw(yaw, waterFlow(bot, bot.entity.position.floored()))
    return look(yaw, pitch, force)
  }
}

/** The heading to steer so that, with the current added, we go the way of `yaw`. */
export function upstreamYaw (yaw, flow) {
  if (flow.x === 0 && flow.z === 0) return yaw
  // Mineflayer's yaw: facing (-sin yaw, -cos yaw).
  const x = -Math.sin(yaw) - flow.x * CURRENT_VS_SWIMMING
  const z = -Math.cos(yaw) - flow.z * CURRENT_VS_SWIMMING
  return Math.atan2(-x, -z)
}

const MOVES = ['forward', 'back', 'left', 'right']
const DEAD_ZONE = 0.15 // blocks

/**
 * Standing still in a current (digging, crafting, between steps), keep our
 * place: it used to carry the bot six blocks downstream in a few seconds.
 * Remember where we stood and walk back there, leaning into the current.
 * Only while nothing else is moving us: the pathfinder, or anything holding
 * a movement key. The keys go by where we look, so we can keep looking at
 * whatever we're working on.
 */
export function holdAgainstCurrents (bot) {
  let anchor = null
  let pressed = []
  const press = (keys) => {
    for (const key of pressed) if (!keys.includes(key)) bot.setControlState(key, false)
    for (const key of keys) if (!pressed.includes(key)) bot.setControlState(key, true)
    pressed = keys
  }
  bot.on('physicsTick', () => {
    const entity = bot.entity
    const someoneElse = bot.pathfinder?.isMoving() || MOVES.some((key) => bot.controlState?.[key] && !pressed.includes(key))
    const flow = entity?.isInWater && !someoneElse ? waterFlow(bot, entity.position.floored()) : null
    if (!flow || (flow.x === 0 && flow.z === 0)) {
      if (pressed.length) press([])
      anchor = null
      return
    }
    anchor ??= entity.position.clone()
    const want = { x: anchor.x - entity.position.x - flow.x * 0.5, z: anchor.z - entity.position.z - flow.z * 0.5 }
    press(keysToward(entity.yaw, want))
  })
}

/** Which movement keys take us along `want` (x, z), facing `yaw`. */
export function keysToward (yaw, want) {
  const ahead = want.x * -Math.sin(yaw) + want.z * -Math.cos(yaw)
  const right = want.x * Math.cos(yaw) + want.z * -Math.sin(yaw)
  const keys = []
  if (ahead > DEAD_ZONE) keys.push('forward')
  else if (ahead < -DEAD_ZONE) keys.push('back')
  if (right > DEAD_ZONE) keys.push('right')
  else if (right < -DEAD_ZONE) keys.push('left')
  return keys
}

const REACH = 4.5
const BUILDING_BLOCKS = ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'stone', 'netherrack']

/**
 * Stuck in a current (the pathfinder gave up on a step, in flowing water):
 * stop the water, as a player would. Scoop up its source with an empty
 * bucket, or put a block on it, if it's within reach upstream. (Pushed back
 * by water flowing against it, the bot stood there until someone blocked
 * the water off for it.)
 */
export function stopCurrentsWhenStuck (bot, { log = () => {} } = {}) {
  let busy = false
  bot.on('path_reset', async (reason) => {
    if (reason !== 'stuck' || busy || !bot.entity?.isInWater) return
    const feet = bot.entity.position.floored()
    const flow = waterFlow(bot, feet)
    if (flow.x === 0 && flow.z === 0) return
    const source = upstreamSource(bot, flow)
    if (!source) return
    busy = true
    try {
      const bucket = bot.inventory.items().find((i) => i.name === 'bucket')
      const block = bot.inventory.items().find((i) => BUILDING_BLOCKS.includes(i.name))
      if (bucket) {
        await bot.equip(bucket, 'hand')
        await bot.lookAt(source.offset(0.5, 0.5, 0.5), true)
        bot.activateItem()
        log(`Stuck against a current: scooped up its water at ${source}`)
      } else if (block) {
        const against = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
          .map(([dx, dy, dz]) => bot.blockAt(source.offset(dx, dy, dz))).find((b) => b?.boundingBox === 'block')
        if (!against) return
        await bot.equip(block, 'hand')
        await bot.placeBlock(against, source.minus(against.position)).catch(() => {})
        log(`Stuck against a current: blocked its water off at ${source}`)
      }
    } catch {} finally {
      busy = false
    }
  })
}

/** Still water within reach, up the current from us: where the water pushing us comes from. */
export function upstreamSource (bot, flow) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const feet = bot.entity.position.floored()
  let best = null
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      if (dx * flow.x + dz * flow.z >= 0) continue // not upstream
      for (let dy = -1; dy <= 2; dy++) {
        const pos = feet.offset(dx, dy, dz)
        const block = bot.blockAt(pos)
        if (block?.name !== 'water' || Number(block.getProperties?.().level ?? 0) !== 0) continue
        const distance = pos.offset(0.5, 0.5, 0.5).distanceTo(eye)
        if (distance <= REACH && (!best || distance < best.distance)) best = { pos, distance }
      }
    }
  }
  return best?.pos ?? null
}

const LAND_RANGE = 32 // blocks to look for dry land
const LAND_CHOICES = 8 // the pathfinder takes whichever of these it gets to soonest

/** Swim to the nearest dry land and stand on it. Throws if there's none in sight. */
export async function getAshore (bot, { signal, log = () => {} } = {}) {
  if (!inOrOnWater(bot)) return
  const spots = dryLand(bot)
  if (!spots.length) throw new Error("I'm in the water, with no land in sight")
  log(`Getting out of the water, to ${spots[0]}`)
  await bot.pathfinder.goto(new goals.GoalCompositeAny(spots.map((p) => new goals.GoalBlock(p.x, p.y, p.z))))
  signal?.throwIfAborted()
}

const DIG_OUT_MS = 60_000 // (digging while floating is 5 to 25 times slower)

/**
 * Floating with no way out: a flooded hole or tunnel too low to climb out of.
 * The pathfinder won't dig while it's swimming, so dig a ledge into the bank
 * beside us, with room to climb onto it (never into other water: that flooded
 * the hole, and drowned it). Resolves to true if there's one now.
 */
export async function digOut (bot, { signal, log = () => {} } = {}) {
  if (!inOrOnWater(bot) || !deepWater(bot)) return false
  const p = bot.entity.position.floored()
  const feet = isWaterBlock(bot.blockAt(p)) ? p : p.offset(0, -1, 0)
  const solid = (pos) => bot.blockAt(pos)?.boundingBox === 'block'
  const { movements } = bot.pathfinder
  const ledges = SIDES.map(([dx, dz]) => {
    const inWay = [feet.offset(0, 2, 0), feet.offset(dx, 1, dz), feet.offset(dx, 2, dz)].filter(solid)
    return { bank: feet.offset(dx, 0, dz), inWay }
  }).filter(({ bank, inWay }) => solid(bank) && inWay.length > 0 && inWay.every((pos) => movements.safeToBreak(bot.blockAt(pos)) && !wouldFlood(bot, pos)))
  const ledge = ledges.sort((a, b) => a.inWay.length - b.inWay.length)[0]
  if (!ledge) return false
  log(`No way out of the water at ${feet}: digging a ledge into the bank`)
  const until = Date.now() + DIG_OUT_MS
  for (const pos of ledge.inWay) {
    signal?.throwIfAborted()
    if (Date.now() > until) return false
    const block = bot.blockAt(pos)
    const tool = bot.pathfinder.bestHarvestTool(block)
    if (tool) await bot.equip(tool, 'hand')
    await bot.dig(block, true)
  }
  return true
}

/** In the water, or at the top of a bob, just clear of it (for a moment that doesn't count as in it). */
export function inOrOnWater (bot) {
  if (bot.entity.isInWater) return true
  const p = bot.entity.position
  return !bot.entity.onGround && [0.1, 1].some((down) => isWaterBlock(bot.blockAt(p.offset(0, -down, 0).floored())))
}

/** The nearest places to stand on dry land, nearest first. */
export function dryLand (bot, { range = LAND_RANGE, count = LAND_CHOICES } = {}) {
  const from = bot.entity.position.floored()
  const open = (b) => b?.boundingBox === 'empty' && !isWaterBlock(b) && b.name !== 'lava'
  const found = []
  // Ring by ring outward, so it can stop early.
  for (let r = 1; r <= range && found.length < count; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz += Math.abs(dx) === r ? 1 : 2 * r) {
        for (let dy = -2; dy <= 5; dy++) {
          const p = from.offset(dx, dy, dz)
          const ground = bot.blockAt(p.offset(0, -1, 0))
          if (ground?.boundingBox !== 'block' || ground.name === 'magma_block' || ground.name === 'cactus') continue
          if (open(bot.blockAt(p)) && open(bot.blockAt(p.offset(0, 1, 0)))) found.push(p)
        }
      }
    }
  }
  return found.sort((a, b) => a.distanceTo(from) - b.distanceTo(from)).slice(0, count)
}
