// Lava: what counts as touching it, where it can flow to, and the way out of its way.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { touchesLava, lavaReach, wayOut, mightCome, lavaComes } from '../src/skills/lava.js'

// `world(x, y, z)`: a block's name, "lava@3" for lava that has flowed 3 blocks.
function fakeBot (world, at = new Vec3(0.5, 64, 0.5), dimension = 'the_nether') {
  return {
    game: { dimension },
    entity: { position: at },
    blockAt (pos) {
      const [name, level = '0'] = world(pos.x, pos.y, pos.z).split('@')
      return { name, position: pos, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block', getProperties: () => ({ level }) }
    }
  }
}
const floor = (x, y, z) => (y < 64 ? 'netherrack' : 'air')
const withLava = (lava, base = floor) => (x, y, z) => lava[`${x},${y},${z}`] ?? base(x, y, z)

test('touching lava: any part of us, as high as the lava stands', () => {
  const world = withLava({ '1,64,0': 'lava@6' })
  assert.equal(touchesLava(fakeBot(world, new Vec3(0.75, 64, 0.5))), true, 'our side is 0.05 in')
  assert.equal(touchesLava(fakeBot(world, new Vec3(0.65, 64, 0.5))), false)
  assert.equal(touchesLava(fakeBot(world, new Vec3(0.75, 64.5, 0.5))), false, 'over it: it has flowed 6 blocks')
})

test('lava flows 7 blocks over a floor in the Nether, 3 elsewhere, not up, and down into a hole', () => {
  const world = withLava({ '5,64,0': 'lava' })
  const nether = lavaReach(fakeBot(world))
  assert.ok(nether.has('-2,64,0'))
  assert.ok(!nether.has('-3,64,0'))
  assert.ok(!nether.has('4,65,0'))
  const overworld = lavaReach(fakeBot(world, undefined, 'overworld'))
  assert.ok(overworld.has('2,64,0') && !overworld.has('1,64,0'))
  const trench = lavaReach(fakeBot(withLava({ '5,64,0': 'lava@2' }, (x, y, z) => (y < 64 && x !== 3 ? 'netherrack' : y < 62 ? 'netherrack' : 'air'))))
  assert.ok(trench.has('3,63,0'))
  assert.ok(!trench.has('2,64,0'), "doesn't get across the trench")
})

test('goes where the lava cannot get to: up a step beside us, rather than along ahead of it', () => {
  // A step up at z = 2. The lava comes from x = 4.
  const base = (x, y, z) => (y < (z >= 2 ? 65 : 64) ? 'netherrack' : 'air')
  const bot = fakeBot(withLava({ '4,64,0': 'lava' }, base))
  const way = wayOut(bot)
  assert.equal(way.at(-1).y, 65)
  assert.ok(way.length <= 4, way.join(' '))
})

test('on the flat it walks away from it, to past where it stops', () => {
  const way = wayOut(fakeBot(withLava({ '4,64,0': 'lava@1' })))
  const end = way.at(-1)
  assert.ok(Math.abs(end.x - 4) + Math.abs(end.z) > 7, `to ${end}`)
  assert.ok(way.every((p) => p.x <= 1), 'not past the lava')
})

test('nowhere to go in a dead end with the lava at its mouth', () => {
  const tunnel = (x, y, z) => (z === 0 && (y === 64 || y === 65) && x >= -3 ? 'air' : 'netherrack')
  assert.equal(wayOut(fakeBot(withLava({ '3,64,0': 'lava' }, tunnel))), null)
})

test('only lava that can get to us counts: not behind a wall, nor below our floor', () => {
  const wall = (x, y, z) => (y < 64 || x === 2 ? 'netherrack' : 'air')
  const coming = (world, pos) => { const bot = fakeBot(world); return mightCome(bot, bot.blockAt(new Vec3(...pos))) && lavaComes(bot) }
  assert.equal(coming(withLava({ '3,64,0': 'lava@2' }), [3, 64, 0]), true)
  assert.equal(coming(withLava({ '3,64,0': 'lava@2' }, wall), [3, 64, 0]), false)
  assert.equal(coming(withLava({ '3,64,0': 'lava@6' }), [3, 64, 0]), false, 'it stops short of us')
  assert.equal(coming(withLava({ '3,63,0': 'lava' }), [3, 63, 0]), false)
})
