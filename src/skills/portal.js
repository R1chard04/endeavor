// A Nether portal: a frame of obsidian 4 wide and 5 tall, lit with flint
// and steel. Only the 10 edge blocks have to be obsidian; the corners can be
// anything (or nothing). The bot builds it standing in front of it.

import { Vec3 } from 'vec3'
import { countItem } from './inventory.js'
import { obtain } from './obtain.js'
import { collect } from './collect.js'
import { SCAFFOLDING } from '../movement.js'
import { waitFor } from '../util.js'
import { currentWorld } from '../state.js'

export const OBSIDIAN_NEEDED = 10
const CORNER_BLOCKS = 2
// Cells as [across, up] from the bottom-left corner, which sits in the floor.
// The frame in the order it's built: each block rests on, or against, one already there.
const FRAME = [[1, 0], [2, 0], [0, 1], [0, 2], [0, 3], [3, 1], [3, 2], [3, 3], [1, 4], [2, 4]]
const INSIDE = [[1, 1], [2, 1], [1, 2], [2, 2], [1, 3], [2, 3]]
const TOP_CORNERS = [[0, 4], [3, 4]] // the top row is placed against these
const BOTTOM_CORNERS = [[0, 0], [3, 0]] // the sides stand on these
const FACINGS = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
const FALLING = new Set(['sand', 'red_sand', 'gravel'])

let builtIn // the world we built a portal in: it stays there, also after reconnecting (but that may be to another world)

/** Is there a portal: one we built, or a lit one nearby? */
export function hasPortal (bot) {
  return builtIn === currentWorld() || Boolean(bot.findBlock({ matching: bot.registry.blocksByName.nether_portal.id, maxDistance: 64 }))
}

/**
 * Where the frame goes if we face `facing`: its plane two blocks ahead,
 * centered on us, its bottom row level with the floor we stand on.
 */
export function layout (feet, facing) {
  const across = new Vec3(-facing.z, 0, facing.x)
  const corner = feet.plus(facing.scaled(2)).minus(across).offset(0, -1, 0)
  const at = ([i, j]) => corner.plus(across.scaled(i)).offset(0, j, 0)
  return {
    facing,
    across,
    at,
    frame: FRAME.map(at),
    inside: INSIDE.map(at),
    // The way in: the two cells in front of the opening, feet and head height.
    front: [[1, 1], [2, 1], [1, 2], [2, 2]].map(([i, j]) => at([i, j]).minus(facing))
  }
}

/**
 * The best way to face to build here: the frame and the space inside and in
 * front are all diggable (no liquid, nothing unbreakable, no portal), there's
 * floor to build on, and no sand or gravel above that would fall in. Least
 * digging wins. Null if no way works.
 */
export function chooseSite (bot) {
  const feet = bot.entity.position.floored()
  let best = null
  for (const facing of FACINGS) {
    const site = layout(feet, facing)
    const toClear = [...site.inside, ...site.front]
    const cells = [...site.frame, ...toClear, ...[...TOP_CORNERS, ...BOTTOM_CORNERS].map(site.at)]
    if (!cells.every((p) => workable(bot.blockAt(p)))) continue
    // Floor under the bottom row and the bottom corners (the sides stand on those).
    const floor = [[1, -1], [2, -1], [0, -1], [3, -1]].map(site.at)
    if (!floor.every((p) => bot.blockAt(p)?.boundingBox === 'block')) continue
    const above = [0, 1, 2, 3].map((i) => site.at([i, 5]))
    if (above.some((p) => FALLING.has(bot.blockAt(p)?.name))) continue
    const digs = [...site.frame, ...toClear].filter((p) => solid(bot.blockAt(p)) && bot.blockAt(p).name !== 'obsidian').length
    if (!best || digs < best.digs) best = { ...site, digs }
  }
  return best
}

const solid = (b) => b && b.name !== 'air' && b.name !== 'cave_air'
const workable = (b) => b && !['water', 'lava', 'nether_portal', 'bedrock'].includes(b.name) &&
  (!solid(b) || b.name === 'obsidian' || (b.diggable && b.hardness !== null))

/** How many obsidian building here takes (what the frame doesn't already have). */
export function obsidianFor (bot, site) {
  return site.frame.filter((p) => bot.blockAt(p)?.name !== 'obsidian').length
}

/** Get the materials if we don't have them, then build and light a portal. */
export async function makePortal (bot, gather, opts = {}) {
  const { say = () => {} } = opts
  if (countItem(bot, 'flint_and_steel') === 0) await obtain(bot, gather, 'flint_and_steel', 1, opts)
  if (countItem(bot, 'obsidian') < OBSIDIAN_NEEDED) {
    // Obsidian is mostly made from lava, which takes a spare bucket next to the water one.
    if (countItem(bot, 'bucket') === 0) await obtain(bot, gather, 'bucket', 1, opts)
    await obtain(bot, gather, 'obsidian', OBSIDIAN_NEEDED, opts)
  }
  // Corners (any block): walking about, the bot may have used its last
  // blocks as stepping stones by now.
  const fillers = bot.inventory.items().filter((i) => SCAFFOLDING.includes(i.name)).reduce((n, i) => n + i.count, 0)
  if (fillers < CORNER_BLOCKS) await collect(bot, gather, ['dirt', 'cobblestone'], CORNER_BLOCKS - fillers, opts)
  const portal = await buildPortal(bot, opts)
  say(`Built a Nether portal at ${portal}`)
  return portal
}

/** Build the frame in front of us and light it. Resolves to a position inside the portal. */
export async function buildPortal (bot, { signal, log = () => {} } = {}) {
  const site = chooseSite(bot)
  if (!site) throw new Error("There's no room to build a portal here")
  const need = obsidianFor(bot, site)
  if (countItem(bot, 'obsidian') < need) throw new Error(`I need ${need} obsidian for the portal, and I have ${countItem(bot, 'obsidian')}`)
  log(`Building a portal facing ${site.facing}`)

  // Clear the inside and the way in first, then the frame's cells, top down
  // (so nothing is left hanging to fall in).
  const byHeight = (a, b) => b.y - a.y
  for (const pos of [...site.inside, ...site.front, ...site.frame].sort(byHeight)) {
    signal?.throwIfAborted()
    const block = bot.blockAt(pos)
    if (!solid(block) || block.name === 'obsidian' && site.frame.some((p) => p.equals(pos))) continue
    if (block.boundingBox === 'block' || block.diggable) {
      await bot.tool.equipForBlock(block)
      await bot.dig(block)
    }
  }

  // The bottom corners hold the sides up; the top corners hold the top row.
  for (const pos of BOTTOM_CORNERS.map(site.at)) if (!solid(bot.blockAt(pos))) await place(bot, filler(bot), pos)
  for (const pos of site.frame) {
    signal?.throwIfAborted()
    const [i, j] = cellOf(site, pos)
    if (j === 4) {
      const corner = site.at(i === 1 ? [0, 4] : [3, 4])
      if (!solid(bot.blockAt(corner))) await place(bot, filler(bot), corner)
    }
    if (bot.blockAt(pos)?.name !== 'obsidian') await place(bot, 'obsidian', pos)
  }

  // Light it: fire on top of the bottom row fills the frame with portal.
  const lighter = bot.inventory.items().find((i) => i.name === 'flint_and_steel')
  if (!lighter) throw new Error("I don't have a flint and steel to light it")
  await bot.equip(lighter, 'hand')
  const inside = site.at([1, 1])
  await bot.activateBlock(bot.blockAt(site.at([1, 0])), new Vec3(0, 1, 0))
  if (!(await waitFor(bot, () => bot.blockAt(inside)?.name === 'nether_portal', 2000))) {
    throw new Error("The portal didn't light: something's wrong with the frame")
  }
  builtIn = currentWorld()
  return inside
}

function cellOf (site, pos) {
  const d = pos.minus(site.at([0, 0]))
  return [d.x * site.across.x + d.z * site.across.z, d.y]
}

// A block to put in a corner: any building block but obsidian.
function filler (bot) {
  const item = bot.inventory.items().find((i) => SCAFFOLDING.includes(i.name))
  if (!item) throw new Error('I need a block (dirt, cobblestone...) for the corners of the portal')
  return item.name
}

// Put a block into the empty cell `pos`, against any solid neighbor.
async function place (bot, itemName, pos) {
  const item = bot.inventory.items().find((i) => i.name === itemName)
  if (!item) throw new Error(`I ran out of ${itemName}`)
  await bot.equip(item, 'hand')
  for (const face of [new Vec3(0, -1, 0), ...FACINGS, new Vec3(0, 1, 0)]) {
    const against = bot.blockAt(pos.plus(face))
    if (against?.boundingBox !== 'block') continue
    try {
      await bot.placeBlock(against, face.scaled(-1))
    } catch {
      // placeBlock sometimes times out even though the block went down; check below.
    }
    if (bot.blockAt(pos)?.name === itemName) return
  }
  throw new Error(`I couldn't place ${itemName} at ${pos}`)
}
