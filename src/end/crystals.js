// The End crystals: ten of them on obsidian pillars, healing the dragon until
// they're gone. Hit one and it blows up, hard.
//
//   with a bow        from the middle of the island: straight at the low ones,
//                     over the top onto the tall ones (their edge hides the
//                     crystal from below). One to three arrows each.
//   in a cage, or     build up beside the pillar and hit it from there, always
//   no arrows left    with something solid between us and the blast:
//     thin pillar       from just under its edge: the pillar, and one block on it
//     wide pillar       from on top, behind two blocks we put down first
//
// Behind a block an explosion does next to nothing. In the open, this close,
// it kills.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { bestShot, shoot, hasBow, arrowsLeft } from '../skills/bow.js'
import { journeyTo } from '../skills/journey.js'
import { stockUpBlocks, coverBlocks, placeAt } from '../skills/cover.js'
import { eat, bestFood } from '../skills/eat.js'
import { equipWeapon } from '../skills/weapons.js'
import { sleep, waitFor, at, across, whereTo } from '../util.js'
import { leaveBreath, bearBreath } from './breath.js'

const { goals } = pathfinderPkg
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
export const MIDDLE = new Vec3(0, 61, 0)
const NEAR_MIDDLE = 24 // blocks: from here every crystal is in sight
const OFF_THE_PILLARS = 60 // (they're 42 out)
const GOOD_CHANCE = 0.55 // good enough not to look for a better spot
const POOR_CHANCE = 0.2
const ARROWS_EACH = 8
const SPOT_STEP = 6
const SPOT_RADIUS = 24
const WALK_MS = 30_000
const CLIMB_MS = 90_000
const CLIMB_TRIES = 5
const LAST_BIT_MS = 6000
const THIN = 2 // a pillar this far out from its middle block: in reach from beside it
const BLOCKS_TO_SPARE = 8
const TO_FINISH = 4 // (once partway up: two for the wall, and two more)
const FIT_TO_CLIMB = 18
const HURT = 10 // health
const FIT_TO_SHOOT = 15
const HEAL_MS = 40_000

export const crystals = (bot) => Object.values(bot.entities ?? {}).filter((e) => e.name === 'end_crystal' && e.isValid !== false)

const solid = (bot, pos) => bot.blockAt(pos)?.boundingBox === 'block'

/** Destroy every crystal there is. */
export async function destroyCrystals (bot, { signal, log = () => {}, say = log } = {}) {
  if (bot.game.dimension !== 'the_end') throw new Error('The crystals are in the End')
  // (From the outer platform we come in on. Out at one of the pillars, carry on from there.)
  if (across(bot.entity.position, MIDDLE) > OFF_THE_PILLARS) await journeyTo(bot, MIDDLE, { what: 'the middle of the island', near: NEAR_MIDDLE, signal, log, say })
  const failed = new Map() // crystal id -> times
  const shotAt = new Map() // crystal id -> arrows
  let left = crystals(bot)
  if (left.length === 0) return
  for (; left.length > 0; left = crystals(bot)) {
    signal?.throwIfAborted()
    await leaveBreath(bot, { signal, log })
    if (bot.health < HURT) await heal(bot, FIT_TO_SHOOT, signal)
    const canShoot = hasBow(bot) && arrowsLeft(bot) > 0
    const target = canShoot ? await nextToShoot(bot, left.filter((c) => (shotAt.get(c.id) ?? 0) < ARROWS_EACH), { signal, log }) : null
    if (target) {
      shotAt.set(target.crystal.id, (shotAt.get(target.crystal.id) ?? 0) + 1)
      await shoot(bot, target.shot, { signal })
      if (await waitFor(bot, () => !target.crystal.isValid, target.shot.ticks * 50 + 600, signal)) say(`Shot a crystal (${crystals(bot).length} left)`)
      continue
    }
    // Lowest first: less of a climb, less of a fall.
    const climb = left.filter((c) => (failed.get(c.id) ?? 0) < 3).sort((a, b) => a.position.y - b.position.y)[0]
    if (!climb) throw new Error(`I can't get at the last ${left.length} crystal${left.length === 1 ? '' : 's'}`)
    try {
      await climbTo(bot, climb, { signal, log })
      if (!climb.isValid) say(`Blew up a crystal (${crystals(bot).length} left)`)
    } catch (err) {
      signal?.throwIfAborted()
      log(`Couldn't get to the crystal at ${at(climb.position)}: ${err.message}`)
    }
    if (climb.isValid) failed.set(climb.id, (failed.get(climb.id) ?? 0) + 1)
  }
  say('All the crystals are gone')
}

const shotFrom = (bot, feet, crystal) => bestShot(bot, feet, { position: crystal.position, width: 2, height: 2 })

// The crystal we're likeliest to hit from here; if that's not likely, from a better spot nearby.
async function nextToShoot (bot, targets, { signal, log }) {
  const best = () => targets.filter((c) => c.isValid).map((crystal) => ({ crystal, shot: shotFrom(bot, bot.entity.position, crystal) }))
    .filter(({ shot }) => shot).sort((a, b) => b.shot.chance - a.shot.chance)[0] ?? null
  const here = best()
  if (here?.shot.chance >= GOOD_CHANCE) return here
  let better = null
  for (const spot of standingSpots(bot)) {
    for (const crystal of targets) {
      const shot = shotFrom(bot, spot, crystal)
      if (shot && shot.chance > (better?.shot.chance ?? Math.max(here?.shot.chance ?? 0, POOR_CHANCE)) + 0.05) better = { spot, crystal, shot }
    }
    await sleep(0, signal) // (a lot to work out: let the game go on meanwhile)
  }
  if (better) {
    log(`A better shot at the crystal at ${at(better.crystal.position)} from ${at(better.spot)}`)
    await go(bot, new goals.GoalBlock(Math.floor(better.spot.x), Math.floor(better.spot.y), Math.floor(better.spot.z)), signal)
    return best()
  }
  return here?.shot.chance >= POOR_CHANCE ? here : null
}

/** Places to stand around the middle of the island. */
export function standingSpots (bot) {
  const spots = []
  for (let x = -SPOT_RADIUS; x <= SPOT_RADIUS; x += SPOT_STEP) {
    for (let z = -SPOT_RADIUS; z <= SPOT_RADIUS; z += SPOT_STEP) {
      if (Math.hypot(x, z) < 6 || Math.hypot(x, z) > SPOT_RADIUS) continue // (the portal's in the middle)
      const y = groundAt(bot, x, z)
      if (y !== null) spots.push(new Vec3(x + 0.5, y, z + 0.5))
    }
  }
  return spots
}

// The height to stand at in a column of the island, or null.
function groundAt (bot, x, z) {
  for (let y = 75; y > 45; y--) {
    if (solid(bot, new Vec3(x, y - 1, z))) return solid(bot, new Vec3(x, y, z)) || solid(bot, new Vec3(x, y + 1, z)) ? null : y
  }
  return null
}

/**
 * How far a crystal's pillar goes out from its middle block. (The crystal is
 * on a block of bedrock of its own, on top of the obsidian.)
 */
export function pillarRadius (bot, crystal) {
  const top = crystal.position.floored().offset(0, -2, 0)
  let r = 0
  while (r < 8 && SIDES.some((side) => bot.blockAt(top.plus(side.scaled(r + 1)))?.name === 'obsidian')) r++
  return r
}

/**
 * Where to hit it from, on each side: { base (on the ground), beside (as high
 * as we build), stand (where we go from there, on a wide pillar), wall (what
 * has to be solid between us and the crystal) }.
 */
export function perches (bot, crystal) {
  const middle = crystal.position.floored().offset(0, -1, 0) // on top of the obsidian
  const radius = pillarRadius(bot, crystal)
  return SIDES.map((side) => {
    const out = middle.plus(side.scaled(radius + 1))
    const ground = groundAt(bot, out.x, out.z)
    if (ground === null) return null
    const base = new Vec3(out.x, ground, out.z)
    // Our feet one below the top: the pillar hides our legs, one block the rest.
    if (radius <= THIN) return { base, beside: out.offset(0, -1, 0), stand: null, wall: [middle.plus(side.scaled(2))] }
    return {
      base,
      beside: out,
      stand: middle.plus(side.scaled(3)),
      wall: [0, 1].map((dy) => middle.plus(side.scaled(2)).offset(0, dy, 0))
    }
  }).filter(Boolean)
}

/** Build up to a crystal, put something solid in between, hit it, and come down again. */
export async function climbTo (bot, crystal, { signal, log = () => {} } = {}) {
  const me = bot.entity.position
  const all = perches(bot, crystal).sort((a, b) => across(a.base, me) - across(b.base, me))
  // (Partway up our tower already, after a fight or a meal: carry on from here.)
  let onTower = all.find((p) => across(p.base.offset(0.5, 0, 0.5), me) < 1.5 && me.y > p.base.y + 1)
  const perch = onTower ?? all[0]
  if (!perch) throw new Error("there's no way up")
  log(`Climbing to the crystal at ${at(crystal.position)}, ${whereTo(me, crystal.position)}`)
  // A fall from up there costs nearly all our health: go up with all of it.
  await heal(bot, FIT_TO_CLIMB, signal)
  const toBuild = (from) => Math.max(0, perch.beside.y - from)
  const need = toBuild(perch.base.y) + BLOCKS_TO_SPARE
  // Short of blocks, and up on a tower (this one, or one by another pillar):
  // down first. That gives us the tower's blocks back, and there's nothing to
  // dig up there. (One block short, it stood on its tower saying so for ever.)
  if (coverBlocks(bot) < (onTower ? toBuild(Math.floor(me.y)) + TO_FINISH : need)) {
    onTower = null
    await go(bot, new goals.GoalNear(perch.base.x, perch.base.y, perch.base.z, 2), signal, CLIMB_MS)
    if (coverBlocks(bot) < need) await stockUpBlocks(bot, need + BLOCKS_TO_SPARE, { signal, log })
  }
  if (!onTower && coverBlocks(bot) < need) throw new Error(`I have too few blocks to build up there (${coverBlocks(bot)} of ${need})`)
  if (!onTower) await go(bot, new goals.GoalNear(perch.base.x, perch.base.y, perch.base.z, 1), signal)
  try {
    // (Working out the way up can take too long. From further up it's shorter: carry on from there.)
    for (let tries = 0; !(await go(bot, blockGoal(perch.beside), signal, CLIMB_MS, log)); tries++) {
      if (tries === CLIMB_TRIES) throw new Error("I couldn't build up there")
    }
    // Up here there's no stepping out of the dragon's breath, and a few more
    // seconds do it. (It backed off and started over, for ever.)
    if (bot.health > HURT) bearBreath(bot, LAST_BIT_MS)
    if (perch.stand) {
      if (!(await go(bot, blockGoal(perch.stand), signal))) throw new Error("I couldn't get onto the pillar")
    }
    for (const pos of perch.wall) if (!solid(bot, pos)) await placeAt(bot, pos, signal)
    if (!perch.wall.every((pos) => solid(bot, pos))) throw new Error("I couldn't put a wall between me and it")
    await equipWeapon(bot)
    for (let i = 0; i < 4 && crystal.isValid; i++) {
      signal?.throwIfAborted()
      await bot.lookAt(crystal.position.offset(0, 1, 0), true)
      bot.attack(crystal)
      await waitFor(bot, () => !crystal.isValid, 700, signal)
    }
    if (crystal.isValid) throw new Error("I couldn't hit it from there")
    log(`Hit the crystal from ${at(bot.entity.position)} (health ${Math.round(bot.health)})`)
  } finally {
    bearBreath(bot, 0)
    // Down again: digging away what we built, a block at a time, takes it back too.
    if (!signal?.aborted && bot.entity.position.y - perch.base.y > 3) await go(bot, new goals.GoalNear(perch.base.x, perch.base.y, perch.base.z, 2), signal, CLIMB_MS)
  }
}

const blockGoal = (pos) => new goals.GoalBlock(pos.x, pos.y, pos.z)

// Eat, and wait for our health to come back up to `health`.
async function heal (bot, health, signal) {
  const until = Date.now() + HEAL_MS
  while (bot.health < health && bestFood(bot) && Date.now() < until) {
    if (bot.food < 20) await eat(bot).catch(() => {})
    await leaveBreath(bot, { signal })
    await sleep(500, signal)
  }
}

async function go (bot, goal, signal, maxMs = WALK_MS, log = () => {}) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), maxMs)
  try {
    await bot.pathfinder.goto(goal)
    return true
  } catch (err) {
    signal?.throwIfAborted()
    log(`Got to ${at(bot.entity.position)}, not (${goal.x}, ${goal.y}, ${goal.z}): ${err.message}`)
    return false
  } finally {
    clearTimeout(timer)
  }
}
