// How the bot is allowed to move and dig, for the pathfinder.

import pathfinderPkg from 'mineflayer-pathfinder'
import Move from 'mineflayer-pathfinder/lib/move.js'

const { Movements } = pathfinderPkg
const SIDES = [[0, 1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]]
const CARDINALS = [{ x: -1, z: 0 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: 0, z: 1 }]
const PLACE_COST = 3 // a step costs 1; swimming one, 2
const CURRENT_COST = 3 // extra, for a step through flowing water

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
  'tuff', 'cobblestone', 'blackstone', 'sandstone', 'stone', 'deepslate'
]

export function createMovements (bot) {
  const movements = new Movements(bot)
  movements.allowParkour = false // fewer falls into ravines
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
  const getNeighbors = movements.getNeighbors.bind(movements)
  movements.getNeighbors = (node) => {
    const moves = neighborsOf(node)
    // Flowing water pushes the bot off its route: go around it if that's not far.
    for (const move of moves) if (flowingWater(movements.getBlock(move, 0, 0, 0))) move.cost += CURRENT_COST
    return moves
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
