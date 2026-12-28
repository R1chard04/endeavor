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

// What we threw away ourselves (see throwing.js), so as not to go and pick it up again.
const thrownAway = new WeakMap() // bot -> { items: Map(item entity -> thrown at), landing: [{ spot, until }], throws: how many times }
const IN_THE_AIR_MS = 2500
const THROWN_FROM = 1.32 // blocks above our feet
const SAME_SPOT = 0.6
// How near an item we'd have to stand to pick it up.
const PICKED_UP_ACROSS = 1.425
const PICKED_UP_BELOW = 0.75
const PICKED_UP_ABOVE = 2.3
const CELLS_KEPT_MS = 1000

// Where our junk lies, or is about to. (The way on is planned as soon as
// we've thrown it: still in the air then, it was only in our way right here,
// and the next step went past where it came down.)
const junkSpots = (bot) => {
  const junk = thrownAway.get(bot)
  if (!junk) return []
  const now = Date.now()
  junk.landing = junk.landing.filter((l) => l.until > now)
  for (const e of junk.items.keys()) if (e.isValid === false || bot.entities[e.id] !== e) junk.items.delete(e)
  const lying = [...junk.items].filter(([, since]) => now - since > IN_THE_AIR_MS)
  return [...junk.landing.map((l) => l.spot), ...lying.map(([e]) => e.position)]
}

/** Did we throw this item away ourselves? */
export function isOurJunk (bot, item) {
  return thrownAway.get(bot)?.items.has(item) ?? false
}

/**
 * From now on, items with these names that start out from our hands are ones
 * we threw away. Returns how to stop.
 * @param lands - where they'll come down, if anywhere
 */
export function watchThrown (bot, names, lands = null) {
  if (!thrownAway.has(bot)) thrownAway.set(bot, { items: new Map(), landing: [], throws: 0 })
  const junk = thrownAway.get(bot)
  junk.throws++
  if (lands) junk.landing.push({ spot: lands, until: Date.now() + IN_THE_AIR_MS })
  const onItem = (e) => {
    if (e.position.distanceTo(bot.entity.position.offset(0, THROWN_FROM, 0)) > SAME_SPOT) return
    if (names.includes(e.getDroppedItem?.()?.name)) junk.items.set(e, Date.now())
  }
  bot.on('itemDrop', onItem)
  return () => bot.removeListener('itemDrop', onItem)
}

/** A test for the pathfinder: standing in this block, would we pick up junk we threw away? */
export function junkWithinReach (bot) {
  let cells = new Set()
  let since = 0
  let throws = 0
  return ({ x, y, z }) => {
    const now = thrownAway.get(bot)?.throws ?? 0
    if (Date.now() - since > CELLS_KEPT_MS || now !== throws) {
      since = Date.now()
      throws = now
      cells = new Set()
      for (const p of junkSpots(bot)) {
        for (let cx = Math.floor(p.x) - 2; cx <= Math.floor(p.x) + 2; cx++) {
          for (let cz = Math.floor(p.z) - 2; cz <= Math.floor(p.z) + 2; cz++) {
            if (Math.abs(cx + 0.5 - p.x) >= PICKED_UP_ACROSS || Math.abs(cz + 0.5 - p.z) >= PICKED_UP_ACROSS) continue
            for (let cy = Math.ceil(p.y - PICKED_UP_ABOVE); cy <= p.y + PICKED_UP_BELOW; cy++) cells.add(`${cx},${cy},${cz}`)
          }
        }
      }
    }
    return cells.size > 0 && cells.has(`${x},${y},${z}`)
  }
}

/** Items on the ground within `radius` of a spot, except ones we couldn't get to or threw away. `names`: only these. */
export function dropsNear (bot, spot, radius, names = null) {
  return Object.values(bot.entities).filter((e) => e.name === 'item' && e.isValid !== false &&
    e.position.distanceTo(spot) <= radius && !leftLying(bot, e) && !isOurJunk(bot, e) &&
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
