// Going back for its things after dying.
//
// When we die, everything we carry drops right there (unless the
// keep_inventory game rule is on), and lies there for 5 minutes. That clock
// only runs while the place is loaded, which is when somebody's near enough:
// far from there, our things keep. So the bot notes where it died and how
// long they've been lying there for, and goes back for them, first thing,
// unless
//   - it died in lava (they burn) or fell into the void,
//   - they'd be gone before it can get to them, or
//   - it has died going back for them a few times already.
//
// Kept in the state file, for each world: { dropped: [{ x, y, z, dimension,
// age (in ticks), deaths, failures }] }.

import { Vec3 } from 'vec3'
import { loadState, saveState } from '../state.js'
import { journeyTo } from '../skills/journey.js'
import { approach } from '../skills/collect.js'
import { pickUpDrops, dropsNear } from '../skills/drops.js'
import { junkToToss } from '../skills/inventory.js'
import { foodSupply } from '../skills/eat.js'
import { isNight } from '../skills/night.js'
import { goToNether, goHome, endState, rememberedPortal } from '../nether/travel.js'
import { goToEnd } from '../end/stronghold.js'
import { leaveEnd } from '../end/dragon.js'
import { sleep, across, at } from '../util.js'

const TICKS = 20 // a second
const THEY_LAST = 5 * 60 * TICKS
// What it takes to get there. (Measured on long walks: 2.6 blocks a second,
// with the fights and the digging. Up and down is mostly stairs it dug.)
const PER_BLOCK = 0.4 * TICKS
const PER_BLOCK_UP_OR_DOWN = 1.5 * TICKS
const SIMULATED = 10 // chunks around us that are running, if the server doesn't say
const INVENTORY_COMES_MS = 1000
const SCATTERED = 16 // blocks from where we died that our things can end up
const IN_SIGHT = 12
const TO_PICK_THEM_UP_MS = 90_000
const TRIP_LIMIT_MS = 60 * 60_000 // it can be a long walk
const ON_THE_WAY_MS = 60_000 // dying this soon after we were on our way there counts as on the way
const MAX_DEATHS = 3
const MAX_FAILURES = 4
const REMEMBER = 5 // places
const STARVING = 6 // of 20

const trips = new WeakMap() // bot -> { key, had, at }: the place we're on our way to, how many things we had setting off, and when that was still so
const running = new WeakMap() // bot -> chunks around us that are running

const keyOf = (spot) => `${spot.dimension} ${at(spot)}`
const dropped = () => loadState().dropped ?? []
const posOf = (spot) => new Vec3(spot.x, spot.y, spot.z)

function update (change) {
  const { dropped = [], ...state } = loadState()
  const left = change(dropped)
  saveState(left.length > 0 ? { ...state, dropped: left } : state)
}
const forget = (spot) => update((all) => all.filter((s) => keyOf(s) !== keyOf(spot)))
const note = (spot, more) => update((all) => all.map((s) => (keyOf(s) === keyOf(spot) ? { ...s, ...more } : s)))

// Everything we have on us, armor and shield too.
const carried = (bot) => (bot.inventory.slots ?? []).filter((item, slot) => item && slot >= 5)
const countOf = (items) => items.reduce((sum, i) => sum + i.count, 0)

/** Did we have anything worth going back for? (Not for a stack of gravel.) */
export function worthFetching (items) {
  return countOf(items) > countOf(junkToToss(items))
}

/** Why our things are gone the moment we died, or null: the game's death message says what killed us. */
export function lostForGood (bot, message) {
  const what = JSON.stringify(message ?? '')
  const { position } = bot.entity
  if (/death\.attack\.lava/.test(what) || bot.entity.isInLava || bot.blockAt(position)?.name === 'lava') return 'they burned in the lava'
  if (/death\.attack\.outOfWorld/.test(what) || position.y < (bot.game.minY ?? 0)) return 'they fell into the void'
  return null
}

/** Is the place where they lie loaded (so that their 5 minutes are running)? */
export function clockRuns (bot, spot) {
  if (bot.game.dimension !== spot.dimension) return false
  const chunk = (v) => Math.floor(v / 16)
  const { x, z } = bot.entity.position
  return Math.max(Math.abs(chunk(x) - chunk(spot.x)), Math.abs(chunk(z) - chunk(spot.z))) <= (running.get(bot) ?? SIMULATED)
}

/** How long their clock will have run by the time we get there, in ticks. */
export function ageOnArrival (bot, spot) {
  // From another dimension we come out of the portal there, if we know where that is.
  const from = bot.game.dimension === spot.dimension ? bot.entity.position : rememberedPortal({ game: { dimension: spot.dimension } }) ?? spot
  const loadedFrom = ((running.get(bot) ?? SIMULATED) + 1) * 16
  return spot.age + Math.min(across(from, spot), loadedFrom) * PER_BLOCK + Math.abs(from.y - spot.y) * PER_BLOCK_UP_OR_DOWN
}

/**
 * Keep track of where we die and what becomes of our things. Returns
 * { settle }: to call once we're back, it resolves to whether there's
 * something to go back for.
 */
export function watchDeaths (bot, { simulationDistance, log = () => {}, say = log } = {}) {
  if (simulationDistance) running.set(bot, simulationDistance)
  bot._client.on('simulation_distance', (packet) => running.set(bot, packet.distance))

  // The game says we died before it takes our things away (by the time our
  // health is 0, they're gone from our inventory).
  let last = null // { spot, items, gone }
  const died = (message) => {
    const items = carried(bot)
    const trip = trips.get(bot)
    if (trip && Date.now() - trip.at < ON_THE_WAY_MS) diedOnTheWay(trip.key)
    trips.delete(bot)
    if (last && items.length === 0) return // (again, before we'd even looked what was left)
    const { x, y, z } = bot.entity.position
    last = { items, gone: lostForGood(bot, message), spot: { x, y, z, dimension: bot.game.dimension, age: 0, deaths: 0, failures: 0 } }
  }
  const diedOnTheWay = (key) => {
    const spot = dropped().find((s) => keyOf(s) === key)
    if (!spot) return
    if (spot.deaths + 1 < MAX_DEATHS) return note(spot, { deaths: spot.deaths + 1 })
    forget(spot)
    say(`I've died ${MAX_DEATHS} times trying to get my things back from ${at(spot)}: leaving them there`)
  }
  let told = false
  bot._client.on('death_combat_event', (packet) => { told = true; died(packet.message) })
  bot.on('death', () => { if (!told) died(null); told = false })

  let was = null
  bot.on('time', () => {
    const { age } = bot.time
    const passed = was === null ? 0 : Math.max(age - was, 0)
    was = age
    if (passed === 0 || !bot.entity) return
    if (last) last.spot.age += passed
    const ticking = dropped().filter((spot) => clockRuns(bot, spot))
    if (ticking.length === 0) return
    for (const spot of ticking) {
      if (spot.age + passed < THEY_LAST) note(spot, { age: spot.age + passed })
      else {
        forget(spot)
        say(`My things at ${at(spot)} are gone by now: it's been 5 minutes`)
      }
    }
  })

  const settle = async () => {
    if (!last) return thingsToFetch(bot) !== null
    await sleep(INVENTORY_COMES_MS)
    if (!last) return thingsToFetch(bot) !== null
    const { spot, items, gone } = last
    last = null
    const kept = countOf(carried(bot)) >= countOf(items) / 2 // (keep_inventory)
    if (kept || !worthFetching(items)) return thingsToFetch(bot) !== null
    const where = `${at(spot)}${spot.dimension === bot.game.dimension ? '' : ` in ${{ the_nether: 'the Nether', the_end: 'the End' }[spot.dimension] ?? 'the overworld'}`}`
    if (gone) say(`I'm not going back for my things: ${gone}`)
    else if (ageOnArrival(bot, spot) > THEY_LAST) say(`I'm not going back for my things at ${where}: I can't get there within 5 minutes`)
    else {
      update((all) => [spot, ...all].slice(0, REMEMBER))
      say(`I dropped my things at ${where}: I'll go back for them`)
    }
    return thingsToFetch(bot) !== null
  }
  return { settle }
}

/** Which of our things to go back for now: those whose clock is running first, else the last we lost. Null if there are none. */
export function thingsToFetch (bot) {
  const all = dropped()
  return all.find((spot) => clockRuns(bot, spot)) ?? all[0] ?? null
}

/**
 * Is it time to go back for something? Always, while their clock is running.
 * As long as it isn't, they can wait: for the morning, or till we've eaten.
 */
export function shouldFetch (bot) {
  const spot = thingsToFetch(bot)
  if (!spot) return false
  return clockRuns(bot, spot) || !(isNight(bot) || (bot.food <= STARVING && foodSupply(bot) === 0))
}

/** Go back for the things we dropped when we died. */
export async function fetchThings (bot, { signal, log = () => {}, say = log } = {}) {
  const spot = thingsToFetch(bot)
  if (!spot) return
  const pos = posOf(spot)
  if (ageOnArrival(bot, spot) > THEY_LAST) {
    forget(spot)
    say(`I can't get back to my things at ${at(pos)} within their 5 minutes: leaving them`)
    return
  }
  // Their time's up while we're still on our way: stop.
  const tooLate = new AbortController()
  const stopMoving = () => bot.pathfinder.setGoal(null)
  // (Counted before we're there: it had walked over all of it by the time it looked, and said it was gone.)
  const last = trips.get(bot)
  const trip = last?.key === keyOf(spot) ? last : { key: keyOf(spot), had: countOf(carried(bot)) }
  trips.set(bot, trip)
  const check = () => {
    trip.at = Date.now()
    if (!dropped().some((s) => keyOf(s) === keyOf(spot))) tooLate.abort()
  }
  tooLate.signal.addEventListener('abort', stopMoving, { once: true })
  bot.on('time', check)
  check()
  const opts = { signal: AbortSignal.any([signal, tooLate.signal].filter(Boolean)), log, say: log }
  try {
    await goToDimension(bot, spot.dimension, opts)
    await journeyTo(bot, pos, { ...opts, what: 'my things', near: IN_SIGHT, timeLimit: TRIP_LIMIT_MS })
    await bot.waitForChunksToLoad?.()
    await sleep(INVENTORY_COMES_MS, opts.signal) // (they show up a moment after the ground does)
    // (We see them through rock too: none there, and there's no need to dig down to it.)
    if (dropsNear(bot, pos, SCATTERED).length > 0) {
      if (bot.entity.position.distanceTo(pos) > IN_SIGHT / 2) {
        await approach(bot, pos, { ...opts, near: IN_SIGHT / 2 }).catch((err) => {
          opts.signal.throwIfAborted()
          log(`Couldn't get right up to my things: ${err.message}`)
        })
      }
      await pickUpDrops(bot, pos, { signal: opts.signal, radius: SCATTERED, timeLimit: TO_PICK_THEM_UP_MS })
    }
    const got = countOf(carried(bot)) - trip.had
    const left = dropsNear(bot, pos, SCATTERED).length
    if (got <= 0 && left > 0) throw new Error("I can't get at my things")
    forget(spot)
    trips.delete(bot)
    say(got > 0 ? `Got my things back${left > 0 ? ', most of them' : ''}` : `My things aren't at ${at(pos)} any more`)
  } catch (err) {
    signal?.throwIfAborted()
    if (tooLate.signal.aborted) return // (said so already)
    if (spot.failures + 1 < MAX_FAILURES) note(spot, { failures: spot.failures + 1 })
    else {
      forget(spot)
      say(`I can't get to my things at ${at(pos)}: leaving them there`)
    }
    throw err
  } finally {
    bot.removeListener('time', check)
    tooLate.signal.removeEventListener('abort', stopMoving)
  }
}

// To the dimension they're in. From one side to the other that's by way of the overworld.
async function goToDimension (bot, dimension, opts) {
  const here = () => bot.game.dimension
  if (here() === dimension) return
  if (here() === 'the_nether') await goHome(bot, opts)
  if (here() === 'the_end') await leaveEnd(bot, opts)
  if (dimension === 'the_nether') await goToNether(bot, opts)
  if (dimension === 'the_end') {
    if (!endState().open) throw new Error("I don't know of an open End portal")
    await goToEnd(bot, opts)
  }
}

