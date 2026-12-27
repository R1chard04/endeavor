// Where not to look: into an enderman's eyes. They come for whoever does that,
// from up to 64 blocks away, and in the End they're everywhere.

import { Vec3 } from 'vec3'

const DOWN = [-20, -40, -60, -80].map((deg) => deg * Math.PI / 180)
const EYE_HEIGHT = 1.62
const ENDERMAN_EYES = 2.55
const SEES = 64
const TOO_CLOSE = 8 * Math.PI / 180 // how near to its eyes we may look

const endermen = (bot) => Object.values(bot.entities ?? {}).filter((e) => e.name === 'enderman' && e.isValid !== false)

/**
 * Look down a little on the way. The pathfinder looks dead level where it's
 * walking, and from 17 blocks off or more that's right in an enderman's eyes
 * (one came just as the dragon landed; another time six of them killed it).
 * Which way we walk doesn't depend on it.
 */
export function keepEyesDown (bot) {
  const look = bot.look
  bot.look = (yaw, pitch, force) => look(yaw, pitch === 0 && endermen(bot).length > 0 ? pitchDown(bot, yaw) : pitch, force)
}

// How far down to look that way. (From up on a pillar, 20 degrees down is
// just where the endermen on the ground have their heads.)
function pitchDown (bot, yaw) {
  const from = bot.entity.position.offset(0, EYE_HEIGHT, 0)
  return DOWN.find((pitch) => {
    const flat = Math.cos(pitch)
    return !meetsEyes(bot, from.offset(-Math.sin(yaw) * flat, Math.sin(pitch), -Math.cos(yaw) * flat))
  }) ?? DOWN.at(-1)
}

/** Would looking at `pos` be looking an enderman in the eyes, or nearly? */
export function meetsEyes (bot, pos) {
  const from = bot.entity.position.offset(0, EYE_HEIGHT, 0)
  const toward = (p) => { const d = p.minus(from); return d.scaled(1 / (d.norm() || 1)) }
  const way = toward(pos)
  return endermen(bot).some((e) => e.position.distanceTo(from) < SEES &&
    way.dot(toward(new Vec3(e.position.x, e.position.y + ENDERMAN_EYES, e.position.z))) > Math.cos(TOO_CLOSE))
}

/** Turn toward `pos`, but look down in front of it if there's an enderman's face there. */
export async function watch (bot, pos) {
  if (!meetsEyes(bot, pos)) return bot.lookAt(pos, true)
  const { x, z } = bot.entity.position
  const yaw = Math.atan2(x - pos.x, z - pos.z)
  return bot.look(yaw, pitchDown(bot, yaw), true)
}
