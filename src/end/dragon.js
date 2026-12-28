// The ender dragon. With the crystals gone it can't heal, and every minute or
// so it lands on the bedrock portal in the middle of the island. That's when
// to hit it: in the air it's out of reach, and sitting there, arrows do nothing.
//
// Measured live: it stays until it has taken 50 damage (of its 200), so it
// takes four landings. A sword does its full damage to the head, and about a
// third to the rest. But near the head is no place to be: touching it costs 10
// health, and it breathes that way too, a cloud 5 blocks wide for 10 seconds.
// So we hit the body, which takes 20 hits with an iron sword, and it sits
// there long enough for them.
//
// The place to do that from is right under it, in the fountain (the bowl of
// the portal). The body is in reach from in there (or from its rim, when it
// sits a bit higher), whichever way it turns; its head and neck are over ours;
// and it breathes out past the rim. With old breath lying in there, go round
// to its flank, toward the tail.

import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { holdingShield } from '../skills/combat.js'
import { equipWeapon, swingWait } from '../skills/weapons.js'
import { eat, bestFood } from '../skills/eat.js'
import { watch } from '../skills/gaze.js'
import { journeyTo } from '../skills/journey.js'
import { endState, noteEnd } from '../nether/travel.js'
import { sleep, waitFor, at, across } from '../util.js'
import { clouds, inBreath, leaveBreath } from './breath.js'
import { MIDDLE } from './crystals.js'

const { goals } = pathfinderPkg
// (As the game numbers them. The names are from its code.)
export const PHASE = { circling: 0, strafing: 1, approaching: 2, landing: 3, takingOff: 4, breathing: 5, looking: 6, roaring: 7, charging: 8, dying: 9, hovering: 10 }
const SITTING = new Set([PHASE.breathing, PHASE.looking, PHASE.roaring])
const TIME_LIMIT_MS = 30 * 60_000
const EYE_HEIGHT = 1.62
const REACH = 3
const SWING_EVERY_MS = 650
const HEAD_OUT = 6.5 // blocks in front of its middle
const HEAD_DOWN = 0 // (its head hangs about level with its feet as it sits)
const HEAD_HALF = 0.5
const HEAD_HURTS = 3 // blocks from the middle of its head, a bit more than it does
const BREATH_OUT = 9 // blocks in front of its middle: where its breath comes down...
const BREATH_WIDE = 6 // ...and how near that is too near
const CLEAR_MS = 4000
const BODY_HALF = 2.5 // the body is a box 5 blocks across and 3 high
const BODY_HEIGHT = 3
const STAND_OFF = 4.5 // blocks from the middle of the portal: right by its body
const WAIT_OFF = 12 // coming down, it hits hard whatever's near where it lands
// Until then, further off: each time round it either comes down to land or
// goes for someone, and the further they are from the middle, the less often
// it goes for them (0.9 times a landing at 38 blocks, 1.5 at 12, measured).
// But not out among the pillars, 42 blocks out: it had lost sight of us behind
// one there, and went on looking for minutes instead of landing.
const WAIT_FAR_OFF = 26
const GIVE_OR_TAKE = 4
const CANT_SEE_US_MS = 15_000
const SIDE = 130 * Math.PI / 180 // how far round from its face to stand
const TO_BE_SURE = 0.2 // we never stand quite where we mean to
const RIM_COST = 8 // blocks of walking
const IN_FRONT = 60 * Math.PI / 180 // to either side of its face: its head and neck are there
const NEAR = 20
const GONE_MS = 10_000
const OPENS_MS = 20_000
const HOME_MS = 30_000
const HEAL_BELOW = 14
const NOTE_EVERY_MS = 5000

const meta = (bot, dragon, name) => dragon?.metadata?.[bot.registry.entitiesByName.ender_dragon.metadataKeys.indexOf(name)]
export const phaseOf = (bot, dragon) => meta(bot, dragon, 'phase')
export const healthOf = (bot, dragon) => meta(bot, dragon, 'health')
export const theDragon = (bot) => Object.values(bot.entities ?? {}).find((e) => e.name === 'ender_dragon' && e.isValid !== false) ?? null

/** Which way it faces, as a flat direction. (The game has the dragon's yaw backwards.) */
export const facing = (dragon) => new Vec3(Math.sin(dragon.yaw), 0, Math.cos(dragon.yaw))

const headOf = (dragon) => dragon.position.plus(facing(dragon).scaled(HEAD_OUT)).offset(0, HEAD_DOWN, 0)

// From our eyes, standing at `feet`, to the nearest point of a box: `half` across each way, `height` up.
function reachToBox (feet, bottom, half, height) {
  const eye = feet.offset(0, EYE_HEIGHT, 0)
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
  return eye.distanceTo(new Vec3(clamp(eye.x, bottom.x - half, bottom.x + half), clamp(eye.y, bottom.y, bottom.y + height), clamp(eye.z, bottom.z - half, bottom.z + half)))
}

/**
 * What to hit from here: the head if it's in reach (three times the damage),
 * else the body, else null. The dragon's parts have ids of their own, right
 * after its own: head, neck, body...
 */
export function partInReach (bot, dragon) {
  const head = headOf(dragon)
  if (reachToBox(bot.entity.position, head, HEAD_HALF, 1) <= REACH) return { id: dragon.id + 1, name: 'head', aim: head.offset(0, 0.5, 0) }
  if (reachToBox(bot.entity.position, dragon.position, BODY_HALF, BODY_HEIGHT) <= REACH) return { id: dragon.id + 3, name: 'body', aim: dragon.position.offset(0, 0.5, 0) }
  return null
}

// While we're fighting it, slayDragon keeps us clear of its head.
const atIt = new WeakSet()

// Is a breath about to come down on us? It roars first, for two seconds, and
// then it lands 9 blocks out in front of it, 5 blocks wide.
function aboutToBreatheOn (bot, dragon) {
  const lands = dragon.position.plus(facing(dragon).scaled(BREATH_OUT))
  return phaseOf(bot, dragon) === PHASE.roaring && across(lands, bot.entity.position) < BREATH_WIDE && Math.abs(lands.y - bot.entity.position.y) < WAIT_OFF
}

/**
 * The dragon, if its head is right by us, or it's about to breathe on us.
 * Sitting there it turns to whoever's near, and its head, 6.5 blocks out,
 * takes 3 health twice a second. (The bot had walled itself in to heal 8
 * blocks from it: dead in 3 seconds.)
 */
export function headNear (bot) {
  if (bot.game?.dimension !== 'the_end' || atIt.has(bot)) return null
  const dragon = theDragon(bot)
  const phase = phaseOf(bot, dragon)
  if (!dragon || !(SITTING.has(phase) || phase === PHASE.landing)) return null
  const head = headOf(dragon)
  const near = across(head, bot.entity.position) < HEAD_HURTS && Math.abs(head.y - bot.entity.position.y) < HEAD_HURTS + 1
  return near || aboutToBreatheOn(bot, dragon) ? dragon : null
}

/**
 * Get away from its head: in close, under it; further out, round to its side.
 * (Straight out from it is where its breath comes down: it ran there from a
 * fight with an enderman, and was dead in two seconds.)
 */
export async function clearOfHead (bot, dragon, { signal } = {}) {
  const inClose = across(bot.entity.position, dragon.position) < HEAD_OUT && phaseOf(bot, dragon) !== PHASE.landing
  const spot = inClose ? placeToFight(bot, dragon) ?? placeToStand(bot, dragon) : placeToStand(bot, dragon, WAIT_OFF)
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), CLEAR_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalNearXZ(spot.x, spot.z, 1))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

/** Where to stand while it sits there: by its body (or `out` blocks from it), well round from its face, on the side we're on. */
export function placeToStand (bot, dragon, out = STAND_OFF) {
  const middle = new Vec3(0.5, dragon.position.y, 0.5)
  const face = facing(dragon)
  const faceAngle = Math.atan2(face.z, face.x)
  const mine = Math.atan2(bot.entity.position.z - middle.z, bot.entity.position.x - middle.x)
  let off = Math.atan2(Math.sin(mine - faceAngle), Math.cos(mine - faceAngle))
  if (Math.abs(off) < SIDE) off = (off < 0 ? -1 : 1) * SIDE
  const angle = faceAngle + off
  return new Vec3(middle.x + Math.cos(angle) * out, bot.entity.position.y, middle.z + Math.sin(angle) * out)
}

// The bowl of the portal goes this far out from its middle, its rim this far, and the pillar in it is this high.
const BOWL = 2.5
const RIM = 3.5
const PILLAR = 4
const LOOK_FOR_PILLAR = 24 // blocks above and below us

/**
 * The spots to stand in the fountain it sits on, and on its rim (`rim`): the
 * middles of the blocks. None if there's no telling where it is.
 */
export function fountain (bot) {
  const from = Math.floor(bot.entity.position.y)
  let top = null
  for (let y = from + LOOK_FOR_PILLAR; top === null && y > from - LOOK_FOR_PILLAR; y--) {
    if (bot.blockAt(new Vec3(0, y, 0))?.name === 'bedrock') top = y
  }
  if (top === null) return []
  const spots = []
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      const out = Math.hypot(x, z)
      if (out === 0 || out >= RIM) continue
      const rim = out >= BOWL
      const y = top - PILLAR + (rim ? 2 : 1)
      const [floor, feet, head] = [-1, 0, 1].map((dy) => bot.blockAt(new Vec3(x, y + dy, z)))
      if (floor?.boundingBox === 'block' && feet?.boundingBox === 'empty' && head?.boundingBox === 'empty') spots.push(Object.assign(new Vec3(x + 0.5, y, z + 0.5), { rim }))
    }
  }
  return spots
}

/**
 * Where to wait while it's in the air: well off as it circles, then closer
 * once it's coming down to land (it's up again in 5 seconds if there's nobody
 * near). Null if we're fine where we are.
 * @param opts.hidden - it's after us, but can't seem to find us
 */
export function placeToWait (bot, phase, { hidden = false } = {}) {
  const middle = new Vec3(0.5, bot.entity.position.y, 0.5)
  const comingDown = phase === PHASE.approaching || phase === PHASE.landing
  const off = comingDown || hidden ? WAIT_OFF : WAIT_FAR_OFF
  const out = across(bot.entity.position, middle)
  if (Math.abs(out - off) <= GIVE_OR_TAKE) return null
  const way = out < 0.5 ? new Vec3(1, 0, 0) : bot.entity.position.minus(middle).scaled(1 / out)
  return middle.plus(way.scaled(off))
}

// How far round from its face a spot is (0: right in front of it).
function roundFrom (dragon, spot) {
  const face = facing(dragon)
  const off = Math.atan2(spot.z - 0.5, spot.x - 0.5) - Math.atan2(face.z, face.x)
  return Math.abs(Math.atan2(Math.sin(off), Math.cos(off)))
}

/**
 * Where to be while it sits there: in the fountain under it, on the side away
 * from its face. It doesn't always sit equally low: when it's too high up to
 * hit from in there, on the rim. In from the front would be past its head:
 * round to its flank first. Null if there's nowhere to be, for breath.
 */
export function placeToFight (bot, dragon, near = clouds(bot)) {
  const me = bot.entity.position
  const flank = placeToStand(bot, dragon)
  const clear = (spot) => !inBreath(bot, spot, near)
  const inReach = (spot) => reachToBox(spot, dragon.position, BODY_HALF, BODY_HEIGHT) <= REACH - TO_BE_SURE
  const spots = fountain(bot).filter((s) => inReach(s) && clear(s) && roundFrom(dragon, s) > IN_FRONT)
  const here = spots.find((s) => across(s, me) < 0.8 && Math.abs(s.y - me.y) < 0.6)
  if (here) return here // any of them will do, so stay
  if (across(me, new Vec3(0.5, 0, 0.5)) > RIM + 0.5 && roundFrom(dragon, me) < IN_FRONT && clear(flank)) return flank
  // (Down in the bowl if we can: when it turns to us, its neck passes over us there.)
  const effort = (s) => across(s, me) + (s.rim ? RIM_COST : 0)
  return spots.sort((a, b) => effort(a) - effort(b))[0] ?? (clear(flank) ? flank : null)
}

/** Kill the dragon. */
export async function slayDragon (bot, { signal, log = () => {}, say = log, timeLimit = TIME_LIMIT_MS } = {}) {
  if (bot.game.dimension !== 'the_end') throw new Error('The dragon is in the End')
  if (across(bot.entity.position, MIDDLE) > NEAR) await journeyTo(bot, MIDDLE, { what: 'the middle of the island', near: NEAR, signal, log, say })
  const until = Date.now() + timeLimit
  let lastSeen = Date.now()
  let lastSwing = 0
  let shieldUp = false
  let going = null // where we're walking to
  let notedAt = 0
  let hits = 0
  let strafingSince = Date.now()
  const raise = (up) => {
    if (up === shieldUp || (up && !holdingShield(bot))) return
    if (up) bot.activateItem(true)
    else bot.deactivateItem()
    shieldUp = up
  }
  const walkTo = (spot) => {
    if (!spot || across(bot.entity.position, spot) < 0.8) {
      if (going) bot.pathfinder.setGoal(null)
      going = null
      return
    }
    if (going && across(going, spot) < 1) return
    going = spot
    bot.pathfinder.setGoal(new goals.GoalNearXZ(spot.x, spot.z, 0.6))
  }
  atIt.add(bot)
  try {
    while (true) {
      signal?.throwIfAborted()
      if (Date.now() > until) throw new Error("I couldn't kill the dragon in time")
      const dragon = theDragon(bot)
      const phase = phaseOf(bot, dragon)
      if (dragon) lastSeen = Date.now()
      if (phase === PHASE.dying || healthOf(bot, dragon) <= 0 || (!dragon && exitOpen(bot))) {
        raise(false)
        say('I killed the ender dragon!')
        try {
          // (The way home opens in the fountain 10 seconds from now. Not with us in it: we go when we're ready.)
          if (across(bot.entity.position, new Vec3(0.5, 0, 0.5)) < STAND_OFF) await stepOut(bot, signal)
        } finally {
          // (Not before: with this noted the job counts as done, and we'd be called off halfway out.)
          noteEnd({ slain: true })
        }
        return
      }
      if (!dragon) {
        if (Date.now() - lastSeen > GONE_MS) throw new Error("I can't see the dragon")
        await sleep(250, signal)
        continue
      }
      if (inBreath(bot)) {
        going = null
        raise(false)
        await leaveBreath(bot, { signal, log })
        continue
      }
      const sitting = SITTING.has(phase)
      if (Date.now() - notedAt > NOTE_EVERY_MS) {
        notedAt = Date.now()
        log(`The dragon is ${Object.keys(PHASE).find((name) => PHASE[name] === phase)} at ${at(dragon.position)}, its health ${Math.round(healthOf(bot, dragon))} (I'm at ${at(bot.entity.position)}, health ${Math.round(bot.health)}, ${hits} hits)`)
      }
      if (sitting) {
        walkTo(placeToFight(bot, dragon))
        const part = partInReach(bot, dragon)
        if (await equipWeapon(bot)) lastSwing = Date.now()
        if (part && Date.now() - lastSwing >= swingWait(bot, SWING_EVERY_MS)) {
          raise(false)
          await watch(bot, part.aim) // (a hit counts by reach, wherever we look)
          bot.attack({ id: part.id, name: `the dragon's ${part.name}`, position: part.aim, height: 0 })
          lastSwing = Date.now()
          hits++
        }
      } else {
        // In the air: wait for it to come down, facing it behind the shield when it comes close.
        const close = dragon.position.distanceTo(bot.entity.position) < NEAR
        if (phase !== PHASE.strafing) strafingSince = Date.now()
        walkTo(placeToWait(bot, phase, { hidden: Date.now() - strafingSince > CANT_SEE_US_MS }))
        if (close && !going) {
          await watch(bot, dragon.position.offset(0, 1, 0))
          raise(true)
        } else {
          raise(false)
          if (bot.health < HEAL_BELOW && bot.food < 20 && bestFood(bot) && !going) await eat(bot).catch(() => {})
        }
      }
      await sleep(50, signal)
    }
  } finally {
    atIt.delete(bot)
    raise(false)
    bot.pathfinder.setGoal(null)
  }
}

async function stepOut (bot, signal) {
  const timer = setTimeout(() => bot.pathfinder.setGoal(null), CLEAR_MS)
  try {
    await bot.pathfinder.goto(new goals.GoalInvert(new goals.GoalNearXZ(0, 0, STAND_OFF)))
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
  }
}

// Once it's dead, the portal it sat on opens.
const exitOpen = (bot) => bot.findBlock({ matching: bot.registry.blocksByName.end_portal.id, maxDistance: 48 }) !== null

/**
 * Going out through the portal the dragon left is the end of the game: the
 * credits roll, and we wake up at our bed. `won` is called as they start (so
 * that nothing else does), and `home` once we're back.
 */
export function watchForWin (bot, { won = () => {}, home = () => {} }) {
  let winning = false
  let died = false
  let was = bot.game.dimension
  const win = () => { if (!winning) won(); winning = true }
  bot._client.on('game_state_change', ({ reason }) => {
    if (reason !== 4 && reason !== 'win_game') return
    win()
    bot._client.write('client_command', { actionId: 0 }) // (the game waits for us to have seen the credits)
  })
  bot.on('death', () => { died = true })
  bot.on('game', () => {
    const left = was === 'the_end' && bot.game.dimension !== 'the_end'
    was = bot.game.dimension
    // (The credits only roll the first time. After that it just takes us home.)
    if (left && !died && (winning || endState().slain)) {
      win()
      home()
    }
    if (left) winning = false
    died = false // (this is us back again)
  })
}

/** Home, through the portal the dragon left. */
export async function leaveEnd (bot, { signal, log = () => {} } = {}) {
  if (bot.game.dimension !== 'the_end') return
  const find = () => bot.findBlock({ matching: bot.registry.blocksByName.end_portal.id, maxDistance: 64 })?.position
  // (It opens once the dragon has finished dying, 10 seconds later.)
  if (theDragon(bot)) await waitFor(bot, () => find() !== undefined, OPENS_MS, signal)
  const portal = find()
  if (!portal) throw new Error("The way out of the End isn't open")
  log(`Going home through the portal at ${at(portal)}`)
  bot.pathfinder.setGoal(new goals.GoalBlock(portal.x, portal.y, portal.z))
  try {
    if (!(await waitFor(bot, () => bot.game.dimension !== 'the_end', HOME_MS, signal))) throw new Error("The portal didn't take me home")
  } finally {
    bot.pathfinder.setGoal(null)
  }
}
