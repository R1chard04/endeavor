// Picking up items lying on the ground.

import { sleep } from '../util.js'

/**
 * Walk over the items that dropped around a spot (after a kill, or breaking
 * a bed). Gives up after `timeLimit`: one out of reach (on a ledge, past a
 * wall) once kept the bot trying for seven minutes.
 */
export async function pickUpDrops (bot, spot, { signal, radius = 5, timeLimit = 20_000 } = {}) {
  await sleep(600, signal) // let the drops appear
  const drops = Object.values(bot.entities).filter((e) =>
    e.name === 'item' && e.position.distanceTo(spot) <= radius)
  if (drops.length === 0) return
  // (The collect plugin walks up to an item and then waits for it to be
  // picked up, for ever: so race it, and on time up empty its list, so it
  // stops once that item does go.)
  let timer
  const timeUp = new Promise((resolve) => { timer = setTimeout(() => resolve('time up'), timeLimit) })
  try {
    const result = await Promise.race([bot.collectBlock.collect(drops, { ignoreNoPath: true }), timeUp])
    if (result !== 'time up') return true
    bot.collectBlock.targets?.clear()
    bot.pathfinder.stop()
    return false
  } catch {
    signal?.throwIfAborted() // an item we couldn't reach isn't worth failing over
    return false
  } finally {
    clearTimeout(timer)
  }
}
