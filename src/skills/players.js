// Skills that involve another player: coming over, handing items over.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { waitFor } from '../util.js'
import { isWater } from '../movement.js'

const { goals } = pathfinderPkg

const BESIDE = 2 // blocks
const ROUNDS = 4 // if the player moved while we walked over, go again (this many times in all)

/**
 * Standing next to a spot: within `range` blocks of it sideways, and level
 * with it or a block higher. (GoalNear counts height like any other
 * distance, so it stopped two blocks under a player up on a pillar.)
 * The pathfinder also counts a spot one block below as there (it checks the
 * block above the bot's feet too), so in practice: within a block up or down.
 */
export class GoalBeside extends goals.Goal {
  constructor (pos, range = BESIDE) {
    super()
    this.x = Math.floor(pos.x)
    this.y = Math.floor(pos.y)
    this.z = Math.floor(pos.z)
    this.range = range
  }

  heuristic (node) {
    return Math.hypot(this.x - node.x, this.z - node.z) + Math.abs(this.y - node.y)
  }

  isEnd (node) {
    const up = node.y - this.y
    return Math.hypot(this.x - node.x, this.z - node.z) <= this.range && up >= 0 && up <= 1
  }
}

/**
 * Where to go to meet a player: where they are, or if they're under water,
 * the surface right above them. The bot floats and can't swim down, so
 * aiming at a diving player had it searching for a way down that wasn't
 * there. The spot also stays put while they bob up and down at the surface.
 */
export function meetingPoint (bot, player) {
  let spot = player.position.floored()
  if (!isWater(bot.blockAt(spot))) return player.position
  while (isWater(bot.blockAt(spot.offset(0, 1, 0)))) spot = spot.offset(0, 1, 0)
  return new Vec3(player.position.x, spot.y, player.position.z)
}

/** Are we next to this spot: close sideways, and no more than a block above or below? */
export function besideSpot (bot, spot) {
  const me = bot.entity.position
  return Math.hypot(me.x - spot.x, me.z - spot.z) <= BESIDE + 0.5 &&
    Math.abs(Math.floor(me.y) - Math.floor(spot.y)) <= 1
}

export async function comeTo (bot, username) {
  const find = () => {
    const player = bot.players[username]?.entity
    if (!player) throw new Error(`I can't see you, ${username}. Come closer?`)
    return player
  }
  // The pathfinder may call it done mid-jump: judge from where we land.
  const landed = () => waitFor(bot, () => bot.entity.onGround || bot.entity.isInWater, 1500)

  const target = () => meetingPoint(bot, find())

  for (let round = 0; round < ROUNDS; round++) {
    const player = find()
    await landed()
    const spot = target()
    if (besideSpot(bot, spot)) return player
    const goal = new GoalBeside(spot)
    const from = bot.entity.position.clone()
    try {
      // This resolves without getting there when the best it can do is stay put.
      await bot.pathfinder.goto(goal)
    } catch (err) {
      if (err.name !== 'NoPath' && err.name !== 'Timeout') throw err // e.g. stopped
      throw new Error(cantReach(bot, player))
    }
    await landed()
    const stuck = bot.entity.position.distanceTo(from) < 1
    const now = target()
    if (stuck && !besideSpot(bot, now) && !moved(now, goal)) throw new Error(cantReach(bot, player))
  }
  return find()
}

// Has the player gone somewhere else since we set off?
const moved = (spot, goal) => spot.distanceTo(new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)) > 1.5

// Why the pathfinder couldn't get to a player, in words.
function cantReach (bot, player) {
  if (bot.pathfinder.movements.countScaffoldingItems() === 0) {
    if (bot.entity.isInWater) return "I can't climb out of the water here. I need a block to make a step"
    if (player.position.y - bot.entity.position.y > 2) return "I can't get up to you. I need some blocks to build with (dirt, cobblestone...)"
  }
  return "I can't find a way to you"
}

/**
 * Walk to a player and throw items at them.
 * @param {(itemName: string) => boolean} which - which items to hand over
 */
export async function giveTo (bot, username, which) {
  const player = await comeTo(bot, username)
  const items = bot.inventory.items().filter((item) => which(item.name))
  if (items.length === 0) return 0
  await bot.lookAt(player.position.offset(0, 1.6, 0))
  let given = 0
  for (const item of items) {
    await bot.tossStack(item)
    given += item.count
  }
  return given
}
