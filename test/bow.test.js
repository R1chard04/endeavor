// Working out how to hit something far off with a bow.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { arc, pitches, bestShot, shoot } from '../src/skills/bow.js'

const degrees = (rad) => rad * 180 / Math.PI

/** Open air above y 61, with obsidian pillars: [{ x, z, top, radius }]. */
function world (pillars = [], bars = []) {
  const barred = new Set(bars.map(String))
  return {
    blockAt: (p) => {
      const c = p.floored()
      const pillar = pillars.some((q) => c.y < q.top && Math.hypot(c.x + 0.5 - q.x, c.z + 0.5 - q.z) <= q.radius + 0.5)
      return { boundingBox: c.y < 61 || pillar || barred.has(String(c)) ? 'block' : 'empty' }
    }
  }
}

const crystal = (x, y, z) => ({ position: new Vec3(x, y, z), width: 2, height: 2 })

test('an arrow slows down and drops as it goes', () => {
  const flat = arc(0, { until: 60 })
  assert.equal(flat[1].along, 3)
  assert.ok(flat.at(-1).up < -8, `dropped ${flat.at(-1).up}`)
  assert.ok(flat.at(-1).along - flat.at(-2).along < 3)
})

test('two ways to hit the same spot: a flat one and a high one', () => {
  const [flat, high] = pitches(42, 20).map(degrees)
  assert.ok(flat > 25 && flat < 40, `flat: ${flat}`)
  assert.ok(high > 65 && high < 85, `high: ${high}`)
  assert.deepEqual(pitches(400, 0), [], 'too far')
})

test('a crystal on a low pillar: straight at it', () => {
  const pillar = { x: 33.5, z: 24.5, top: 77, radius: 2 }
  const shot = bestShot(world([pillar]), new Vec3(0.5, 61, 0.5), crystal(33.5, 77, 24.5))
  assert.ok(degrees(shot.pitch) < 45)
  assert.ok(shot.chance > 0.7)
})

test("a crystal on a tall, wide pillar, hidden by its edge from below: over the top (measured live: that's how it hits)", () => {
  const pillar = { x: 33.5, z: 24.5, top: 104, radius: 5 }
  const shot = bestShot(world([pillar]), new Vec3(0.5, 61, 0.5), crystal(33.5, 104, 24.5))
  assert.ok(degrees(shot.pitch) > 60, `at ${degrees(shot.pitch)}`)
  assert.ok(shot.chance > 0.4)
})

test('a crystal in a cage of iron bars: no shot', () => {
  const bars = []
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 0; y <= 3; y++) if (Math.abs(x) === 2 || Math.abs(z) === 2 || y === 3) bars.push(new Vec3(30 + x, 80 + y, z))
  assert.equal(bestShot(world([{ x: 30.5, z: 0.5, top: 80, radius: 2 }], bars), new Vec3(0.5, 61, 0.5), crystal(30.5, 80, 0.5)), null)
})

test('draws the bow for a full second before letting go', async () => {
  const did = []
  const items = [{ name: 'bow', count: 1 }, { name: 'arrow', count: 5 }]
  const started = Date.now()
  const bot = {
    inventory: { items: () => items },
    heldItem: null,
    equip: async (item) => { bot.heldItem = item; did.push(`hold ${item.name}`) },
    look: async (yaw, pitch) => did.push(`look ${pitch}`),
    activateItem: () => did.push('draw'),
    deactivateItem: () => did.push(`let go after ${Math.round((Date.now() - started) / 500) / 2}s`)
  }
  await shoot(bot, { yaw: 0, pitch: 0.5 })
  assert.deepEqual(did, ['hold bow', 'look 0.5', 'draw', 'look 0.5', 'let go after 1s'])
  items.pop()
  await assert.rejects(shoot(bot, { yaw: 0, pitch: 0.5 }), /out of arrows/)
})
