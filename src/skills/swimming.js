// Swimming. The pathfinder holds jump while it's swimming along a path, but
// lets go whenever it stops: between jobs, while fighting or eating, and
// every time it pauses to work out the next stretch of a path. Then the bot
// sinks to the bottom and starts to drown. Like a player holding space,
// keep it at the surface. (Climbing out onto the bank is in movement.js.)

/** Hold jump whenever the bot is in water. */
export function keepAfloat (bot) {
  let floating = false
  bot.on('physicsTick', () => {
    const shouldFloat = Boolean(bot.entity?.isInWater) && !bot.isSleeping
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
