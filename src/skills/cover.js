// Taking cover: wall ourselves in with blocks (four sides, two high, and a
// roof), heal up, then break back out. Against blazes running away doesn't
// work: they keep shooting at our back (where the shield can't cover), and
// in the Nether there's no water to put the fire out. Blazes can't break
// blocks or get in, and their fireballs don't go through.

import { watch } from './gaze.js'
import { Vec3 } from 'vec3'
import pathfinderPkg from 'mineflayer-pathfinder'
import { BLOCKS, coverBlocks } from './blocks.js'
import { centerOn } from './night.js'
import { eat, bestFood } from './eat.js'
import { reachTo, holdingShield } from './combat.js'
import { equipWeapon, swingWait } from './weapons.js'
import { isThreat, isDying } from './mobs.js'
import { sleep } from '../util.js'

export { coverBlocks, canTakeCover, COVER_BLOCKS } from './blocks.js'

const { goals } = pathfinderPkg
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
const AROUND = [new Vec3(0, -1, 0), ...SIDES, new Vec3(0, 1, 0)]
const HEALED = 18
const INTRUDER_REACH = 2.9
const SWING_EVERY_MS = 650
const FIGHT_OFF_MS = 5000 // a blaze takes four hits
const MAX_MS = 90_000
const STOCK_UP_MS = 30_000
const RECLAIM_IF_CLEAR = 8 // blocks: take the box back down if nothing hostile is this close

const solid = (bot, pos) => bot.blockAt(pos)?.boundingBox === 'block'

/**
 * Short of blocks to build with: dig netherrack close by (the Nether is made
 * of it) until we have `want`, or have tried for a while.
 */
export async function stockUpBlocks (bot, want, { signal, log = () => {}, timeLimit = STOCK_UP_MS } = {}) {
  const have = coverBlocks(bot)
  want = Math.ceil(want)
  if (have >= want) return
  const id = bot.registry.blocksByName[bot.game?.dimension === 'the_end' ? 'end_stone' : 'netherrack']?.id
  // Never the ground from under us, unless there's plenty more below it: on a
  // ledge over the lava sea, it dug away the ledge, and died in the lava.
  const feet = bot.entity.position.y
  const deep = ({ position: p }) => [1, 2, 3, 4].every((dy) => bot.blockAt(p.offset(0, -dy, 0))?.boundingBox === 'block')
  const safe = (block) => block && bot.pathfinder.movements?.safeToBreak?.(block) !== false && (block.position.y >= feet || deep(block))
  const blocks = bot.findBlocks({ matching: id, maxDistance: want - have > 48 ? 14 : 10, count: (want - have) * 4 })
    .map((pos) => bot.blockAt(pos)).filter(safe).slice(0, want - have)
  if (blocks.length === 0) return
  log(`Short of blocks (${have}): digging ${blocks.length} ${blocks[0].name ?? 'more'}`)
  let timer
  const timeUp = new Promise((resolve) => { timer = setTimeout(() => resolve('time up'), timeLimit) })
  try {
    if ((await Promise.race([bot.collectBlock.collect(blocks, { ignoreNoPath: true }), timeUp])) === 'time up') {
      bot.collectBlock.targets?.clear()
      bot.pathfinder.stop()
    }
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Box ourselves in, eat and wait until healed (or `maxMs`), then break out.
 * @param opts.from - the mob we're hiding from: the wall toward it goes up first
 */
export async function takeCover (bot, { signal, log = () => {}, from = null, healTo = HEALED, maxMs = MAX_MS } = {}) {
  log(`Taking cover to heal (health ${Math.round(bot.health)})`)
  await fightOff(bot, signal)
  await awayFromFire(bot, signal)
  const box = await boxIn(bot, { signal, from })
  const until = Date.now() + maxMs
  while (bot.health < healTo && Date.now() < until) {
    signal?.throwIfAborted()
    // Something in a gap we couldn't fill (a blaze was in the way of the
    // block): hit it from in here. Waiting it out, the bot died in its box.
    if (inReach(bot)) {
      await fightOff(bot, signal)
      continue
    }
    // Now it's clear, block the gaps it left.
    if (gaps(bot, box.feet).length > 0) box.placed.push(...(await boxIn(bot, { signal, from, centered: true })).placed)
    // Health only comes back with a full-ish stomach; it heals fastest when full.
    if (bot.food < 20 && bestFood(bot)) await eat(bot).catch(() => {})
    await sleep(500, signal)
  }
  log(`Healed to ${Math.round(bot.health)}: out of cover`)
  await breakOut(bot, box, { signal, from })
}

// Whatever's close enough for us to hit (and it us).
const inReach = (bot) => bot.nearestEntity?.((e) => e.isValid !== false && isThreat(bot, e) && !isDying(bot, e) && reachTo(bot, e) <= INTRUDER_REACH) ?? null

// Hit whatever's right at us until it's dead or gone, shield up between
// swings. Building with it there, the shield's down and we don't hit back: a
// blaze half a block off took the bot from 16 health to 0 that way.
async function fightOff (bot, signal, maxMs = FIGHT_OFF_MS) {
  if (!inReach(bot)) return
  const until = Date.now() + maxMs
  let lastSwing = 0
  let up = false
  try {
    for (let mob; (mob = inReach(bot)) && Date.now() < until;) {
      signal?.throwIfAborted()
      // (Low on an enderman: looked in the eyes, it teleports away and comes back.)
      await watch(bot, mob.position.offset(0, mob.height * (mob.name === 'enderman' ? 0.35 : 0.5), 0))
      await equipWeapon(bot) // (every time: it may just have worn out)
      if (Date.now() - lastSwing >= swingWait(bot, SWING_EVERY_MS)) {
        if (up) bot.deactivateItem() // can't swing with the shield up
        up = false
        bot.attack(mob)
        lastSwing = Date.now()
      } else if (holdingShield(bot) && !up) {
        bot.activateItem(true)
        up = true
      }
      await sleep(50, signal)
    }
  } finally {
    if (up) bot.deactivateItem()
  }
}

/**
 * Wall in the spot we're standing on. Resolves to { feet, placed } (the
 * blocks we put down). Gaps it can't fill (nothing to put a block against)
 * are left; some cover beats none.
 */
export async function boxIn (bot, { signal, from = null, centered = false, tries = 2 } = {}) {
  bot.pathfinder?.setGoal(null)
  bot.clearControlStates?.()
  const feet = bot.entity.position.floored()
  if (!centered) await centerOn(bot, feet, signal) // a block can't go where any of us sticks out
  const toward = (side) => (from ? from.position.minus(feet).dot(side) : 0)
  const sides = [...SIDES].sort((a, b) => toward(b) - toward(a))
  const placed = []
  const put = async (pos) => { if (await fill(bot, pos, signal)) placed.push(pos) }
  for (const side of sides) {
    // One got to us before the wall was up: it first. Knocked off the spot? Start again from here.
    if (tries > 0 && inReach(bot)) {
      await fightOff(bot, signal)
      if (!bot.entity.position.floored().equals(feet)) {
        const again = await boxIn(bot, { signal, from, tries: tries - 1 })
        return { feet: again.feet, placed: [...placed, ...again.placed] }
      }
    }
    for (const dy of [0, 1]) await put(feet.plus(side).offset(0, dy, 0))
  }
  const roof = feet.offset(0, 2, 0)
  if (!solid(bot, roof)) {
    // To hang it on: a block on top of a wall that's there (the first side
    // may have a gap, if a mob was in the way).
    const wall = sides.find((side) => solid(bot, feet.plus(side).offset(0, 1, 0))) ?? sides[0]
    if (!AROUND.some((d) => solid(bot, roof.plus(d)))) await put(feet.plus(wall).offset(0, 2, 0))
    await put(roof)
  }
  return { feet, placed }
}

const FLAMES = new Set(['fire', 'soul_fire'])
const fireAround = (bot, feet) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dz) =>
  [0, 1].some((dy) => FLAMES.has(bot.blockAt(feet.offset(dx, dy, dz))?.name))))

// Never wall ourselves in with flames: a blaze's fireballs light the ground,
// and boxed in by a fire the bot burned to death. Step a block or two clear.
async function awayFromFire (bot, signal) {
  const feet = bot.entity.position.floored()
  if (!fireAround(bot, feet)) return
  let best = null
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      const spot = feet.offset(dx, 0, dz)
      const standable = solid(bot, spot.offset(0, -1, 0)) && !solid(bot, spot) && !solid(bot, spot.offset(0, 1, 0))
      if (!standable || fireAround(bot, spot)) continue
      const d = Math.abs(dx) + Math.abs(dz)
      if (!best || d < best.d) best = { spot, d }
    }
  }
  if (!best || !bot.pathfinder?.goto) return
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), 3000)
  try {
    await bot.pathfinder.goto(new goals.GoalBlock(best.spot.x, best.spot.y, best.spot.z))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

// The open spots in the box around `feet` (walls and roof).
function gaps (bot, feet) {
  const spots = SIDES.flatMap((side) => [0, 1].map((dy) => feet.plus(side).offset(0, dy, 0)))
  spots.push(feet.offset(0, 2, 0))
  return spots.filter((pos) => !solid(bot, pos))
}

/** Dig out the two blocks of one wall we built (the one away from `from`), and step out. */
export async function breakOut (bot, { feet, placed }, { signal, from = null } = {}) {
  const ours = (pos) => placed.some((p) => p.equals(pos))
  const away = (side) => (from?.isValid ? -from.position.minus(feet).dot(side) : 0)
  const side = [...SIDES].sort((a, b) => away(b) - away(a)).find((s) => [0, 1].every((dy) => ours(feet.plus(s).offset(0, dy, 0)))) ??
    SIDES.find((s) => ours(feet.plus(s)))
  if (!side) return
  const dig = async (pos) => {
    signal?.throwIfAborted()
    const block = bot.blockAt(pos)
    if (!block || block.boundingBox !== 'block') return
    await bot.tool?.equipForBlock(block).catch(() => {})
    await bot.dig(block)
  }
  for (const dy of [1, 0]) await dig(feet.plus(side).offset(0, dy, 0))
  // And the rest of it, if nothing's about: blocks run out (three covers
  // used up 32, and the fourth time it had to run, and died).
  for (const pos of placed) {
    const hostile = bot.nearestEntity?.((e) => e.isValid !== false && isThreat(bot, e) && e.position.distanceTo(bot.entity.position) <= RECLAIM_IF_CLEAR)
    if (hostile) break
    await dig(pos)
  }
}

// Put a block at `pos` if it's open, against whatever solid block is next
// to it. With nothing next to it (a wall spot over the edge of a bridge),
// first a block under it, against the floor we stand on.
export const placeAt = (bot, pos, signal) => fill(bot, pos, signal)

async function fill (bot, pos, signal, depth = 0) {
  signal?.throwIfAborted()
  if (solid(bot, pos)) return false
  const against = AROUND.map((d) => ({ ref: bot.blockAt(pos.plus(d)), face: d.scaled(-1) })).find(({ ref }) => ref?.boundingBox === 'block')
  if (!against) {
    if (depth > 0 || !(await fill(bot, pos.offset(0, -1, 0), signal, depth + 1))) return false
    return fill(bot, pos, signal, depth + 1)
  }
  const item = BLOCKS.map((name) => bot.inventory.items().find((i) => i.name === name)).find(Boolean)
  if (!item) return false
  if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand')
  try {
    await bot.placeBlock(against.ref, against.face)
    return true
  } catch {
    return solid(bot, pos) // (it can time out waiting to hear the block's there when it is)
  }
}
