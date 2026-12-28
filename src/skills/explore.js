// Walk off somewhere to find new things (like trees).

import pathfinderPkg from 'mineflayer-pathfinder'
import { tidyUp } from './inventory.js'
import { digOut } from './swimming.js'
import { across } from '../util.js'

const { goals } = pathfinderPkg
const GIVE_UP_AFTER_MS = 45_000
const SOMEWHERE = 16 // blocks: the way's clear, so carry on that way
const VEER = Math.PI / 3 // up to this much to either side each time

// The way we're going. In a random direction each time, it came back on
// itself, and something small interrupting it (a meal, a zombie) sent it off
// in a new direction, so that it never got anywhere.
const headings = new WeakMap() // bot -> { angle, leg: where we're off to, or null once done, at }
const HEADING_LASTS_MS = 3 * 60_000

export async function explore (bot, { signal, distance = 48 } = {}) {
  const from = bot.entity.position.clone()
  const { angle, leg } = nextLeg(bot, distance)
  const heading = { angle, leg, at: Date.now() }
  headings.set(bot, heading)
  await tidyUp(bot, undefined, { toward: leg, signal })
  const timer = setTimeout(() => bot.pathfinder.stop(), GIVE_UP_AFTER_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalNearXZ(leg.x, leg.z, 4))
  } catch (err) {
    // Getting partway there is fine: we just want to see new chunks.
    signal?.throwIfAborted() // (stopped: we carry on to the same spot afterwards)
  } finally {
    clearTimeout(timer)
    heading.at = Date.now()
  }
  heading.leg = null
  if (across(bot.entity.position, from) < SOMEWHERE) { // blocked: any other way
    headings.delete(bot)
    await digOut(bot, { signal }).catch(() => signal?.throwIfAborted())
  }
}

/** Where to go next: on to where we were going, else further that way, else any way. */
export function nextLeg (bot, distance, random = Math.random) {
  const last = headings.get(bot)
  const recent = last && Date.now() - last.at < HEADING_LASTS_MS
  if (recent && last.leg && across(bot.entity.position, last.leg) > 4) return last
  const angle = recent ? last.angle + (2 * random() - 1) * VEER : random() * 2 * Math.PI
  const { x, z } = bot.entity.position
  return { angle, leg: { x: Math.round(x + Math.cos(angle) * distance), z: Math.round(z + Math.sin(angle) * distance) } }
}
