// Picking up items lying on the ground.

import pathfinderPkg from 'mineflayer-pathfinder'
import { sleep, waitFor } from '../util.js'

const { goals } = pathfinderPkg
const TO_GET_THERE_MS = 3000 // for one item, plus...
const PER_BLOCK_MS = 700 // ...this for each block it's away (time to dig or build a little)
const TO_PICK_UP_MS = 1200 // standing at it (a fresh drop can't be picked up for the first half second)
const LEAVE_IT_MS = 60_000 // one we couldn't get to: don't try again for this long

const TRIED_MS = 1000 // tried for this long without getting it: others first

const outOfReach = new WeakMap() // bot -> Map(entity id -> leave it until)
const timeSpent = new WeakMap() // bot -> Map(entity id -> ms spent trying, so far)

const mapFor = (store, bot) => {
  if (!store.has(bot)) store.set(bot, new Map())
  return store.get(bot)
}

/** An item we tried to get to a moment ago, and couldn't. */
export function leftLying (bot, item) {
  return (outOfReach.get(bot)?.get(item.id) ?? 0) > Date.now()
}

/** Items on the ground within `radius` of a spot, except ones we couldn't get to. `names`: only these. */
export function dropsNear (bot, spot, radius, names = null) {
  return Object.values(bot.entities).filter((e) => e.name === 'item' && e.isValid !== false &&
    e.position.distanceTo(spot) <= radius && !leftLying(bot, e) &&
    (!names || names.includes(e.getDroppedItem?.()?.name)))
}

/**
 * Walk over the items that dropped around a spot (after a kill, or breaking
 * a bed), nearest first. One we can't get to within a few seconds (on a
 * ledge, past a wall) is left, and remembered, so a job that restarts
 * doesn't stand there trying for it again. A fight can cut a try short; the
 * time it took still counts, and the rod that fight just gave us goes before
 * the one we were stuck on. Resolves to true if none is left.
 * @param opts.names - only pick up these items (not the junk we threw away)
 * @param opts.settle - time to let the drops appear, first
 */
export async function pickUpDrops (bot, spot, { signal, radius = 5, timeLimit = 20_000, names = null, settle = 600 } = {}) {
  if (settle) await sleep(settle, signal)
  const until = Date.now() + timeLimit
  const spent = mapFor(timeSpent, bot)
  const tried = (item) => (spent.get(item.id) ?? 0) > TRIED_MS
  const distance = (item) => item.position.distanceTo(bot.entity.position)
  let gotAll = true
  while (Date.now() < until) {
    signal?.throwIfAborted()
    const item = dropsNear(bot, spot, radius, names).sort((a, b) => tried(a) - tried(b) || distance(a) - distance(b))[0]
    if (!item) return gotAll
    const before = spent.get(item.id) ?? 0
    const start = Date.now()
    let got = false
    try {
      got = await pickUpOne(bot, item, Math.min(until, start + timeFor(bot, item) - before), signal)
    } finally {
      if (got) spent.delete(item.id)
      else spent.set(item.id, before + Date.now() - start)
    }
    if (got) continue
    gotAll = false
    spent.delete(item.id) // (a full try next time, once we've left it long enough)
    mapFor(outOfReach, bot).set(item.id, Date.now() + LEAVE_IT_MS)
  }
  return false
}

const timeFor = (bot, item) => TO_GET_THERE_MS + item.position.distanceTo(bot.entity.position) * PER_BLOCK_MS

async function pickUpOne (bot, item, until, signal) {
  const gone = () => item.isValid === false || !bot.entities[item.id]
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), Math.max(until - Date.now(), 0))
  // (Someone else picks it up, or it goes on the way there: on to the next.)
  const onGone = (e) => { if (e === item) bot.pathfinder.setGoal(null) }
  bot.on('entityGone', onGone)
  try {
    await bot.pathfinder.goto(new goals.GoalFollow(item, 0))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
    bot.removeListener('entityGone', onGone)
  }
  if (gone()) return true
  if (item.position.distanceTo(bot.entity.position) > 2) return false
  await waitFor(bot, () => gone() || signal?.aborted, TO_PICK_UP_MS)
  signal?.throwIfAborted()
  return gone()
}
