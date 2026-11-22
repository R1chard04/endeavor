// Survival reflexes: checked twice a second, whatever the bot is doing.
// When one is needed it interrupts the current task, deals with the problem,
// and the task carries on afterwards.
//
//   priority  reflex
//   100       get out of lava (pour a water bucket if we have one)
//    97       put out fire: pour a water bucket, or get out of the flames
//    95       swim up before drowning
//    92       a creeper is about to blow up: raise a shield at it, or sprint away
//    90       run away (badly hurt, or a creeper and no weapon)
//    85       get away from something hurting us that we can't reach
//    80       fight back
//    50       eat
//    20       throw away junk when the inventory is nearly full

import pathfinderPkg from 'mineflayer-pathfinder'
import {
  attack, runFrom, nearestHostile, isHostile, equipWeapon, ARCHERS, REACH,
  hissingCreeper, holdingShield, shieldFrom, escapeCreeper, isHissing, CREEPER_DANGER
} from '../skills/combat.js'
import { keepAfloat, steerAgainstCurrents, holdAgainstCurrents, stopCurrentsWhenStuck, isSubmerged } from '../skills/swimming.js'
import { eat, bestFood } from '../skills/eat.js'
import { douse, hasWaterBucket } from '../skills/buckets.js'
import { wearBestGear } from '../skills/equipment.js'
import { needsTidying, tossJunk } from '../skills/inventory.js'
import { sleep, waitFor } from '../util.js'
import { SCAFFOLDING } from '../movement.js'
import { Vec3 } from 'vec3'

const { goals } = pathfinderPkg
const CHECK_EVERY_MS = 500
const HOUSEKEEPING_MS = 3000
const TIDY_EVERY_MS = 30_000 // (mining also throws junk away as it goes; this is for the rest)
const IGNORE_UNREACHABLE_MS = 30_000 // leave a mob we couldn't reach alone this long
const FIGHT_RANGE = 8 // attack hostile mobs this close
const ALERT_RANGE = 16 // ...or this close if one just hurt us (skeletons shoot from range)
const LOW_HEALTH = 6 // 3 hearts
const LOW_HEALTH_VS_ARCHERS = 10 // 5 hearts
const LOW_AIR = 10 // of 20: surface with plenty of margin (fights underwater ate the rest)
const HUNGRY = 14 // eat below this...
const TOPPED_UP = 18 // ...or below this while hurt, since health only regenerates at 18+
const FIRE_RETRY_MS = 3000 // burning with nothing to put it out: don't keep interrupting the job

export class Reflexes {
  constructor (bot, { tasks, log }) {
    this.bot = bot
    this.tasks = tasks
    this.log = log
    this.lastHurtAt = 0
    this.lastAttacker = null
    this.unreachable = new Map() // mob id -> ignore it until this time
    this.inFlight = null // { priority }
    this.lastTidyAt = 0
    this.fireTriedAt = 0
  }

  start () {
    const bot = this.bot
    keepAfloat(bot)
    steerAgainstCurrents(bot)
    holdAgainstCurrents(bot)
    stopCurrentsWhenStuck(bot, { log: this.log })
    bot.on('entityHurt', (entity, source) => {
      if (entity !== bot.entity) return
      this.lastHurtAt = Date.now()
      if (source) this.lastAttacker = source
    })
    // Right after (re)spawning, state like "in lava" can still be stale for a moment.
    this.spawnedAt = Date.now()
    bot.on('spawn', () => { this.spawnedAt = Date.now() })
    const timer = setInterval(() => this.check(), CHECK_EVERY_MS)
    // Put on any better armor or a shield as soon as we have them. Equipping
    // armor doesn't touch the item in hand, so this needn't interrupt anything.
    const housekeeping = setInterval(() => {
      // Not while a crafting table or furnace is open: moving items then confuses both.
      if (this.inFlight || !bot.entity || bot.health <= 0 || this.dressing || bot.currentWindow) return
      this.dressing = true
      wearBestGear(bot).catch(() => {}).finally(() => { this.dressing = false })
    }, HOUSEKEEPING_MS)
    bot.once('end', () => {
      clearInterval(timer)
      clearInterval(housekeeping)
    })
    // Lava does 4 damage every half second: don't wait for the next check.
    bot.on('physicsTick', () => { if (bot.entity && inLava(bot)) this.check() })
    // Nor for a creeper that just started hissing: it blows up in 1.5 seconds.
    bot.on('entityUpdate', (entity) => {
      if (bot.entity && isHissing(bot, entity) && entity.position.distanceTo(bot.entity.position) <= CREEPER_DANGER) this.check()
    })
  }

  check () {
    const bot = this.bot
    if (!bot.entity || bot.isSleeping || bot.health <= 0 || Date.now() - this.spawnedAt < 1500) return
    const need = this.mostUrgent()
    if (!need) return
    if (this.inFlight && this.inFlight.priority >= need.priority) return

    const flight = { priority: need.priority }
    this.inFlight = flight
    this.log(`Reflex: ${need.name}`)
    this.tasks.preempt(need.name, need.run, need.priority)
      .catch((err) => this.log(`Reflex ${need.name} failed: ${err.message}`))
      .finally(() => { if (this.inFlight === flight) this.inFlight = null })
  }

  /** The most urgent thing to deal with right now, or null. */
  mostUrgent () {
    const bot = this.bot
    if (inLava(bot)) return { name: 'escape lava', priority: 100, run: (s) => this.escapeLava(s) }
    if (this.shouldPutOutFire()) return { name: 'put out fire', priority: 97, run: (s) => this.putOutFire(s) }
    if (bot.entity.isInWater && bot.oxygenLevel <= LOW_AIR) {
      return { name: 'swim up for air', priority: 95, run: (s) => this.swimUp(s) }
    }

    // A creeper about to blow up comes before anything else that's hostile.
    // (Fighting one means walking up to it, and it starts hissing when close.)
    const creeper = hissingCreeper(bot)
    if (creeper) {
      if (holdingShield(bot)) return { name: 'shield from creeper', priority: 92, run: (s) => shieldFrom(bot, creeper, { signal: s }) }
      return { name: 'run from creeper', priority: 92, run: (s) => escapeCreeper(bot, creeper, { signal: s }) }
    }

    const recentlyHurt = Date.now() - this.lastHurtAt < 3000
    const threat = nearestHostile(bot, recentlyHurt ? ALERT_RANGE : FIGHT_RANGE, (e) => this.outOfReach(e))
    if (threat) {
      const unarmed = !hasWeapon(bot)
      if (bot.health <= retreatAt(bot, threat) || (threat.name === 'creeper' && unarmed)) {
        return { name: `run from ${threat.name}`, priority: 90, run: (s) => this.flee(threat, s) }
      }
      return { name: `fight ${threat.name}`, priority: 80, run: (s) => this.fight(s) }
    }
    // Being hurt by something we can't get at (a drowned throwing tridents
    // from the deep, a skeleton across a river): don't stand there, leave.
    const attacker = this.lastAttacker
    if (recentlyHurt && attacker?.isValid && isHostile(attacker) && this.outOfReach(attacker)) {
      return { name: `get away from ${attacker.name}`, priority: 85, run: (s) => this.flee(attacker, s) }
    }

    const hungry = bot.food <= HUNGRY || (bot.food < TOPPED_UP && bot.health < 20)
    if (hungry && bestFood(bot)) return { name: 'eat', priority: 50, run: () => eat(bot) }

    // At most once a minute: if the junk lands within reach and we pick it
    // back up, this would otherwise loop.
    if (needsTidying(bot) && Date.now() - this.lastTidyAt > TIDY_EVERY_MS && !bot.currentWindow) {
      return { name: 'throw away junk', priority: 20, run: (s) => this.tidy(s) }
    }
    return null
  }

  async tidy (signal) {
    const bot = this.bot
    this.lastTidyAt = Date.now()
    const spot = bot.entity.position.clone()
    const tossed = await tossJunk(bot)
    this.log(`Inventory nearly full: threw away ${tossed} junk blocks`)
    // Dropped items can't be picked up for 2 seconds. Get clear of them by
    // then, or (in a tunnel especially) we'd walk straight back over them.
    const timer = setTimeout(() => bot.pathfinder.stop(), 4000)
    try {
      await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNear(spot.x, spot.y, spot.z, 5)))
    } catch {
      signal?.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
  }

  // Keep fighting until nothing hostile (that we can reach) is close.
  async fight (signal) {
    const bot = this.bot
    await equipWeapon(bot)
    let mob
    while ((mob = nearestHostile(bot, ALERT_RANGE, (e) => this.outOfReach(e)))) {
      signal.throwIfAborted()
      if (bot.health <= retreatAt(bot, mob)) return // the flee reflex takes over
      if (bot.entity.isInWater && bot.oxygenLevel <= LOW_AIR) return // breathe first
      const gone = await attack(bot, mob, { signal, giveUpAfterMs: 20_000 })
      if (!gone && mob.isValid) {
        // Can't get at it (deep under water, across a gap). Chasing it again
        // half a second later would loop forever, so leave it be for a while.
        this.unreachable.set(mob.id, Date.now() + IGNORE_UNREACHABLE_MS)
        this.log(`Can't reach the ${mob.name}; leaving it alone for now`)
      }
    }
  }

  // A mob we recently failed to reach, unless it has come close enough to hit.
  outOfReach (mob) {
    const until = this.unreachable.get(mob.id)
    if (!until) return false
    if (until < Date.now()) {
      this.unreachable.delete(mob.id)
      return false
    }
    // Only take it on again once it's close *and* up out of the water: a mob
    // bobbing at the edge of reach would otherwise flip us back and forth.
    const close = mob.position.distanceTo(this.bot.entity.position) <= REACH + 1
    return !(close && !isSubmerged(this.bot, mob))
  }

  async flee (mob, signal) {
    await runFrom(this.bot, mob, { signal, seconds: 5 })
    // Out of reach for a moment: eat if we can, to start healing.
    if (bestFood(this.bot)) await eat(this.bot).catch(() => {})
  }

  // Lava kills in a couple of seconds, too fast to wait for the pathfinder:
  // steer straight at the nearest safe spot and sprint-jump until we're out.
  async escapeLava (signal) {
    const bot = this.bot
    // Walled in (a hole, often with lava pouring in from above): climb out at
    // once. Pouring water there is no use, the lava keeps coming, and every
    // second in lava costs about 5 health (it spent 3 seconds pouring water
    // at the bottom of a hole once, and died).
    if (walledIn(bot)) await this.climbOutOfHole(signal)
    if (!inLava(bot)) {
      if (isOnFire(bot)) await this.putOutFire(signal)
      return
    }
    // Standing in still lava (a pool), with a water bucket: pour it at our
    // feet. The lava around turns to stone, and the fire goes out.
    if (hasWaterBucket(bot) && lavaSourceAt(bot, bot.entity.position.floored())) {
      this.log(`In lava with ${Math.round(bot.health)} health: pouring water`)
      await douse(bot, { signal, done: () => !inLava(bot) })
      if (!inLava(bot)) {
        if (isOnFire(bot)) await this.putOutFire(signal)
        return
      }
    }
    const safe = findSafeSpot(bot, 6)
    if (!safe) {
      bot.setControlState('jump', true) // nowhere obvious to go: at least try to get up and out
      try { await sleep(2000, signal) } finally { bot.setControlState('jump', false) }
      return
    }
    const target = safe.offset(0.5, 0, 0.5)
    this.log(`In lava with ${Math.round(bot.health)} health, heading for ${safe}`)
    const started = Date.now()
    let climbed = false
    try {
      while (Date.now() - started < 6000) {
        await bot.lookAt(target.offset(0, bot.entity.height, 0), true)
        for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, true)
        // Don't stop at the edge: lava flows up to 3 blocks and would catch us.
        const p = bot.entity.position
        if (!inLava(bot) && Math.hypot(target.x - p.x, target.z - p.z) < 0.8) break
        // Still in it after a second and a half: stuck. Build up out of it.
        if (!climbed && inLava(bot) && Date.now() - started > 1500) {
          climbed = true
          for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, false)
          await this.climbOutOfHole(signal)
        }
        await sleep(50, signal)
      }
    } finally {
      for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, false)
      this.log(`Lava escape ended at ${bot.entity.position.floored()}, health ${Math.round(bot.health)}, in lava: ${bot.entity.isInLava}`)
    }
    // We keep burning for ~15 seconds after lava, 1 damage per second. Water puts it out.
    if (isOnFire(bot) && !inLava(bot)) await this.putOutFire(signal)
  }

  // Standing in flames, or burning with a way to put it out. (Lava is the
  // lava reflex's job; it puts the fire out afterwards.)
  shouldPutOutFire () {
    const bot = this.bot
    if (bot.entity.isInWater || inLava(bot)) return false
    if (inFire(bot)) return true
    if (!isOnFire(bot) || Date.now() - this.fireTriedAt < FIRE_RETRY_MS) return false
    return hasWaterBucket(bot) || Boolean(nearbyWater(bot))
  }

  // Out of a hole full of lava: hold jump (lava lifts us, slowly), and each
  // time we've risen a block, put one under us so we don't sink back (lava
  // can be built in, like water). Ends once we're out or can walk out.
  async climbOutOfHole (signal) {
    const bot = this.bot
    this.log(`In a lava hole with ${Math.round(bot.health)} health: climbing out`)
    const block = bot.inventory.items().find((item) => SCAFFOLDING.includes(item.name))
    if (block) {
      await bot.equip(block, 'hand')
      await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down, to build under us
    }
    bot.setControlState('jump', true)
    try {
      const until = Date.now() + 5000
      let floorY = bot.entity.position.floored().y - 1
      while (Date.now() < until && inLava(bot) && walledIn(bot)) {
        signal?.throwIfAborted()
        const y = bot.entity.position.y
        const below = bot.blockAt(new Vec3(Math.floor(bot.entity.position.x), floorY, Math.floor(bot.entity.position.z)))
        if (block && y >= floorY + 2 && below?.boundingBox === 'block' && bot.heldItem?.name === block.name) {
          bot.placeBlock(below, new Vec3(0, 1, 0)).catch(() => {}) // don't wait: keep rising
          floorY++
        } else if (below?.boundingBox !== 'block') {
          floorY = Math.floor(y) - 1 // sank or rose past it: keep track
        }
        await sleep(50, signal)
      }
    } finally {
      bot.setControlState('jump', false)
    }
  }

  async putOutFire (signal) {
    const bot = this.bot
    this.fireTriedAt = Date.now()
    if (hasWaterBucket(bot)) {
      this.log('On fire: pouring water')
      await douse(bot, { signal })
      return
    }
    // Water puts it out; otherwise at least get out of the flames, so the fire
    // goes out by itself in a few seconds instead of catching us again.
    const water = nearbyWater(bot)
    const spot = water ? water.position : findSafeSpot(bot, 6)
    if (!spot) return
    this.log(water ? `On fire: running for the water at ${spot}` : `On fire: getting out of the flames to ${spot}`)
    const timer = setTimeout(() => bot.pathfinder.stop(), 8000)
    try {
      await bot.pathfinder.goto(new goals.GoalBlock(spot.x, spot.y, spot.z))
    } catch {
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
  }

  async swimUp (signal) {
    const bot = this.bot
    bot.setControlState('jump', true)
    try {
      // Stay up until fully recovered, so we don't dive straight back in short of air.
      const until = Date.now() + 10_000
      while ((bot.oxygenLevel < 19 || bot.entity.isInWater) && Date.now() < until) await sleep(250, signal)
    } finally {
      bot.setControlState('jump', false)
    }
  }
}

// Archers keep shooting while you chase them, so back off from them sooner.
// Unless we have a shield: running turns our back to them, the one side it
// can't cover; facing them behind it is safer.
export function retreatAt (bot, mob) {
  return ARCHERS.has(mob.name) && !holdingShield(bot) ? LOW_HEALTH_VS_ARCHERS : LOW_HEALTH
}

// No way out sideways: every side at our feet and at head height is solid.
function walledIn (bot) {
  const feet = bot.entity.position.floored()
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) =>
    [0, 1].some((dy) => bot.blockAt(feet.offset(dx, dy, dz))?.boundingBox === 'block'))
}

// Still lava here (a full block of it, not lava flowing past).
function lavaSourceAt (bot, pos) {
  const block = bot.blockAt(pos)
  return block?.name === 'lava' && Number(block.getProperties().level) === 0
}

// The physics flag can be stale right after a respawn, so also check for an actual lava block.
function inLava (bot) {
  if (!bot.entity.isInLava) return false
  const feet = bot.entity.position.floored()
  return [0, 1].some((dy) => bot.blockAt(feet.offset(0, dy, 0))?.name === 'lava')
}

const nearbyWater = (bot) => bot.findBlock({ matching: bot.registry.blocksByName.water.id, maxDistance: 16 })

// Flames where we stand (fire on the ground we're on, or a campfire).
function inFire (bot) {
  const feet = bot.entity.position.floored()
  return [0, 1].some((dy) => FLAMES.has(bot.blockAt(feet.offset(0, dy, 0))?.name))
}
const FLAMES = new Set(['fire', 'soul_fire'])

// Entity flag 0x01 in the first metadata byte means "on fire".
function isOnFire (bot) {
  const flags = bot.entity.metadata?.[0]
  return typeof flags === 'number' && (flags & 0x01) !== 0
}

function hasWeapon (bot) {
  return bot.inventory.items().some((i) => i.name.endsWith('_sword') || i.name.endsWith('_axe'))
}

// The best nearby spot to stand that isn't in or next to lava or fire:
// close, level with us (jumping up out of lava is slow), and 2+ blocks
// from the nearest lava so the flow doesn't follow us there.
function findSafeSpot (bot, radius) {
  const feet = bot.entity.position.floored()
  const bad = (b) => !b || b.name.includes('lava') || b.name.includes('fire') || b.name === 'magma_block'
  // Lava spreads up to 3 blocks on flat ground, so stay at least that far away.
  const lavaNear = (pos) => {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = -1; dy <= 2; dy++) if (bad(bot.blockAt(pos.offset(dx, dy, dz)))) return true
      }
    }
    return false
  }
  let best = null
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -1; dy <= 2; dy++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const pos = feet.offset(dx, dy, dz)
        const below = bot.blockAt(pos.offset(0, -1, 0))
        const at = bot.blockAt(pos)
        const head = bot.blockAt(pos.offset(0, 1, 0))
        if (!below || below.boundingBox !== 'block' || bad(below)) continue
        if (!at || at.boundingBox !== 'empty' || bad(at) || !head || head.boundingBox !== 'empty' || bad(head)) continue
        if (lavaNear(pos)) continue
        // Water puts the fire out, so it's worth a slightly longer run.
        const score = Math.hypot(dx, dz) + Math.abs(dy) * 2 - (at.name === 'water' ? 3 : 0)
        if (!best || score < best.score) best = { pos, score }
      }
    }
  }
  return best?.pos ?? null
}
