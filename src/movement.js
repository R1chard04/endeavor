// How the bot is allowed to move and dig, for the pathfinder.

import pathfinderPkg from 'mineflayer-pathfinder'
import Move from 'mineflayer-pathfinder/lib/move.js'
import { Vec3 } from 'vec3'
import { breathCost } from './end/breath.js'
import { junkWithinReach } from './skills/drops.js'

const { Movements } = pathfinderPkg
const SIDES = [[0, 1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]]
const CARDINALS = [{ x: -1, z: 0 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: 0, z: 1 }]
const BUILD_BY_SPAWNER_COST = 20 // (on top of PLACE_COST)
const PLACE_COST = 3 // a step costs 1; swimming one, 2
const CURRENT_COST = 3 // extra, for a step through flowing water
// (The pathfinder's maxDropDown counts down to the block it lands on, so a
// fall of n blocks is n + 1 to it: its default of 4 is a fall of 3.)
const MAX_DROP = 7 // a fall of 6 blocks, which costs 3 health
const SAFE_DROP = 3 // falls of up to 3 don't hurt
const HURTING_DROP_COST = 8 // extra per block of drop past that
const LOW_HEALTH_FOR_DROPS = 10
// Extra cost of a step right beside lava: some steps round it are worth it,
// but it can still cross a lava lake when that's the way.
const BESIDE_LAVA_COST = 4
const LAVA_AT_OUR_FEET_COST = 12 // flowing over the floor right next to us: brush it and we burn
const LANDING_BESIDE_LAVA_COST = 25 // coming down off a ledge, we land a bit off, still moving
const RISKY_WORK_COST = 60 // digging or building where that may well kill us: only if there's no other way at all
const FLOATING_FLOOR_COST = 10
const JUNK_COST = 6 // a step where we'd pick our own junk back up: go round it, if that isn't far
const LAVA_SEA_TOP = 34 // the Nether: this low there's lava about everywhere (the sea's surface is at 31)
const LOW_COST = 2
const LAVA_SEEN_MS = 1000
const DEEPEST_GRAVEL = 8

/**
 * Work out the whole route to `goal` without moving. (The pathfinder's own
 * goto walks along half-planned routes while it's still searching, so it can
 * end up somewhere it can't get on from, like the water under a player high
 * above it.) With `blocks`, pretend we carry that many building blocks, to
 * see how many a route takes. Resolves to the pathfinder's { status, path }.
 */
export async function planRoute (bot, goal, { blocks, signal, timeout } = {}) {
  const movements = bot.pathfinder.movements
  const options = { timeout, optimizePath: false }
  if (blocks !== undefined) options.startMove = startWith(bot, movements, blocks)
  let result
  for (const step of bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, options)) {
    result = step.result
    if (result.status !== 'partial') break
    signal?.throwIfAborted()
    await new Promise((resolve) => setImmediate(resolve)) // keep moving and answering the server meanwhile
  }
  return result
}

/** How many blocks a planned route puts down. */
export function blocksPlaced (path) {
  return path.reduce((n, move) => n + move.toPlace.filter((p) => !p.useOne).length, 0)
}

// The pathfinder's starting point (as it works it out), with `blocks` to build with.
function startWith (bot, movements, blocks) {
  const pos = bot.entity.position
  const feet = pos.floored()
  const b = bot.blockAt(feet)
  const onPartBlock = b && pos.y - feet.y > 0.001 && bot.entity.onGround && !movements.emptyBlocks.has(b.type)
  return new Move(feet.x, feet.y + (onPartBlock ? 1 : 0), feet.z, blocks, 0)
}

// Blocks the pathfinder may build with, to tower up or bridge a gap, most
// expendable first. Its default is dirt and cobblestone only, so a bot that
// had mined deep and carried only cobbled deepslate couldn't build at all.
export const SCAFFOLDING = [
  'dirt', 'coarse_dirt', 'netherrack', 'cobbled_deepslate', 'andesite', 'diorite', 'granite',
  'tuff', 'end_stone', 'cobblestone', 'blackstone', 'sandstone', 'stone', 'deepslate'
]

/**
 * Build near this spot only if there's no other way: a blaze spawner makes
 * more of them for as long as we're within range, and building takes time.
 */
export function noBuildingNear (bot, spot, radius) {
  if (bot.pathfinder?.movements) bot.pathfinder.movements.keepClear = { spot, radius }
}

/** The blaze spawner we're at (or within `margin` blocks of its range), or null. */
export function spawnerHere (bot, margin = 0) {
  return inSpawnerRange(bot, undefined, margin) ? bot.pathfinder.movements.keepClear.spot : null
}

/** Are we (or is `pos`) within range of the spawner we know of? */
export function inSpawnerRange (bot, pos = bot.entity.position, margin = 0) {
  const area = bot.pathfinder?.movements?.keepClear
  return Boolean(area) && bot.game.dimension === 'the_nether' && area.spot.distanceTo(pos) <= area.radius + margin
}

export function createMovements (bot) {
  const movements = new Movements(bot)
  movements.exclusionAreasPlace.push((block) => (block?.position && inSpawnerRange(bot, block.position) ? BUILD_BY_SPAWNER_COST : 0))
  movements.exclusionAreasStep.push(breathCost(bot))
  // Digging up from deep down (surface.js): not into an underground lake, nor
  // through water at all if there's another way. (It opened one up over its
  // head, was washed up under the roof of it, and drowned.)
  movements.keepDry = false
  // (These count for blocks it has to break on the way too.)
  movements.exclusionAreasStep.push((block) => {
    if (!movements.keepDry || !block?.position) return 0
    if (isWater(block)) return SWIM_COST
    return block.physical && SIDES.some(([dx, dy, dz]) => dy >= 0 && isWater(movements.getBlock(block.position, dx, dy, dz))) ? OPENS_WATER_COST : 0
  })
  movements.stuckSteps = new Map() // 'from>to' -> until when not to try that again (see learnStuckSteps)
  movements.allowParkour = false // fewer falls into ravines
  // No sprinting either. With it the pathfinder sprint-jumps wherever its
  // physics guess says it'll land: in play it hopped about like it was trying
  // parkour, and now and then landed short, or overshot an edge, and fell.
  movements.allowSprinting = false
  // Drops: a fall of up to 6 blocks (3 health) when there's no other way
  // down (going down over a gap, it can only bridge level and drop: with the
  // default, a fall of 3, it couldn't get to an island 5 below at all). Each block past 3 costs extra
  // (see getNeighbors), and with little health left, 3 at most (adjustDrops).
  movements.maxDropDown = MAX_DROP
  // Building blocks run out, so building costs more than swimming or walking
  // the long way: by default bridging across a lake cost the same as swimming
  // it. Now it swims as far as it can and only builds the rest.
  movements.placeCost = PLACE_COST
  movements.scafoldingBlocks = SCAFFOLDING // (sic: the pathfinder's spelling)
    .map((name) => bot.registry.itemsByName[name]?.id)
    .filter((id) => id !== undefined)

  // Never break a block next to lava: it would pour out onto us. The built-in
  // dontCreateFlow option protects against water too, which walls off any
  // ore in a flooded cave (common underground since 1.18). A bit of loose
  // water is harmless, so only lava counts here.
  movements.dontCreateFlow = false
  // Soul fire burns like fire; a magma block burns whoever stands on it.
  if (bot.registry.blocksByName.soul_fire) movements.blocksToAvoid.add(bot.registry.blocksByName.soul_fire.id)
  const magma = bot.registry.blocksByName.magma_block?.id
  const lava = bot.registry.blocksByName.lava.id
  const safeToBreak = movements.safeToBreak.bind(movements)
  movements.safeToBreak = (block) => {
    if (!safeToBreak(block)) return false
    return !SIDES.some(([dx, dy, dz]) => movements.getBlock(block.position, dx, dy, dz).type === lava)
  }

  // Swimming. In water the bot floats up to the surface: it holds jump, and
  // so does the pathfinder, which can't swim down at all. But the pathfinder
  // plans its swimming routes one block under the surface whenever it jumps
  // into water from a bank level with it, or starts planning while the bot
  // bobs low. The bot then only reaches each step of the route at the bottom
  // of a bob: it overshoots, turns back, overshoots again, and barely gets
  // anywhere. So plan routes along the surface, where the bot actually is.
  const getLandingBlock = movements.getLandingBlock.bind(movements)
  movements.getLandingBlock = (node, dir) => {
    const land = getLandingBlock(node, dir)
    return isWater(land) ? surfaceAbove(movements, land, node.y - 1) : land
  }
  // It has no moves for getting out of deep water either, so add them. And
  // it can't dig while swimming (it waits to be standing on something first,
  // forever), so don't plan any digging from deep water.
  const nearJunk = junkWithinReach(bot)
  const getNeighbors = movements.getNeighbors.bind(movements)
  movements.getNeighbors = (node) => {
    const moves = neighborsOf(node).filter((move) => movements.getBlock(move, 0, -1, 0).type !== magma)
    // Flowing water pushes the bot off its route: go around it if that's not far.
    for (const move of moves) if (flowingWater(movements.getBlock(move, 0, 0, 0))) move.cost += CURRENT_COST
    // A drop that hurts (more than 3) only if there's no better way.
    const { stuckSteps } = movements
    for (const move of moves) if (node.y - move.y > SAFE_DROP) move.cost += (node.y - move.y - SAFE_DROP) * HURTING_DROP_COST
    let fromFloating = null
    return moves.filter((move) => {
      if (stuckSteps.size > 0 && (stuckSteps.get(stepKey(node, move)) > Date.now() || stuckSteps.get(`>${cell(move)}`) > Date.now())) return false
      if (cutsLavaCorner(node, move) || overOpenCorner(node, move)) return false
      if (nearJunk(move)) move.cost += JUNK_COST
      if (besideLava(move)) move.cost += move.y < node.y ? LANDING_BESIDE_LAVA_COST : lavaRound(move) ? LAVA_AT_OUR_FEET_COST : BESIDE_LAVA_COST
      const floating = floatingFloor(move)
      if (floating) move.cost += FLOATING_FLOOR_COST
      if (move.toPlace.length + move.toBreak.length > 0 && (floating || (fromFloating ??= floatingFloor(node)) || (move.toPlace.length > 0 && lavaRound(node)))) move.cost += RISKY_WORK_COST
      if (move.y < LAVA_SEA_TOP && bot.game?.dimension === 'the_nether') move.cost += LOW_COST
      return true
    })
  }
  // Where there's lava (looked up over and over while planning, so keep it a moment).
  let lavaSeen = new Map()
  let lavaSeenSince = 0
  const isLava = (x, y, z) => {
    const key = `${x},${y},${z}`
    let known = lavaSeen.get(key)
    if (known === undefined) lavaSeen.set(key, known = bot.blockAt(new Vec3(x, y, z), false)?.type === lava)
    return known
  }
  // Lava next to this spot: level with our feet, or level with the floor (one step off, and we're in it).
  const besideLava = ({ x, y, z }) => {
    if (Date.now() - lavaSeenSince > LAVA_SEEN_MS) {
      lavaSeen = new Map()
      lavaSeenSince = Date.now()
    }
    return CARDINALS.some((d) => isLava(x + d.x, y, z + d.z) || isLava(x + d.x, y - 1, z + d.z))
  }
  // Lava level with us, on any side or corner. To put a block down we lean
  // out over the edge, up to 0.3 blocks and not always straight: into that.
  const lavaRound = ({ x, y, z }) => {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if ((dx || dz) && isLava(x + dx, y, z + dz)) return true
    return false
  }
  // Standing on gravel or sand with nothing under it, and a long drop or lava
  // below that. The Nether has whole sheets of it over the lava sea. It holds
  // until a block next to it changes, then all of it falls: the bot put a
  // block down there and went into the lava with the lot.
  const floatingFloor = (node) => {
    let down = 1
    if (!movements.getBlock(node, 0, -1, 0).canFall) return false
    while (down < DEEPEST_GRAVEL && movements.getBlock(node, 0, -down, 0).canFall) down++
    for (let i = 0; i < DANGEROUS_DROP; i++) {
      const under = movements.getBlock(node, 0, -down - i, 0)
      if (under.type === lava) return true
      if (under.physical) return false
    }
    return true
  }
  // A diagonal step takes our sides through both blocks at the corner. The
  // pathfinder is happy if one of them is clear.
  const cutsLavaCorner = (node, move) => {
    if (node.x === move.x || node.z === move.z) return false
    const top = Math.max(node.y, move.y) + 1
    for (let y = Math.min(node.y, move.y); y <= top; y++) if (isLava(move.x, y, node.z) || isLava(node.x, y, move.z)) return true
    return false
  }
  // A diagonal step, level or up, with a drop on one side of the corner, and
  // a drop or a wall on the other. Level: we sneak along drops like that
  // (guardEdges), and sneaking you can't get across, or squeeze past the wall.
  // It hung there until the pathfinder gave up on the step, and then planned
  // the same one again (seen live: a minute and a half in one spot). Up: it
  // jumps against the wall, over the drop, and only just makes it if nothing
  // disturbs it (two falls, one of them into lava).
  const overOpenCorner = (node, move) => {
    if (node.x === move.x || node.z === move.z || move.y < node.y) return false
    const open = (x, z) => {
      for (let down = 1; down < DANGEROUS_DROP; down++) if (movements.getBlock({ x, y: node.y - down, z }, 0, 0, 0).physical) return false
      return true
    }
    const wall = (x, z) => [move.y, move.y + 1].some((y) => movements.getBlock({ x, y, z }, 0, 0, 0).physical && !move.toBreak.some((b) => b.x === x && b.y === y && b.z === z))
    const drops = [open(move.x, node.z), open(node.x, move.z)]
    return (drops[0] || drops[1]) && (drops[0] || wall(move.x, node.z)) && (drops[1] || wall(node.x, move.z))
  }
  const neighborsOf = (node) => {
    // At the top of its bob a floating bot's feet are in the air above the
    // water, and the pathfinder starts from there: it planned to put a block
    // down to stand on, which can't be done while floating, and waited for
    // ever. Plan from the water it's floating in. (Only where it is now: on
    // the way, a block it plans to put in the water still looks like water.)
    if (floatingAbove(movements, node)) {
      return neighborsOf(new Move(node.x, node.y - 1, node.z, node.remainingBlocks, node.cost))
    }
    if (!isWater(movements.getBlock(node, 0, 0, 0))) return getNeighbors(node)
    const up = swimUp(movements, node)
    if (up) return [up] // under the surface: we float up, whatever we planned
    const neighbors = getNeighbors(node)
    const swimming = !movements.getBlock(node, 0, -1, 0).physical // nothing to stand on
    const doable = swimming ? neighbors.filter((move) => move.toBreak.length === 0) : neighbors
    return [...doable, ...waterMoves(movements, node, doable)]
  }
  return movements
}

const OPENS_WATER_COST = 80
const SWIM_COST = 4

/** Is there water above or beside a block, that would come in if we broke it? */
export const wouldFlood = (bot, pos) => SIDES.some(([dx, dy, dz]) => dy >= 0 && isWater(bot.blockAt(pos.offset(dx, dy, dz))))

// Water, and the plants that only grow in it (you swim through those too).
const WATERY = new Set(['water', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column'])
export const isWater = (block) => WATERY.has(block?.name)
const flowingWater = (block) => block?.name === 'water' && Number(block.getProperties().level) !== 0

// Is the bot right here, in water, but with its feet bobbed up into the air above it?
function floatingAbove (movements, node) {
  const { position, isInWater } = movements.bot.entity
  if (!isInWater) return false
  const feet = position.floored()
  return feet.x === node.x && feet.y === node.y && feet.z === node.z &&
    isWater(movements.getBlock(node, 0, -1, 0)) && !isWater(movements.getBlock(node, 0, 0, 0))
}

// The top water block above this one (no higher than maxY): where a swimmer floats.
function surfaceAbove (movements, block, maxY = Infinity) {
  let top = block
  while (top.position.y < maxY) {
    const above = movements.getBlock(top.position, 0, 1, 0)
    if (!isWater(above)) break
    top = above
  }
  return top
}

// Swim up a block, if there's more water above our head and room above that.
function swimUp (movements, node) {
  const block = (dy) => movements.getBlock(node, 0, dy, 0)
  if (!isWater(block(1)) || !(block(2).safe || isWater(block(2)))) return null
  return new Move(node.x, node.y + 1, node.z, node.remainingBlocks, 1 + movements.liquidCost)
}

/**
 * Extra moves from a spot at the surface of the water (or in a flooded
 * tunnel, where there's no surface to float up to).
 * - Climb out onto the bank: the pathfinder only jumps out of water that has
 *   a floor right under the bot (wading), never out of deep water. A swimmer
 *   at the surface can climb onto a block level with the water (like a player
 *   holding jump against the edge), but not onto one higher than that.
 * - Build a step: where the bank is a block too high, put a block in the
 *   water against it, climb onto that, and step up onto the bank from there.
 */
export function waterMoves (movements, node, existing = []) {
  const moves = []
  const block = (dx, dy, dz) => movements.getBlock(node, dx, dy, dz)
  const clear = (b) => b.safe || isWater(b) // air or water: room for the bot
  const taken = (x, y, z) => [...existing, ...moves].some((m) => m.x === x && m.y === y && m.z === z)
  const swimCost = 1 + movements.liquidCost

  if (!clear(block(0, 2, 0))) return moves // no room to jump
  const atSurface = block(0, 1, 0).safe
  for (const dir of CARDINALS) {
    const x = node.x + dir.x
    const z = node.z + dir.z
    if (taken(x, node.y + 1, z)) continue // the pathfinder already has this one (shallow water)
    if (!clear(block(dir.x, 1, dir.z)) || !clear(block(dir.x, 2, dir.z))) continue // no room up there
    const beside = block(dir.x, 0, dir.z)

    // Climb out: the block beside us is solid, with room to stand on top of it.
    if (beside.physical && !movements.blocksToAvoid.has(beside.type)) {
      moves.push(new Move(x, node.y + 1, z, node.remainingBlocks, 1 + swimCost))
      continue
    }

    // Build a step: open water beside us at the surface, with the bank just past it to build against.
    const bank = block(2 * dir.x, 0, 2 * dir.z)
    if (!atSurface || beside.name !== 'water' || !bank.physical || node.remainingBlocks <= 0) continue
    const step = { x: bank.position.x, y: bank.position.y, z: bank.position.z, dx: 0 - dir.x, dy: 0, dz: 0 - dir.z } // place against the bank's face
    moves.push(new Move(x, node.y + 1, z, node.remainingBlocks - 1, 1 + swimCost + movements.placeCost, [], [step]))
  }
  return moves
}

const STUCK_STEP_MS = 3 * 60_000
const cell = ({ x, y, z }) => `${Math.floor(x)},${Math.floor(y + 0.01)},${Math.floor(z)}`
const stepKey = (from, to) => `${cell(from)}>${cell(to)}`

/**
 * Remember the steps we got stuck on, and plan around them for a while. The
 * pathfinder just forgets its route after 3.5 seconds of standing still, and
 * then plans the very same step again (seen live: beside a waterfall, for as
 * long as the job lasted).
 */
export function learnStuckSteps (bot, log = () => {}) {
  let path = []
  bot.on('path_update', (results) => { path = results.path ?? [] })
  bot.on('path_reset', (reason) => {
    const next = path[0]
    path = []
    const steps = bot.pathfinder?.movements?.stuckSteps
    if (reason !== 'stuck' || !next || !steps) return
    const now = Date.now()
    for (const [key, until] of steps) if (until < now) steps.delete(key)
    const from = bot.entity.position
    if (cell(from) === cell(next)) return
    // (Planned again all the same? Then it isn't a step from where we stand: no going there at all, for now.)
    if (steps.has(stepKey(from, next))) steps.set(`>${cell(next)}`, now + STUCK_STEP_MS)
    steps.set(stepKey(from, next), now + STUCK_STEP_MS)
    if (bot.entity.isInWater) steps.set(stepKey(from.offset(0, -1, 0), next), now + STUCK_STEP_MS) // (bobbing up, it plans from a block lower)
    log(`Couldn't make the step from (${cell(from)}) to (${cell(next)}): going another way`)
  })
  bot.on('path_stop', () => { path = [] })
}

/**
 * Sneak beside a dangerous drop (4 blocks or more, or lava): sneaking, you
 * can't step off an edge. The pathfinder only sneaks while it puts a block
 * down, then walks on normally, and the bot fell off its own bridges now and
 * then. Also while it isn't on a route: a fight or a meal can stop it half a
 * step over the edge, still moving. Steps down on its route are left alone
 * (sneaking would stop those too), and so is a sprint (out of lava, say).
 */
export function guardEdges (bot) {
  let path = []
  let ours = false
  bot.on('path_update', (results) => { path = results.path ?? [] })
  for (const event of ['path_reset', 'path_stop', 'goal_reached']) bot.on(event, () => { path = [] })
  bot.on('physicsTick', () => {
    if (!bot.entity) return
    const onOurWay = !bot.pathfinder.isMoving() || nextStepLevel(bot, path)
    const free = bot.entity.onGround && !bot.entity.isInWater && !bot.entity.isInLava && !bot.getControlState('sprint')
    const want = free && onOurWay && dropBeside(bot)
    if (want && !bot.getControlState('sneak')) {
      bot.setControlState('sneak', true)
      ours = true
    } else if (!want && ours) {
      ours = false
      if (!bot.pathfinder.isBuilding()) bot.setControlState('sneak', false) // (leaning out to put a block down, it needs it)
    }
  })
}

// The route's next step is level with us (not a step down, which sneaking would stop).
export function nextStepLevel (bot, path) {
  const p = bot.entity.position
  const middle = (v) => Math.floor(v) + 0.5 // (steps are either a block's corner or its middle)
  const here = path.findIndex((n) => Math.abs(middle(n.x) - p.x) < 0.8 && Math.abs(middle(n.z) - p.z) < 0.8 && Math.abs(n.y - p.y) < 1)
  if (here < 0) return false
  const next = path[here + 1] ?? path[here]
  return Math.floor(next.y) === Math.floor(p.y + 0.01)
}

const DANGEROUS_DROP = 4

// A drop of DANGEROUS_DROP or more, or lava, right beside us.
export function dropBeside (bot) {
  const feet = bot.entity.position.floored()
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dz === 0) continue
      const side = feet.offset(dx, 0, dz)
      if (bot.blockAt(side)?.boundingBox !== 'empty' || bot.blockAt(side.offset(0, 1, 0))?.boundingBox !== 'empty') continue
      for (let down = 1; down <= DANGEROUS_DROP; down++) {
        const below = bot.blockAt(side.offset(0, -down, 0))
        if (!below) break
        if (below.name === 'lava') return true
        if (below.boundingBox === 'block' || below.name === 'water') break
        if (down === DANGEROUS_DROP) return true
      }
    }
  }
  return false
}

/** With little health left, no drops that hurt: a 6-block fall could be the end. */
export function adjustDrops (bot) {
  const set = () => { if (bot.pathfinder?.movements) bot.pathfinder.movements.maxDropDown = bot.health >= LOW_HEALTH_FOR_DROPS ? MAX_DROP : SAFE_DROP + 1 }
  bot.on('health', set)
  set()
}
