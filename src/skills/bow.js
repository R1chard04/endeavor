// Shooting a bow at something far off: work out the arc, check that nothing's
// in the way of it, and draw all the way before letting go.

import { Vec3 } from 'vec3'
import { countItem } from './inventory.js'
import { sleep } from '../util.js'

const SPEED = 3 // blocks a tick, fully drawn
const DRAG = 0.99
const GRAVITY = 0.05
const LOWER_THAN_EYES = 0.1 // an arrow starts this far below them
const EYE_HEIGHT = 1.62
const DRAW_MS = 1100 // a bow takes a second to draw all the way
const MAX_TICKS = 160
const STEP = 0.5 * Math.PI / 180
const SPREAD = 0.4 * Math.PI / 180 // how far off an arrow goes, give or take
const CHECK_EVERY = 0.4 // blocks along the arc

export const hasBow = (bot) => bot.inventory.items().some((i) => i.name === 'bow')
export const arrowsLeft = (bot) => countItem(bot, 'arrow')

/** Where an arrow goes, shot at `pitch` (radians, up is positive): [{ along, up }] a tick, from where it starts. */
export function arc (pitch, { until = Infinity, floor = -Infinity } = {}) {
  const points = [{ along: 0, up: 0 }]
  let vx = SPEED * Math.cos(pitch)
  let vy = SPEED * Math.sin(pitch)
  let along = 0
  let up = 0
  for (let t = 0; t < MAX_TICKS && along < until && up > floor; t++) {
    along += vx
    up += vy
    points.push({ along, up })
    vx *= DRAG
    vy = vy * DRAG - GRAVITY
  }
  return points
}

// How high the arc is at a distance, or null if it doesn't get that far.
function heightAt (points, distance) {
  const i = points.findIndex((p) => p.along >= distance)
  if (i < 1) return null
  const [a, b] = [points[i - 1], points[i]]
  return a.up + (b.up - a.up) * (distance - a.along) / (b.along - a.along)
}

/** The two ways to hit something `distance` across and `height` up: the flat one first, then the high one. In radians. */
export function pitches (distance, height) {
  const found = []
  const miss = (pitch) => {
    const h = heightAt(arc(pitch, { until: distance }), distance)
    return h === null ? null : h - height
  }
  let last = null
  for (let pitch = -Math.PI / 3; pitch < Math.PI / 2 - STEP; pitch += STEP) {
    const now = miss(pitch)
    if (last !== null && now !== null && Math.sign(last) !== Math.sign(now)) {
      let [lo, hi] = [pitch - STEP, pitch]
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2
        if (Math.sign(miss(mid)) === Math.sign(last)) lo = mid
        else hi = mid
      }
      found.push((lo + hi) / 2)
    }
    last = now
  }
  return found
}

/**
 * The best shot from `feet` at a target ({ position: its feet, width, height }):
 * { yaw, pitch, chance, ticks }, or null if there's none. `chance` is roughly
 * how likely it is to hit: arrows stray a bit, and the higher arc strays more.
 */
export function bestShot (bot, feet, target) {
  const from = feet.offset(0, EYE_HEIGHT - LOWER_THAN_EYES, 0)
  const middle = target.position.offset(0, target.height / 2, 0)
  const way = middle.minus(from)
  const distance = Math.hypot(way.x, way.z)
  if (distance < 1) return null
  const dir = new Vec3(way.x / distance, 0, way.z / distance)
  let best = null
  for (const pitch of pitches(distance, way.y)) {
    const tries = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5].map((n) => ({ n, hit: hits(bot, from, dir, pitch + n * SPREAD, target, distance) }))
    if (!tries.find((t) => t.n === 0).hit) continue
    const weight = (n) => 1 / (1 + n * n)
    const total = tries.reduce((sum, t) => sum + weight(t.n), 0)
    const points = arc(pitch, { until: distance })
    const flown = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.along - points[i].along, p.up - points[i].up), 0)
    const sideways = Math.min(1, target.width / 2 / (flown * SPREAD * 1.5))
    const chance = tries.reduce((sum, t) => sum + (t.hit ? weight(t.n) : 0), 0) / total * sideways
    if (!best || chance > best.chance) best = { yaw: Math.atan2(-way.x, -way.z), pitch, chance, ticks: points.length - 1 }
  }
  return best
}

// Does an arrow at this pitch hit it, with no block in the way first?
function hits (bot, from, dir, pitch, target, distance) {
  const half = target.width / 2
  const points = arc(pitch, { until: distance + half })
  const bottom = target.position.y - from.y
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    const steps = Math.ceil(Math.hypot(b.along - a.along, b.up - a.up) / CHECK_EVERY)
    for (let s = 1; s <= steps; s++) {
      const along = a.along + (b.along - a.along) * s / steps
      const up = a.up + (b.up - a.up) * s / steps
      if (Math.abs(along - distance) <= half && up >= bottom && up <= bottom + target.height) return true
      if (bot.blockAt(from.plus(dir.scaled(along)).offset(0, up, 0), false)?.boundingBox === 'block') return false
    }
  }
  return false
}

/** Draw the bow fully and shoot as `shot` says. */
export async function shoot (bot, shot, { signal } = {}) {
  const bow = bot.inventory.items().find((i) => i.name === 'bow')
  if (!bow) throw new Error("I don't have a bow")
  if (arrowsLeft(bot) === 0) throw new Error("I'm out of arrows")
  if (bot.heldItem?.name !== 'bow') await bot.equip(bow, 'hand')
  await bot.look(shot.yaw, shot.pitch, true)
  bot.activateItem()
  try {
    await sleep(DRAW_MS, signal)
    await bot.look(shot.yaw, shot.pitch, true)
    await sleep(60, signal) // (the server has to know which way we look by then)
  } finally {
    bot.deactivateItem()
  }
}
