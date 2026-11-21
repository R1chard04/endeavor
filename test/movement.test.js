// Pathfinder moves in and out of water, and building up, on a small fake
// world built from real Minecraft blocks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import Move from 'mineflayer-pathfinder/lib/move.js'
import { Vec3 } from 'vec3'
import { createMovements } from '../src/movement.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const Block = blockLoader(registry)

// A pool 5 wide (x and z from 0 to 4) of water from y = 58 to 62, with a
// stone floor and stone all around up to `bankTop`. Air above that.
function pool ({ bankTop = 62 } = {}) {
  return (pos) => {
    const inPool = pos.x >= 0 && pos.x <= 4 && pos.z >= 0 && pos.z <= 4
    if (pos.y < 58) return 'stone'
    if (inPool) return pos.y <= 62 ? 'water' : 'air'
    return pos.y <= bankTop ? 'stone' : 'air'
  }
}

function fakeBot (world, inventory = []) {
  return {
    registry,
    game: { minY: -64 },
    entity: { effects: {} },
    entities: {},
    pathfinder: { bestHarvestTool: () => null }, // bare hands
    inventory: { items: () => inventory.map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })) },
    blockAt (pos) {
      const block = Block.fromStateId(registry.blocksByName[world(pos)].defaultState, 0)
      block.position = new Vec3(pos.x, pos.y, pos.z)
      return block
    }
  }
}

const at = (x, y, z, blocks = 0) => new Move(x, y, z, blocks, 0)
const movesTo = (neighbors, x, y, z) => neighbors.filter((m) => m.x === x && m.y === y && m.z === z)

test('climbs out of deep water onto a bank level with the water', () => {
  const movements = createMovements(fakeBot(pool()))
  const [out] = movesTo(movements.getNeighbors(at(4, 62, 2)), 5, 63, 2)
  assert.ok(out, 'a move up onto the bank')
  assert.equal(out.toBreak.length, 0)
  assert.equal(out.toPlace.length, 0)
})

test('plans no digging while swimming (the pathfinder would wait forever to dig)', () => {
  const movements = createMovements(fakeBot(pool({ bankTop: 64 })))
  for (const node of [at(4, 62, 2), at(4, 60, 2), at(2, 59, 0)]) {
    const digs = movements.getNeighbors(node).filter((m) => m.toBreak.length > 0)
    assert.deepEqual(digs, [], `no digging from ${node}`)
  }
})

test('builds a step where the bank is a block higher than the water', () => {
  const movements = createMovements(fakeBot(pool({ bankTop: 63 })))
  // No climbing straight out at the edge...
  assert.deepEqual(movesTo(movements.getNeighbors(at(4, 62, 2, 5)), 5, 63, 2), [])
  // ...but from one block back, put a block in the water against the bank and climb onto it.
  const [step] = movesTo(movements.getNeighbors(at(3, 62, 2, 5)), 4, 63, 2)
  assert.ok(step, 'a step move')
  assert.deepEqual(step.toPlace, [{ x: 5, y: 62, z: 2, dx: -1, dy: 0, dz: 0 }])
  assert.equal(step.remainingBlocks, 4)
  // Not without a block to place.
  assert.deepEqual(movesTo(movements.getNeighbors(at(3, 62, 2, 0)), 4, 63, 2), [])
})

test('under the surface, the only way is up (the bot floats, whatever the route says)', () => {
  const movements = createMovements(fakeBot(pool()))
  const moves = movements.getNeighbors(at(2, 60, 2))
  assert.deepEqual(moves.map((m) => [m.x, m.y, m.z]), [[2, 61, 2]])
  assert.equal(movesTo(movements.getNeighbors(at(2, 62, 2)), 2, 63, 2).length, 0, 'not out of the top of the water into the air')
})

test('swims along the surface, not a block under it', () => {
  // Jumping in from a bank level with the water: the pathfinder used to land
  // a block under the surface, and the floating bot then swam back and forth
  // trying to get down to its route.
  const movements = createMovements(fakeBot(pool()))
  const moves = movements.getNeighbors(at(5, 63, 2))
  assert.equal(movesTo(moves, 4, 62, 2).length, 1, 'into the water at the surface')
  assert.equal(movesTo(moves, 4, 61, 2).length, 0, 'not under it')
  // And across: from the surface, onwards at the surface.
  assert.equal(movesTo(movements.getNeighbors(at(4, 62, 2)), 3, 62, 2).length, 1)
})

test('still swims through a flooded tunnel, where there is no surface to float up to', () => {
  const tunnel = (pos) => (pos.z === 0 && pos.y >= 60 && pos.y <= 61 && pos.x >= 0 && pos.x <= 9 ? 'water' : 'stone')
  const movements = createMovements(fakeBot(tunnel))
  assert.equal(movesTo(movements.getNeighbors(at(3, 60, 0)), 4, 60, 0).length, 1)
})

test('builds with cobbled deepslate and other stone, not only dirt and cobblestone', () => {
  const ground = (pos) => (pos.y < 64 ? 'stone' : 'air')
  const bot = fakeBot(ground, [['cobbled_deepslate', 30], ['andesite', 5], ['oak_planks', 10]])
  const movements = createMovements(bot)
  assert.equal(movements.countScaffoldingItems(), 35, 'planks are for crafting, not building')
  const [tower] = movesTo(movements.getNeighbors(at(0, 64, 0, movements.countScaffoldingItems())), 0, 65, 0)
  assert.ok(tower, 'can tower up')
})
