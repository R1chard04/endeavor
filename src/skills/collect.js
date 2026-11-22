// Collect items by finding the blocks that drop them, walking over, breaking
// them and picking up the drops. Stage 1 (wood) is this skill on its own.

import { countItem } from './inventory.js'
import { explore } from './explore.js'
import { lightUpIfDark } from './light.js'
import { castObsidian, canCastObsidian } from './obsidian.js'
import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'

const { goals } = pathfinderPkg

const SEARCH_RADIUS = 64
const MAX_EXPLORES = 6
const TARGET_TIME_LIMIT_MS = 90_000 // digging down to deep ore can legitimately take a while
const DESCEND_TIME_LIMIT_MS = 4 * 60_000 // digging down 100+ blocks
const MAX_CAST_FAILURES = 3
// A block further than this (deep ore, through solid rock) is dug toward in
// short legs first: planning a dig route 60 blocks long all at once runs out
// of time, since digging costs far more than the pathfinder's distance guess.
const FAR = 16
const LEG = 8
const LEG_TIME_LIMIT_MS = 60_000
const APPROACH_TIME_LIMIT_MS = 6 * 60_000

/**
 * Collect `count` more of any of `items`.
 *
 * @param {object} bot
 * @param {object} gather - from buildGatherData(): which blocks drop which items
 * @param {string[]} items - e.g. ['oak_log'] or every log type
 * @param {number} count
 */
export async function collect (bot, gather, items, count, { signal, log = () => {} } = {}) {
  const blockNames = [...new Set(items.flatMap((item) => gather.sources.get(item) ?? []))]
  if (blockNames.length === 0) throw new Error(`I don't know where ${items.join(' / ')} comes from`)
  const blockIds = blockNames.map((name) => bot.registry.blocksByName[name].id)
  const what = items.length > 1
    ? (gather.groups.get(items[0])?.label ?? items.join(' / '))
    : bot.registry.itemsByName[items[0]].displayName

  const target = countItem(bot, items) + count
  const skipped = new Set() // blocks we tried and failed to get (too high, no path...)
  let explores = 0
  let descended = false
  let castFailures = 0
  const lavaOutOfReach = new Set()
  const depth = Math.min(...items.map((item) => gather.depths?.get(item) ?? Infinity))

  while (countItem(bot, items) < target) {
    signal?.throwIfAborted()

    const block = findNearest(bot, blockIds, skipped)
    // No obsidian about: make some from lava.
    if (!block && items.includes('obsidian') && castFailures < MAX_CAST_FAILURES && canCastObsidian(bot, lavaOutOfReach)) {
      try {
        if (await castObsidian(bot, { signal, log, skip: lavaOutOfReach })) castFailures = 0
        else castFailures++
      } catch (err) {
        signal?.throwIfAborted()
        castFailures++
        log(`Couldn't make obsidian: ${err.message}`)
      }
      continue
    }
    // Found deep down (diamonds, lava): go down there before wandering about up here.
    if (!block && !descended && bot.entity.position.y > depth + 8) {
      descended = true
      log(`No ${what} in sight. Digging down to y = ${depth} to look`)
      await goDown(bot, depth, signal)
      continue
    }
    if (!block) {
      if (explores >= MAX_EXPLORES) throw new Error(`I couldn't find any ${what} around here`)
      explores++
      log(`No ${what} in sight. Exploring (${explores}/${MAX_EXPLORES})...`)
      await explore(bot, { signal })
      continue
    }

    const before = countItem(bot, items)
    // For a tree or an ore vein, take every touching block of the same kind in one go.
    const targets = gather.logs.includes(block.name) || block.name.endsWith('_ore')
      ? bot.collectBlock.findFromVein(block, target - before, 12)
      : [block]
    log(`Going for ${targets.length} ${block.name} at ${block.position}`)

    try {
      if (block.position.distanceTo(bot.entity.position) > FAR) await approach(bot, block.position, { signal, log })
      await collectWithTimeout(bot, targets, signal)
    } catch (err) {
      signal?.throwIfAborted()
      log(`Couldn't reach the ${block.name} at ${block.position}: ${err.message}`)
    }
    await lightUpIfDark(bot, { log }) // underground: keep monsters from spawning around us

    if (countItem(bot, items) > before) {
      explores = 0
    } else {
      skipped.add(block.position.toString())
    }
  }
}

// The collectblock plugin can occasionally hang (seen live: no error, no
// movement, for minutes). Give each attempt a time limit, and stop waiting
// right away if our task is cancelled.
async function collectWithTimeout (bot, targets, signal) {
  let timer
  let onAbort
  const giveUp = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('it was taking too long')), TARGET_TIME_LIMIT_MS)
    onAbort = () => reject(signal.reason ?? new Error('stopped'))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([bot.collectBlock.collect(targets, { ignoreNoPath: true }), giveUp])
  } catch (err) {
    abandonCollect(bot)
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

// Dig down to about `y`, slanting like a staircase (the pathfinder finds
// each leg, never next to lava). Getting partway down still shows us more.
async function goDown (bot, y, signal) {
  const { x, z } = bot.entity.position
  const below = new Vec3(Math.floor(x) + LEG, y, Math.floor(z))
  await approach(bot, below, { signal, near: 4, timeLimit: DESCEND_TIME_LIMIT_MS }).catch((err) => {
    signal?.throwIfAborted()
    return err
  })
}

/**
 * Get within `near` blocks of `target`, a leg of LEG blocks at a time
 * (shorter if a leg is blocked). Throws if we stop getting closer.
 */
export async function approach (bot, target, { signal, log = () => {}, near = FAR / 2, timeLimit = APPROACH_TIME_LIMIT_MS } = {}) {
  const until = Date.now() + timeLimit
  log(`Digging toward ${target}`)
  while (bot.entity.position.distanceTo(target) > near) {
    signal?.throwIfAborted()
    if (Date.now() > until) throw new Error('it was taking too long')
    const from = bot.entity.position.clone()
    let moved = false
    for (const length of [LEG, LEG / 2]) {
      const way = target.minus(from)
      const step = way.scaled(Math.min(1, length / way.norm()))
      const leg = from.plus(step).floored()
      // (stop() only takes effect at the next step of the route, which a stuck bot never reaches.)
      const timer = setTimeout(() => bot.pathfinder.setGoal(null), LEG_TIME_LIMIT_MS)
      try {
        await bot.pathfinder.goto(new goals.GoalNear(leg.x, leg.y, leg.z, 1))
      } catch (err) {
        signal?.throwIfAborted()
        if (!['NoPath', 'Timeout', 'PathStopped', 'GoalChanged'].includes(err.name)) throw err
      } finally {
        clearTimeout(timer)
      }
      if (bot.entity.position.distanceTo(target) < from.distanceTo(target) - 1) {
        moved = true
        break
      }
    }
    if (!moved) throw new Error(`I couldn't dig my way any closer to ${target}`)
  }
}

/** Unstick the collectblock plugin: stop moving and digging, and forget its targets. */
export function abandonCollect (bot) {
  bot.pathfinder.stop()
  try { bot.stopDigging() } catch {}
  bot.collectBlock.targets.clear()
  bot.emit('collectBlock_finished') // release anyone waiting on the stuck collect
}

function findNearest (bot, blockIds, skipped) {
  let positions = bot.findBlocks({ matching: blockIds, maxDistance: SEARCH_RADIUS, count: 64 })
  // findBlocks stops once the nearest chunk sections give it enough, which
  // misses closer blocks just across a section border (seen live: it went for
  // grass at the foot of a cliff, past dirt right next to it). Look again,
  // everything up to as far as that.
  const farthest = positions.at(-1)
  if (positions.length > 1) {
    const reach = Math.ceil(farthest.distanceTo(bot.entity.position.floored()))
    positions = bot.findBlocks({ matching: blockIds, maxDistance: reach, count: Infinity })
  }
  for (const pos of positions) {
    if (skipped.has(pos.toString())) continue
    const block = bot.blockAt(pos)
    // Ore in a flooded cave means fighting underwater and running out of air
    // (it killed the bot in testing). There's plenty of dry ore; skip it.
    if (block.name.endsWith('_ore') && touches(bot, pos, 'water')) continue
    // Next to lava, the lava runs into the hole and the drop burns in it.
    if (touches(bot, pos, 'lava')) continue
    // Don't take apart a portal.
    if (block.name === 'obsidian' && touches(bot, pos, 'nether_portal')) continue
    return block
  }
  return null
}

function touches (bot, pos, name) {
  const id = bot.registry.blocksByName[name].id
  return [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 2, 0]]
    .some(([dx, dy, dz]) => bot.blockAt(pos.offset(dx, dy, dz))?.type === id)
}
