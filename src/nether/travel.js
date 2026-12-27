// Going through Nether portals, and finding the way back.
//
// The bot remembers the portal it used in each dimension, in a small file
// (.endeavor/state.json), so after a restart in the Nether it still knows
// where home is.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitFor, sleep, at, whereTo } from '../util.js'
import { journeyTo } from '../skills/journey.js'
import { approach } from '../skills/collect.js'

const { goals } = pathfinderPkg
const STATE_FILE = process.env.ENDEAVOR_STATE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.endeavor', 'state.json')
const PORTAL_SEARCH = 64
const TRAVEL_TIME_LIMIT_MS = 20_000 // standing in a portal takes 4 seconds; loading the other side, a few more
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]

export function loadState () {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return {}
  }
}

function saveState (state) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n')
}

/** What we know about the End: { sightings, stronghold, portal, empty, bed, open, slain } (see src/end/). */
export const endState = () => loadState().end ?? {}

/** Remember something about the End, on top of what we know already. */
export function noteEnd (more) {
  const state = loadState()
  state.end = { ...state.end, ...more }
  saveState(state)
}

/** Remember the portal at `pos` in the dimension we're in. */
export function rememberPortal (bot, pos) {
  const state = loadState()
  state.portals = { ...state.portals, [bot.game.dimension]: { x: pos.x, y: pos.y, z: pos.z } }
  saveState(state)
}

/** The portal we remember in this dimension, if any. */
export function rememberedPortal (bot) {
  const p = loadState().portals?.[bot.game.dimension]
  return p ? new Vec3(p.x, p.y, p.z) : null
}

/** Remember a place in this dimension by name (a blaze spawner, a warped forest), for next time. */
export function rememberPlace (bot, name, pos) {
  const state = loadState()
  const here = { ...state.places?.[bot.game.dimension], [name]: { x: pos.x, y: pos.y, z: pos.z } }
  state.places = { ...state.places, [bot.game.dimension]: here }
  saveState(state)
}

/** Forget a place in this dimension (it isn't there any more). */
export function forgetPlace (bot, name) {
  const state = loadState()
  if (!state.places?.[bot.game.dimension]?.[name]) return
  delete state.places[bot.game.dimension][name]
  saveState(state)
}

/** A place we remember in this dimension, or null. */
export function recallPlace (bot, name) {
  const p = loadState().places?.[bot.game.dimension]?.[name]
  return p ? new Vec3(p.x, p.y, p.z) : null
}

/**
 * A portal block to go through: the nearest one in sight, else the one we
 * remember here. Always the bottom one, that we can stand in: coming from
 * above, the nearest was the top one, and the bot stood up on the frame
 * waiting for it to work.
 */
export function findPortal (bot) {
  const id = bot.registry.blocksByName.nether_portal.id
  let spot = bot.findBlock({ matching: id, maxDistance: PORTAL_SEARCH })?.position ?? rememberedPortal(bot)
  while (spot && bot.blockAt(spot.offset(0, -1, 0))?.type === id) spot = spot.offset(0, -1, 0)
  return spot
}

/**
 * Walk into a portal and wait to come out on the other side. Resolves to the
 * dimension we're in then. Steps out of the portal at once on arrival (left
 * standing in it, the bot would be sent straight back).
 */
export async function travelThroughPortal (bot, { signal, log = () => {}, say = log, timeLimit = TRAVEL_TIME_LIMIT_MS } = {}) {
  let portal = findPortal(bot)
  if (!portal) throw new Error("I can't find a Nether portal")
  const from = bot.game.dimension
  await journeyTo(bot, portal, { what: 'the portal', signal, log, say })
  portal = findPortal(bot) // (we may only have remembered roughly where it was)
  log(`Going through the portal at ${at(portal)}, ${whereTo(bot.entity.position, portal)}`)
  rememberPortal(bot, portal)
  await reachPortal(bot, portal, { signal, log })
  // Into the portal block itself (it has no collision, so just walk in).
  bot.pathfinder.setGoal(new goals.GoalBlock(portal.x, portal.y, portal.z))
  try {
    if (!(await waitFor(bot, () => bot.game.dimension !== from, timeLimit, signal))) {
      throw new Error("The portal didn't take me anywhere")
    }
  } finally {
    bot.pathfinder.setGoal(null)
  }
  signal?.throwIfAborted()
  await sleep(1000) // the new side's chunks arrive just after
  await bot.waitForChunksToLoad?.()
  const arrived = bot.entity.position.floored()
  rememberPortal(bot, arrived)
  log(`Arrived in ${bot.game.dimension} at ${arrived}`)
  await stepOutOfPortal(bot)
  return bot.game.dimension
}

// The last bit: the pathfinder, or if it can't work out the whole way (a
// portal deep underground), dig toward it a few blocks at a time first.
async function reachPortal (bot, portal, { signal, log }) {
  const goal = new goals.GoalNear(portal.x, portal.y, portal.z, 2)
  try {
    return await bot.pathfinder.goto(goal)
  } catch (err) {
    signal?.throwIfAborted()
    if (err.name !== 'Timeout' && err.name !== 'NoPath') throw err
  }
  await approach(bot, portal, { signal, log, near: 6 })
  await bot.pathfinder.goto(goal)
}

// Out of the portal onto solid ground beside it.
async function stepOutOfPortal (bot) {
  const portalId = bot.registry.blocksByName.nether_portal.id
  const feet = bot.entity.position.floored()
  if (bot.blockAt(feet)?.type !== portalId) return
  for (const distance of [1, 2]) {
    for (const side of SIDES) {
      const spot = feet.plus(side.scaled(distance))
      const free = (p) => bot.blockAt(p)?.boundingBox === 'empty' && bot.blockAt(p)?.type !== portalId && bot.blockAt(p)?.name !== 'lava'
      if (!free(spot) || !free(spot.offset(0, 1, 0)) || bot.blockAt(spot.offset(0, -1, 0))?.boundingBox !== 'block') continue
      try {
        await bot.pathfinder.goto(new goals.GoalBlock(spot.x, spot.y, spot.z))
        return
      } catch {}
    }
  }
}

/** To the Nether (through a portal here). */
export async function goToNether (bot, opts = {}) {
  if (bot.game.dimension === 'the_nether') return
  if ((await travelThroughPortal(bot, opts)) !== 'the_nether') throw new Error("That portal didn't go to the Nether")
}

/** Back to the overworld, through the portal we came by. */
export async function goHome (bot, opts = {}) {
  if (bot.game.dimension === 'overworld') return
  if (bot.game.dimension !== 'the_nether') throw new Error(`I don't know the way home from ${bot.game.dimension}`)
  await travelThroughPortal(bot, opts)
}

