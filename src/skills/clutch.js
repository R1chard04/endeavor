// Falling a long way with a water bucket: pour it out under us just before we
// land. Water breaks any fall. (Not in the Nether, where it dries up.)

import { Vec3 } from 'vec3'
import { notePoured, waterWorks } from './buckets.js'
import { sleep, at } from '../util.js'

const FASTEST = 4.5 // blocks a tick
const FALLEN = 5 // blocks: a fall this long already (3 don't hurt) is worth it
const REACH_DOWN = 2.85 // feet to the ground: a bucket reaches 4.5 blocks from our eyes
const LOOK = 48 // blocks down to look for the ground
const SCOOP_AFTER_MS = 400
const DOWN = -Math.PI / 2

const solid = (bot, pos) => bot.blockAt(pos, false)?.boundingBox === 'block'

/** How far below our feet the ground we'll land on is, or Infinity. */
export function groundBelow (bot) {
  const { x, y, z } = bot.entity.position
  const corners = [[-0.29, -0.29], [0.29, -0.29], [-0.29, 0.29], [0.29, 0.29]].map(([dx, dz]) => [Math.floor(x + dx), Math.floor(z + dz)])
  for (let cy = Math.floor(y - 0.01); cy >= y - LOOK; cy--) {
    if (corners.some(([cx, cz]) => solid(bot, new Vec3(cx, cy, cz)))) return y - (cy + 1)
  }
  return Infinity
}

/** Watch for long falls, and pour the bucket out at the last moment. */
export function clutchFalls (bot, { log = () => {} } = {}) {
  let top = null // how high up this fall began
  let poured = false
  // How far below us the ground was a tick ago: that's where the server still
  // has us, since a tick's move is sent after this runs. Falling a block and a
  // half a tick, going by where we are now misses the ground (it did, live).
  let before = Infinity
  const over = () => { top = null; poured = false; before = Infinity }
  let lastY = null
  bot.on('physicsTick', () => {
    const { entity } = bot
    if (!entity) return
    // Moved further in a tick than anything falls: teleported, or into another dimension.
    const jumped = lastY !== null && Math.abs(entity.position.y - lastY) > FASTEST
    lastY = entity.position.y
    if (jumped || entity.isInWater || entity.isInLava || entity.vehicle?.isValid) return over()
    const landed = entity.onGround
    if (landed && top === null) return
    top = Math.max(top ?? entity.position.y, entity.position.y)
    const fallen = top - entity.position.y
    const bucket = bot.inventory.items().find((i) => i.name === 'water_bucket')
    if (!poured && bucket && fallen >= FALLEN && (landed || entity.velocity.y < 0) && waterWorks(bot)) {
      const below = landed ? 0 : groundBelow(bot)
      const seen = before
      before = below
      if (below !== Infinity) {
        if (bot.heldItem?.name === 'water_bucket') {
          bot.look(entity.yaw, DOWN, true)
          // (Even on the tick we land: the server hasn't heard of that yet.)
          if (seen <= REACH_DOWN) {
            poured = true
            notePoured(bot, entity.position.offset(0, -below, 0)) // (if we don't get it back below, a reflex does)
            bot.activateItem()
            log(`Fell ${(fallen + below).toFixed(0)} blocks: poured my water out under me at ${at(entity.position)}`)
            scoop(bot).catch(() => {})
          }
        } else if (!landed) {
          bot.equip(bucket, 'hand').catch(() => {})
        }
      }
    }
    if (landed) over()
  })
}

// Take the water back up, once we're down in it.
async function scoop (bot) {
  await sleep(SCOOP_AFTER_MS)
  for (let i = 0; i < 3 && !bot.inventory.items().some((item) => item.name === 'water_bucket'); i++) {
    const water = bot.findBlock({ matching: bot.registry.blocksByName.water.id, maxDistance: 4, useExtraInfo: (b) => Number(b.getProperties().level) === 0 })
    const bucket = bot.inventory.items().find((item) => item.name === 'bucket')
    if (!water || !bucket) return
    if (bot.heldItem?.name !== 'bucket') await bot.equip(bucket, 'hand')
    await bot.lookAt(water.position.offset(0.5, 0.5, 0.5), true)
    bot.activateItem()
    await sleep(300)
  }
}
