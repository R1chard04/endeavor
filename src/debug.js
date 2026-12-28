import { isOurJunk } from './skills/drops.js'
import { touchesLava } from './skills/lava.js'

// Extra logging for finding out what went wrong (ENDEAVOR_DEBUG_FIGHT=1; the live tests turn it on).

/** What each hit was made with, and how long it took to pick things up after a kill. */
export function logFights (bot, log) {
  let killedAt = null
  const attack = bot.attack.bind(bot)
  bot.attack = (mob, ...rest) => {
    log(`fight: hit ${mob.name} with ${bot.heldItem?.name ?? 'nothing'}`)
    return attack(mob, ...rest)
  }
  bot.on('entityDead', (mob) => {
    if (mob === bot.entity || mob.type === 'player') return
    killedAt = Date.now()
    log(`fight: ${mob.name} died`)
  })
  bot.on('playerCollect', (collector, item) => {
    if (collector === bot.entity && isOurJunk(bot, item)) log(`junk: picked my ${item.getDroppedItem?.()?.count ?? ''} ${item.getDroppedItem?.()?.name ?? 'junk'} back up, from ${item.position} (I'm at ${bot.entity.position})`)
    if (collector !== bot.entity || !killedAt) return
    log(`fight: picked up ${item.getDroppedItem?.()?.name ?? 'something'}, ${((Date.now() - killedAt) / 1000).toFixed(1)}s after the kill`)
  })
}

const TICKS_KEPT = 30 // a second and a half
const LONG_FALL = 3 // more than this hurts
const STILL_TICKS = 80 // four seconds in the same spot, partway along a route
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']

/**
 * Like a plane's flight recorder: after a fall that hurts, getting into
 * lava, or coming to a stop partway along a route, log what led up to it (where it was each tick, the keys it pressed,
 * its route, and the blocks that changed around it).
 */
export function recordAccidents (bot, log) {
  let ticks = []
  let route = []
  let drops = [] // where the route takes us down further than LONG_FALL, on purpose
  let events = []
  let highest = null // since it left the ground
  let wasInLava = false
  let wasOnFire = false
  const at = (p) => `${p.x},${p.y},${p.z}`
  const steps = (path, n = 4) => path.slice(0, n).map((m) => `${at(m)}${m.toBreak.length ? ` dig ${m.toBreak.map(at).join('+')}` : ''}${m.toPlace.length ? ' place' : ''}`).join(' > ')
  bot.on('path_update', (r) => {
    route = r.path
    drops = r.path.filter((m, i) => (r.path[i - 1] ?? bot.entity.position).y - m.y > LONG_FALL).map((m) => ({ x: m.x, y: m.y, z: m.z }))
    events.push(`route (${r.status}, ${r.path.length} steps): ${steps(r.path)}`)
  })
  bot.on('path_reset', (reason) => events.push(`route dropped: ${reason}`))
  bot.on('blockUpdate', (before, after) => {
    if (!before || !after || before.type === after.type || !bot.entity || after.position.distanceTo(bot.entity.position) > 5) return
    events.push(`${at(after.position)} ${before.name} -> ${after.name}`)
  })
  // Standing still with steps of a route left to take.
  let stillAt = null
  let stillTicks = 0
  const watchForStops = () => {
    const p = bot.entity.position
    if (!bot.pathfinder?.goal || !route.length || !stillAt || stillAt.distanceTo(p) > 0.05) {
      stillAt = p.clone()
      stillTicks = 0
      return
    }
    if (++stillTicks !== STILL_TICKS) return
    const finder = bot.pathfinder
    const near = [-1, 0, 1].map((dy) => [-1, 0, 1].map((dz) => [-1, 0, 1].map((dx) => bot.blockAt(p.offset(dx, dy, dz))?.name ?? '?').join(',')).join(' / ')).join(' || ')
    report(`standing still at ${p}, goal ${finder.goal.constructor.name}${finder.isBuilding() ? ', building' : ''}${finder.isMining() ? ', digging' : ''}, looking ${bot.entity.yaw.toFixed(2)},${bot.entity.pitch.toFixed(2)}, holding ${bot.heldItem?.name}; route: ${steps(route)}; blocks by y, z, x: ${near}`)
  }
  const report = (what) => {
    log(`accident: ${what}`)
    for (const t of ticks) log(`accident:   ${t}`)
    ticks = []
  }
  bot.on('physicsTick', () => {
    if (!bot.entity) return
    const { position: p, onGround, isInWater } = bot.entity
    const isInLava = touchesLava(bot)
    const keys = KEYS.filter((key) => bot.getControlState(key)).join('+') || '-'
    watchForStops()
    ticks.push(`${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} ${onGround ? 'ground' : 'air'} ${keys} next ${steps(route, 1) || '-'}${events.length ? ` | ${events.join(' | ')}` : ''}`)
    events = []
    if (ticks.length > TICKS_KEPT) ticks.shift()
    if (isInLava && !wasInLava) report('got into lava')
    wasInLava = isInLava
    // (Set alight: by flames, a blaze, or lava our own physics didn't think we touched.)
    const flags = bot.entity.metadata?.[0]
    const onFire = typeof flags === 'number' && (flags & 0x01) !== 0
    if (onFire && !wasOnFire) report('caught fire')
    wasOnFire = onFire
    if (!onGround && !isInWater && !isInLava) highest = Math.max(highest ?? -Infinity, p.y)
    else {
      if (onGround && highest !== null && highest - p.y > LONG_FALL + 0.5) {
        const planned = drops.some((d) => Math.abs(d.y - p.y) < 0.6 && Math.hypot(d.x - p.x, d.z - p.z) < 1)
        if (planned) log(`Dropped ${(highest - p.y).toFixed(1)} blocks, as the route had planned`)
        else report(`fell ${(highest - p.y).toFixed(1)} blocks`)
      }
      highest = null
    }
  })
}
