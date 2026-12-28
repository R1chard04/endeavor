// Survival reflexes: checked twice a second, whatever the bot is doing.
// When one is needed it interrupts the current task, deals with the problem,
// and the task carries on afterwards.
//
//   priority  reflex
//   100       get out of lava (pour a water bucket if we have one)
//    97       put out fire: pour a water bucket, or get out of the flames
//    96       get out of the dragon's breath
//    96       get away from the dragon's head
//    95       swim up before drowning
//    94       a ghast's fireball is about to hit: bat it back
//    93       badly hurt by a ghast: wall ourselves in and heal
//    92       a creeper is about to blow up: raise a shield at it, or sprint away
//    91       a ghast is about to fire: shield up, facing it
//    90       run away (badly hurt, or a creeper and no weapon); from blazes, wall ourselves in and heal
//    85       get away from something hurting us that we can't reach
//    80       fight back
//    50       eat
//    30       go and get the water back that we poured out
//    20       throw away junk when the inventory is nearly full

import pathfinderPkg from 'mineflayer-pathfinder'
import {
  attack, runFrom, nearestHostile, ARCHERS, REACH, FLIERS, FLIER_RANGE, FLIER_HEIGHT, coverAt,
  hissingCreeper, holdingShield, shieldFrom, escapeCreeper, isHissing, CREEPER_DANGER, deflect, reachTo
} from '../skills/combat.js'
import { bestWeapon, equipWeapon, hasWeapon } from '../skills/weapons.js'
import { hideFrom, inSightOf } from '../skills/hide.js'
import { isThreat, hurtBy, chargingGhast, incomingFireball, isHandled, isLeftAlone, LET_BE } from '../skills/mobs.js'
import { nearDrop } from '../skills/footing.js'
import { onTheWayTo } from '../skills/journey.js'
import { keepAfloat, steerAgainstCurrents, holdAgainstCurrents, stopCurrentsWhenStuck, isSubmerged } from '../skills/swimming.js'
import { eat, bestFood } from '../skills/eat.js'
import { douse, fetchWater, hasWaterBucket, waterLeft, waterWorks } from '../skills/buckets.js'
import { wearBestGear } from '../skills/equipment.js'
import { takeCover, canTakeCover, coverBlocks } from '../skills/cover.js'
import { clutchFalls } from '../skills/clutch.js'
import { mustLeave, leaveBreath } from '../end/breath.js'
import { headNear, clearOfHead } from '../end/dragon.js'
import { MIDDLE } from '../end/crystals.js'
import { trappedOutOfReach, isTrapped, getClear } from '../nether/pearls.js'
import { needsTidying, tossJunk } from '../skills/inventory.js'
import { sleep, at, whereTo } from '../util.js'
import { SCAFFOLDING } from '../movement.js'
import { Vec3 } from 'vec3'
import { throughEndPortal, touchesLava, mightCome, lavaComes, wayOut, walkOut } from '../skills/lava.js'

const { goals } = pathfinderPkg
const CHECK_EVERY_MS = 500
const HOUSEKEEPING_MS = 3000
const TIDY_NOWHERE_MS = 90_000
const TIDY_EVERY_MS = 30_000 // (mining also throws junk away as it goes; this is for the rest)
const IGNORE_UNREACHABLE_MS = 30_000 // leave a mob we couldn't reach alone this long
const FIGHT_RANGE = 8 // attack hostile mobs this close
const ALERT_RANGE = 16 // ...or this close if one just hurt us (skeletons shoot from range)
const LOW_HEALTH = 6 // 3 hearts
const LOW_HEALTH_VS_ARCHERS = 10 // 5 hearts
const LIE_LOW_MS = 4000 // hiding from blazes: they forget about us after 3 seconds
const HEAL_HIDDEN_MS = 30_000 // ...or up to this long, while we're hurt
const HEAL_TO = 18
const LOW_AIR = 10 // of 20: surface with plenty of margin (fights underwater ate the rest)
const HUNGRY = 14 // eat below this...
const TOPPED_UP = 18 // ...or below this while hurt, since health only regenerates at 18+
const LOG_HURT_BELOW = 12
const FLIER_QUIET_MS = 5000
const HIT_BACK_MS = 3000
const GHAST_RANGE = 64
const HIDE_FROM = new Set([...FLIERS, 'enderman']) // badly hurt, take cover from these rather than run
const RIGHT_AT_US = 4 // blocks
const PERCH = 16
const FAR_BELOW = 3.5 // blocks: it's 3 tall
const LAVA_COMING_MS = 700 // after we saw lava flow our way
const LAVA_CHECK_MS = 200
const PILLAR = 3 // blocks up, over lava we can't walk away from
const PORTAL_TAKES_MS = 1500 // at most, on a slow server
const FIRE_RETRY_MS = 3000 // burning with nothing to put it out: don't keep interrupting the job

// An enderman on the ground, and us up on a tower: it can't touch us there. (It
// came down from the last crystal's pillar for one after another, for minutes.)
const farBelow = (bot, mob) => mob.name === 'enderman' && bot.entity.position.y - mob.position.y > FAR_BELOW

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
    this.underPortalSince = null
    this.lavaMoved = false
    this.lavaCheckedAt = 0
    this.lavaComingAt = 0
  }

  start () {
    const bot = this.bot
    keepAfloat(bot)
    steerAgainstCurrents(bot)
    holdAgainstCurrents(bot)
    stopCurrentsWhenStuck(bot, { log: this.log })
    clutchFalls(bot, { log: this.log })
    bot.on('entityHurt', (entity, source) => {
      if (entity !== bot.entity) return
      this.lastHurtAt = Date.now()
      this.lastHurtBy = source ? `${source.name}${source.position ? ` ${source.position.distanceTo(bot.entity.position).toFixed(1)} blocks off` : ''}` : null
      if (source) {
        this.lastAttacker = source
        hurtBy(bot, source) // a neutral mob that hits us is out for us now (zombified piglins: the group)
      }
    })
    // When it's getting serious, say what did it (for working out deaths from
    // the log). The new health comes just after the hurt event, so log it here.
    let lastHealth = bot.health
    bot.on('health', () => {
      if (bot.health < lastHealth && bot.health <= LOG_HURT_BELOW) {
        const recent = Date.now() - this.lastHurtAt < 1000
        const what = recent ? this.lastHurtBy ?? 'something (a fall, fire, lava...)' : 'something (a fall, fire, lava...)'
        this.log(`Hurt by ${what}: health ${Math.round(bot.health)}`)
      }
      lastHealth = bot.health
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
    // Nor for a ghast's fireball: it covers the last few blocks in a tick or two.
    bot.on('physicsTick', () => { if (bot.entity && (touchesLava(bot) || incomingFireball(bot))) this.check() })
    // Lava flowing our way (in the Nether it's fast): leave before it gets here.
    // (Not in the overworld, where it's slow, and we pour it out ourselves to make obsidian.)
    bot.on('blockUpdate', (was, now) => {
      if (now?.name !== 'lava' || was?.name === 'lava' || !bot.entity || bot.game?.dimension !== 'the_nether') return
      if (mightCome(bot, now)) this.lavaMoved = true
    })
    // (Working out where it can get to takes a while, so once for all the lava that moved this tick.)
    bot.on('physicsTick', () => {
      if (!this.lavaMoved || !bot.entity || Date.now() - this.lavaCheckedAt < LAVA_CHECK_MS) return
      this.lavaMoved = false
      this.lavaCheckedAt = Date.now()
      if (!lavaComes(bot)) return
      this.lavaComingAt = Date.now()
      this.check()
    })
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

  // In lava? Not the pool under an End portal, on our way through: that takes
  // us away in a moment. (It poured its water out in there, which by the time
  // the server heard of it was in the End. There's no more water there.)
  inLava () {
    if (!touchesLava(this.bot)) this.underPortalSince = null
    else if (!throughEndPortal(this.bot)) return true
    else this.underPortalSince ??= Date.now()
    return this.underPortalSince !== null && Date.now() - this.underPortalSince > PORTAL_TAKES_MS
  }

  /** The most urgent thing to deal with right now, or null. */
  mostUrgent () {
    const bot = this.bot
    if (this.inLava()) return { name: 'escape lava', priority: 100, run: (s) => this.escapeLava(s) }
    if (Date.now() - this.lavaComingAt < LAVA_COMING_MS) return { name: 'get out of the way of lava', priority: 99, run: (s) => this.dodgeLava(s) }
    if (this.shouldPutOutFire()) return { name: 'put out fire', priority: 97, run: (s) => this.putOutFire(s) }
    // It takes 3 health a second, whatever we're doing. (Fighting an enderman
    // in it, the bot went from 12 to dead in 4 seconds.)
    if (mustLeave(bot)) return { name: "get out of the dragon's breath", priority: 96, run: (s) => leaveBreath(bot, { signal: s }) }
    const dragon = headNear(bot)
    if (dragon) return { name: "get away from the dragon's head", priority: 96, run: (s) => clearOfHead(bot, dragon, { signal: s }) }
    if (bot.entity.isInWater && bot.oxygenLevel <= LOW_AIR) {
      return { name: 'swim up for air', priority: 95, run: (s) => this.swimUp(s) }
    }

    // A ghast's fireball about to hit us: bat it back. A ghast about to fire:
    // face it behind the shield. (Chasing one is no use: they hang far up.)
    const fireball = incomingFireball(bot)
    if (fireball) return { name: 'hit back a fireball', priority: 94, run: () => deflect(bot, fireball) }
    const ghast = chargingGhast(bot)
    if (ghast && holdingShield(bot)) {
      const firing = () => Boolean(chargingGhast(bot) || incomingFireball(bot, 12))
      return { name: 'shield from ghast', priority: 91, run: (s) => shieldFrom(bot, ghast, { signal: s, keepUp: firing, maxMs: 3000 }) }
    }

    // A ghast we can't get at (no bow) that keeps hitting us, setting the
    // ground alight around us: once hurt, wall in and heal (cobblestone
    // takes its blasts, and fire can't get in). Running about in the open, the
    // bot burned down to 1 health once.
    const recentlyHurtByGhast = Date.now() - this.lastHurtAt < 10_000 && this.lastAttacker?.name === 'ghast'
    const ghastNear = recentlyHurtByGhast && bot.nearestEntity((e) => e.name === 'ghast' && e.position.distanceTo(bot.entity.position) <= GHAST_RANGE)
    if (ghastNear && bot.health <= coverAt(bot) && canTakeCover(bot)) {
      return { name: 'take cover from ghast', priority: 93, run: (s) => takeCover(bot, { signal: s, log: this.log, from: ghastNear }) }
    }

    // A creeper about to blow up comes before anything else that's hostile.
    // (Fighting one means walking up to it, and it starts hissing when close.)
    const creeper = hissingCreeper(bot)
    if (creeper) {
      if (holdingShield(bot)) return { name: 'shield from creeper', priority: 92, run: (s) => shieldFrom(bot, creeper, { signal: s }) }
      return { name: 'run from creeper', priority: 92, run: (s) => escapeCreeper(bot, creeper, { signal: s }) }
    }

    const recentlyHurt = Date.now() - this.lastHurtAt < 3000
    // (A blaze that's shooting at us may be well off: they hang back where they can see us.)
    const range = !recentlyHurt ? FIGHT_RANGE : FLIERS.has(this.lastAttacker?.name) ? FLIER_RANGE : ALERT_RANGE
    const threat = nearestHostile(bot, range, (e) => this.outOfReach(e) || trappedOutOfReach(bot, e) || farBelow(bot, e))
    if (threat) {
      const unarmed = !hasWeapon(bot)
      if (bot.health <= retreatAt(bot, threat) || (threat.name === 'creeper' && unarmed)) {
        // Stuck in a boat, it can't follow: a few steps and it can't touch us.
        if (isTrapped(threat)) return { name: 'get clear of the enderman in the boat', priority: 90, run: (s) => getClear(bot, threat.vehicle, { signal: s }) }
        // Blazes shoot at our back as we run, and endermen outrun us: wall
        // ourselves in and heal instead.
        if (HIDE_FROM.has(threat.name) && canTakeCover(bot)) {
          return { name: `take cover from ${threat.name}`, priority: 90, run: (s) => takeCover(bot, { signal: s, log: this.log, from: threat }) }
        }
        return { name: `run from ${threat.name}`, priority: 90, run: (s) => this.flee(threat, s) }
      }
      const fightable = nearestHostile(bot, range, (e) => this.notOurFight(e))
      if (fightable) return { name: `fight ${fightable.name}`, priority: 80, run: (s) => this.fight(s) }
    }
    // Being hurt by something we can't get at (a drowned throwing tridents
    // from the deep, a skeleton across a river): don't stand there, leave.
    // (A magma cube on the way somewhere: walking on does that already.)
    const attacker = this.lastAttacker
    const walkOn = LET_BE.has(attacker?.name) && onTheWayTo(bot)
    if (recentlyHurt && !walkOn && attacker?.isValid && isThreat(bot, attacker) && this.outOfReach(attacker) && !isHandled(bot, attacker)) {
      return { name: `get away from ${attacker.name}`, priority: 85, run: (s) => this.flee(attacker, s) }
    }

    const hungry = bot.food <= HUNGRY || (bot.food < TOPPED_UP && bot.health < 20)
    if (hungry && bestFood(bot)) return { name: 'eat', priority: 50, run: () => eat(bot) }

    // Water we poured out and had to leave: there may not be any more where we are (none in the End).
    if (!bot.currentWindow && waterLeft(bot)) return { name: 'get my water back', priority: 30, run: (s) => fetchWater(bot, { signal: s, log: this.log }) }

    // Not over and over: there may be nowhere to throw it just here.
    const { busy } = this.tasks
    if (needsTidying(bot, { busy }) && Date.now() - this.lastTidyAt > TIDY_EVERY_MS && !bot.currentWindow) {
      return { name: 'throw away junk', priority: 20, run: (s) => this.tidy(s, busy) }
    }
    return null
  }

  // `busy`: we were out on a job. Then it may dig a pocket to throw it in; not
  // while just standing about, at someone's place maybe.
  async tidy (signal, busy) {
    this.lastTidyAt = Date.now()
    const tossed = await tossJunk(this.bot, { dig: busy, signal })
    if (tossed === 0) this.lastTidyAt += TIDY_NOWHERE_MS // (no use asking again just yet)
    this.log(tossed > 0 ? `Inventory nearly full: threw away ${tossed} junk blocks` : "Inventory nearly full, but any junk I threw away here I'd pick straight back up: keeping it for now")
  }

  // Keep fighting until nothing hostile (that we can reach) is close.
  async fight (signal) {
    const bot = this.bot
    await equipWeapon(bot)
    let mob
    const range = (e) => (FLIERS.has(e.name) ? FLIER_RANGE : ALERT_RANGE)
    while ((mob = nearestHostile(bot, FLIER_RANGE, (e) => this.notOurFight(e) || e.position.distanceTo(bot.entity.position) > range(e)))) {
      signal.throwIfAborted()
      if (bot.health <= retreatAt(bot, mob)) return // the flee reflex takes over
      if (bot.entity.isInWater && bot.oxygenLevel <= LOW_AIR) return // breathe first
      if (!FLIERS.has(mob.name)) this.log(`Fighting the ${mob.name} at ${at(mob.position)}, ${whereTo(bot.entity.position, mob.position)}`)
      const gone = await attack(bot, mob, { signal, giveUpAfterMs: 20_000, log: this.log })
      // A flier we can't get at is only worth facing while it's shooting at
      // us. (Under a fortress floor, with the blazes up above it and neither
      // able to see the other, the bot once faced them for 8 minutes.)
      const stalemate = FLIERS.has(mob.name) && Date.now() - this.lastHurtAt > FLIER_QUIET_MS
      // And with a crowd of them (a fortress's spawners keep making more),
      // leave them all be for a while, or the job never gets a look in.
      if (stalemate && !gone) this.fliersQuietUntil = Date.now() + IGNORE_UNREACHABLE_MS
      if (!gone && mob.isValid && !LET_BE.has(mob.name) && (!FLIERS.has(mob.name) || stalemate)) {
        // Can't get at it (deep under water, across a gap). Chasing it again
        // half a second later would loop forever, so leave it be for a while.
        this.unreachable.set(mob.id, Date.now() + IGNORE_UNREACHABLE_MS)
        this.log(`Can't reach the ${mob.name}; leaving it alone for now`)
      }
    }
  }

  // Can't get at it, or the job is dealing with it (an enderman in a boat
  // trap), or walking away from it (blazes, once we have our rods).
  notOurFight (mob) {
    return this.outOfReach(mob) || farBelow(this.bot, mob) || isHandled(this.bot, mob) || trappedOutOfReach(this.bot, mob) || isLeftAlone(this.bot, mob)
  }

  // A mob we recently failed to reach, unless it has come close enough to hit.
  // (Fliers, after a standoff: any that isn't shooting at us.)
  outOfReach (mob) {
    if (LET_BE.has(mob.name) && !this.onTopOfUs(mob)) return true
    // (Only ones well above us: those level with us we can go up to. Ignoring
    // all of them in an open arena, a dozen piled up and then all fired.)
    if (FLIERS.has(mob.name) && Date.now() < (this.fliersQuietUntil ?? 0) && Date.now() - this.lastHurtAt > FLIER_QUIET_MS &&
      mob.position.y - this.bot.entity.position.y > FLIER_HEIGHT) return true
    const until = this.unreachable.get(mob.id)
    if (!until) return false
    if (until < Date.now()) {
      this.unreachable.delete(mob.id)
      return false
    }
    // Only take it on again once it's close *and* up out of the water: a mob
    // bobbing at the edge of reach would otherwise flip us back and forth.
    // (In reach for real: a spider up on the wall over it, it went back to every time.)
    const close = reachTo(this.bot, mob) <= REACH
    return !(close && !isSubmerged(this.bot, mob))
  }

  // A magma cube (or slime) that's hitting us, somewhere we can hit back
  // without being knocked off. Else we just walk on: they're slow.
  onTopOfUs (mob) {
    return LET_BE.has(this.lastAttacker?.name) && Date.now() - this.lastHurtAt < HIT_BACK_MS &&
      reachTo(this.bot, mob) <= REACH && !nearDrop(this.bot, this.bot.entity.position)
  }

  async flee (mob, signal) {
    const bot = this.bot
    const why = `the ${mob.name} at ${at(mob.position)}, ${whereTo(bot.entity.position, mob.position)} (I'm at ${at(bot.entity.position)}, health ${Math.round(bot.health)}, ${coverBlocks(bot)} blocks to wall myself in with)`
    // Blazes shoot at our back as we run: get out of their sight instead.
    if (FLIERS.has(mob.name)) {
      this.log(`Hiding from ${why}`)
      const shooters = Object.values(bot.entities).filter((e) => FLIERS.has(e.name) && e.isValid !== false && e.position.distanceTo(bot.entity.position) <= FLIER_RANGE)
      if (await hideFrom(bot, shooters, { signal })) return this.lieLow(shooters, signal)
      this.log("There's nowhere to hide: running")
    } else {
      this.log(`Running from ${why}`)
    }
    await runFrom(bot, mob, { signal, seconds: 5 })
    // Out of reach for a moment: eat if we can, to start healing.
    if (bestFood(bot)) await eat(bot).catch(() => {})
  }

  // Out of their sight: long enough for them to forget about us, and to eat and heal some if we're hurt.
  async lieLow (shooters, signal) {
    const bot = this.bot
    const since = Date.now()
    while (Date.now() - since < (bot.health < HEAL_TO && bestFood(bot) ? HEAL_HIDDEN_MS : LIE_LOW_MS)) {
      if (shooters.some((mob) => mob.isValid !== false && (reachTo(bot, mob) <= REACH + 1 || inSightOf(bot, mob)))) return // found us
      if (bot.food < 20 && bestFood(bot)) await eat(bot).catch(() => {})
      await sleep(250, signal)
    }
  }

  // Lava on its way here: to where it can't get to, or up over it.
  async dodgeLava (signal) {
    const bot = this.bot
    this.lavaComingAt = 0
    const way = wayOut(bot)
    if (way) {
      if (way.length > 1) this.log(`Lava is coming: getting out of its way, to ${way.at(-1)}`)
      await walkOut(bot, way, { signal, sleep })
      return
    }
    const { x, y, z } = bot.entity.position.floored()
    this.log("Lava is coming, and there's no way round it: building up over it")
    const timer = setTimeout(() => bot.pathfinder.setGoal(null), 5000)
    try {
      await bot.pathfinder.goto(new goals.GoalBlock(x, y + PILLAR, z), { think: 500 })
    } catch {
      signal?.throwIfAborted()
    } finally {
      clearTimeout(timer)
    }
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
    if (!touchesLava(bot)) {
      if (isOnFire(bot)) await this.putOutFire(signal)
      return
    }
    // Standing in still lava (a pool), with a water bucket: pour it at our
    // feet. The lava around turns to stone, and the fire goes out.
    if (hasWaterBucket(bot) && waterWorks(bot) && lavaSourceAt(bot, bot.entity.position.floored())) {
      this.log(`In lava with ${Math.round(bot.health)} health: pouring water`)
      await douse(bot, { signal, done: () => !touchesLava(bot) })
      if (!touchesLava(bot)) {
        if (isOnFire(bot)) await this.putOutFire(signal)
        return
      }
    }
    // Out the quickest way, and not the way it's flowing.
    const way = wayOut(bot)
    if (way) {
      this.log(`In lava with ${Math.round(bot.health)} health, getting out to ${way.at(-1)}`)
      await walkOut(bot, way, { signal, sleep })
      if (!touchesLava(bot)) {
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
        if (!touchesLava(bot) && Math.hypot(target.x - p.x, target.z - p.z) < 0.8) break
        // Still in it after a second and a half: stuck. Build up out of it.
        if (!climbed && touchesLava(bot) && Date.now() - started > 1500) {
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
    if (isOnFire(bot) && !touchesLava(bot)) await this.putOutFire(signal)
  }

  // Standing in flames, or burning with a way to put it out. (Lava is the
  // lava reflex's job; it puts the fire out afterwards.)
  shouldPutOutFire () {
    const bot = this.bot
    if (bot.entity.isInWater || touchesLava(bot)) return false
    if (inFire(bot)) return true
    if (!isOnFire(bot) || Date.now() - this.fireTriedAt < FIRE_RETRY_MS || !waterWorks(bot)) return false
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
      while (Date.now() < until && touchesLava(bot) && walledIn(bot)) {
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
    if (hasWaterBucket(bot) && waterWorks(bot)) {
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
  // An enderman can't be got away from: it's faster, and teleports. Walling
  // in takes 5 seconds with the shield down, and with it right there that was
  // three hits, standing still. Behind the shield, hitting back, we win.
  // (Several of them, and none right at us just now: that's the time to do it.
  // In the End they came one after another until it was dead.)
  if (mob.name === 'enderman' && bestWeapon(bot)) {
    const crowd = Object.values(bot.entities ?? {}).filter((e) => e.name === 'enderman' && e !== mob && e.isValid !== false && isThreat(bot, e)).length > 0
    // (Nor where the dragon lands: its head comes right through the walls.)
    const byPerch = bot.game?.dimension === 'the_end' && bot.entity.position.distanceTo(MIDDLE) < PERCH
    return crowd && !byPerch && mob.position.distanceTo(bot.entity.position) > RIGHT_AT_US ? coverAt(bot) : 0
  }
  if (HIDE_FROM.has(mob.name)) return coverAt(bot) // blazes come in numbers: in time to wall in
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

// How many blocks of lava we'd wade through, going straight there (not counting the ones we're touching now).
const LAVA_STEP_SCORE = 3
function lavaOnTheWay (bot, to) {
  const from = bot.entity.position
  const steps = Math.ceil(Math.hypot(to.x + 0.5 - from.x, to.z + 0.5 - from.z))
  let n = 0
  for (let i = 1; i <= steps; i++) {
    const x = from.x + (to.x + 0.5 - from.x) * i / steps
    const z = from.z + (to.z + 0.5 - from.z) * i / steps
    if ([0, -1].some((dy) => bot.blockAt(new Vec3(Math.floor(x), Math.floor(from.y) + dy, Math.floor(z)))?.name === 'lava')) n++
  }
  return n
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
        // Water puts the fire out, so it's worth a slightly longer run. Going
        // through more lava to get there isn't.
        const score = Math.hypot(dx, dz) + Math.abs(dy) * 2 - (at.name === 'water' ? 3 : 0) + lavaOnTheWay(bot, pos) * LAVA_STEP_SCORE
        if (!best || score < best.score) best = { pos, score }
      }
    }
  }
  return best?.pos ?? null
}
