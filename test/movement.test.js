// Pathfinder moves in and out of water, and building up, on a small fake
// world built from real Minecraft blocks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import pathfinderPkg from 'mineflayer-pathfinder'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import Move from 'mineflayer-pathfinder/lib/move.js'
import { Vec3 } from 'vec3'
import { createMovements, planRoute, blocksPlaced, noBuildingNear, inSpawnerRange, learnStuckSteps } from '../src/movement.js'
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
      // "water@3": water that has flowed 3 blocks.
      const [name, level] = world(pos).split('@')
      const block = Block.fromStateId(level ? registry.blocksByName[name].minStateId + Number(level) : registry.blocksByName[name].defaultState, 0)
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

// The real pathfinder on a fake world, planning without moving.
function plannerAt (world, at, blocks) {
  const bot = Object.assign(new EventEmitter(), fakeBot(world, blocks ? [['dirt', blocks]] : []))
  bot.entity = { position: at, onGround: true, effects: {}, height: 1.8 }
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  pathfinderPkg.pathfinder(bot)
  bot.pathfinder.setMovements(createMovements(bot))
  return bot
}

// A lake 61 blocks wide (x) and `width` across (z), water from y = 58 to 62,
// with stone banks up to the surface. `pillar` sticks up out of it.
function lake ({ width = 5, pillar } = {}) {
  return (pos) => {
    if (pillar && pos.x === pillar.x && pos.z === pillar.z && pos.y >= 58 && pos.y <= pillar.top) return 'stone'
    if (pos.y < 58) return 'stone'
    const inLake = Math.abs(pos.x) <= 30 && pos.z >= 0 && pos.z < width
    if (inLake) return pos.y <= 62 ? 'water' : 'air'
    return pos.y <= 62 ? 'stone' : 'air'
  }
}

const { GoalBeside } = await import('../src/skills/players.js')

test('swims across water rather than bridging it, even with blocks to spare', async () => {
  const bot = plannerAt(lake(), new Vec3(0.5, 63, -1.5), 20)
  const route = await planRoute(bot, new GoalBeside(new Vec3(0.5, 63, 6.5)))
  assert.equal(route.status, 'success')
  assert.equal(blocksPlaced(route.path), 0)
  assert.ok(route.path.some((m) => m.z >= 0 && m.z < 5 && m.y === 62), 'through the water, at the surface')
})

test('to a player up on a pillar in a lake: swims over, then builds up beside it', async () => {
  const pillar = { x: 0, z: 10, top: 65 } // the player stands on it at y = 66
  const bot = plannerAt(lake({ width: 21, pillar }), new Vec3(0.5, 63, -1.5), 20)
  const route = await planRoute(bot, new GoalBeside(new Vec3(0.5, 66, 10.5)))
  assert.equal(route.status, 'success')
  // A step against the pillar and three up, not a bridge 10 blocks out.
  assert.equal(blocksPlaced(route.path), 4)
})

test('with too few blocks there is no way, and pretending to have more says how many it takes', async () => {
  const pillar = { x: 0, z: 10, top: 65 }
  const bot = plannerAt(lake({ width: 21, pillar }), new Vec3(0.5, 63, -1.5), 2)
  const goal = new GoalBeside(new Vec3(0.5, 66, 10.5))
  assert.notEqual((await planRoute(bot, goal, { timeout: 2000 })).status, 'success')
  const route = await planRoute(bot, goal, { blocks: 256 })
  assert.equal(route.status, 'success')
  assert.equal(blocksPlaced(route.path), 4)
})

test('counts the blocks a route puts down, not doors it opens', () => {
  const path = [new Move(0, 0, 0, 0, 0, [], [{ x: 0 }]), new Move(0, 0, 0, 0, 0, [], [{ x: 0, useOne: true }]), new Move(0, 0, 0, 0, 0, [], [{ x: 0 }, { x: 1 }])]
  assert.equal(blocksPlaced(path), 3)
})

test('floating at the top of a bob (feet just above the water), plans from the water, not from the air', () => {
  const bot = fakeBot(pool(), [['cobblestone', 10]])
  bot.entity = { position: new Vec3(2.5, 63, 2.5), isInWater: true, effects: {} }
  const movements = createMovements(bot)
  const moves = movements.getNeighbors(at(2, 63, 2, 10))
  assert.ok(movesTo(moves, 3, 62, 2).length === 1, 'swims on along the surface')
  assert.deepEqual(moves.filter((m) => m.toPlace.length > 0), [], 'no block to put down (impossible while floating)')
})

test('a step through flowing water costs more, so routes go around currents where they can', () => {
  const stream = (level) => (pos) => { const name = pool()(pos); return name === 'water' && level ? `water@${level}` : name }
  const costTo = (world) => movesTo(createMovements(fakeBot(world)).getNeighbors(at(2, 62, 2)), 3, 62, 2)[0].cost
  assert.ok(costTo(stream(2)) > costTo(stream(0)) + 2)
})

test("won't step onto a magma block (it burns whoever stands on it)", () => {
  const ground = (pos) => (pos.x === 1 && pos.y === 63 && pos.z === 0 ? 'magma_block' : pos.y < 64 ? 'stone' : 'air')
  const moves = createMovements(fakeBot(ground)).getNeighbors(at(0, 64, 0))
  assert.equal(movesTo(moves, 1, 64, 0).length, 0, 'not onto the magma')
  assert.equal(movesTo(moves, -1, 64, 0).length, 1, 'stone is fine')
})

test('edge guard: a dangerous drop beside us is 4+ blocks down, or lava; a small step is not', async () => {
  const { dropBeside } = await import('../src/movement.js')
  const { Vec3 } = await import('vec3')
  // A bridge along z at x = 0, y = 63; what's beside it depends on the test.
  const botOver = (beside) => ({
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p) => {
      if (p.x === 0 && p.y === 63) return { name: 'stone', boundingBox: 'block' }
      const name = beside(p) ?? 'air'
      return { name, boundingBox: name === 'air' || name === 'lava' || name === 'water' ? 'empty' : 'block' }
    }
  })
  assert.equal(dropBeside(botOver(() => null)), true, 'nothing under the sides: a long fall')
  assert.equal(dropBeside(botOver((p) => (p.y === 62 ? 'stone' : null))), false, 'a step down of one is fine')
  assert.equal(dropBeside(botOver((p) => (p.y === 61 ? 'lava' : null))), true, 'lava below, however close')
  assert.equal(dropBeside(botOver((p) => (p.y <= 63 ? 'stone' : null))), false, 'solid ground all round')
})

test('edge guard: only sneaks when the next step is level (sneaking would stop a planned step down)', async () => {
  const { nextStepLevel } = await import('../src/movement.js')
  const { Vec3 } = await import('vec3')
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5) } }
  assert.equal(nextStepLevel(bot, [{ x: 0, y: 64, z: 0 }, { x: 0, y: 64, z: 1 }]), true)
  assert.equal(nextStepLevel(bot, [{ x: 0, y: 64, z: 0 }, { x: 0, y: 63, z: 1 }]), false, 'stepping down')
  assert.equal(nextStepLevel(bot, []), false, 'no route: leave it be')
})

test('drops: up to 6 when healthy, costing extra past 3; just 3 when hurt', async () => {
  const { adjustDrops } = await import('../src/movement.js')
  const bot = new EventEmitter()
  bot.health = 20
  bot.pathfinder = { movements: { maxDropDown: 4 } }
  adjustDrops(bot)
  assert.equal(bot.pathfinder.movements.maxDropDown, 7, 'a fall of 6 (it counts to the block it lands on)')
  bot.health = 8
  bot.emit('health')
  assert.equal(bot.pathfinder.movements.maxDropDown, 4, 'a fall of 3, which does no harm')
})

// Rock up to y = 63 (stand at 64), with lava where `lava(pos)` says.
const rockWithLava = (lava, top = () => 63) => (pos) => (lava(pos) ? 'lava' : pos.y <= top(pos) ? 'netherrack' : 'air')

test('never cuts a corner past lava: our sides would go through it', () => {
  const movements = createMovements(fakeBot(rockWithLava((p) => p.x === 1 && p.y === 64 && p.z === 0)))
  const moves = movements.getNeighbors(at(0, 64, 0))
  assert.equal(movesTo(moves, 1, 64, 1).length, 0, 'the corner with the lava')
  assert.equal(movesTo(moves, -1, 64, 1).length, 1, 'another corner is fine')
})

test('comes down off a ledge away from the lava below, not right beside it', async () => {
  // A ledge (floor at 65) ends at x = 2; below it there is a pool from x = 4 on, where z < 3.
  const world = rockWithLava((p) => p.x >= 4 && p.x <= 6 && p.y === 63 && p.z < 3, (p) => (p.x <= 2 ? 65 : 63))
  const bot = plannerAt(world, new Vec3(0.5, 66, 0.5))
  const { status, path } = await planRoute(bot, new pathfinderPkg.goals.GoalBlock(9, 64, 0))
  assert.equal(status, 'success')
  const down = path.find((m) => m.y < 66)
  assert.ok(down.z >= 3, `comes down at ${down.x},${down.y},${down.z}`)
})

test('it can still cross a lava lake when there is no way round', async () => {
  const bot = plannerAt(rockWithLava((p) => p.x >= 2 && p.x <= 6 && p.y >= 60 && p.y <= 63), new Vec3(0.5, 64, 0.5), 20)
  const { status, path } = await planRoute(bot, new pathfinderPkg.goals.GoalBlock(9, 64, 0))
  assert.equal(status, 'success')
  assert.ok(blocksPlaced(path) >= 5, 'bridges it')
  assert.ok(path.every((m) => m.y >= 64), 'over it, not through')
})

test('no diagonal step over a corner with a drop on both sides (sneaking along it, it got stuck there)', () => {
  // Two pillars that touch at the corner only, high up.
  const pillars = (extra = () => false) => (p) => (p.y <= 63 && ((p.x === 0 && p.z === 0) || (p.x === 1 && p.z === 1) || extra(p)) ? 'netherrack' : 'air')
  const across = (world) => movesTo(createMovements(fakeBot(world)).getNeighbors(at(0, 64, 0)), 1, 64, 1).length
  assert.equal(across(pillars()), 0)
  assert.equal(across(pillars((p) => p.x === 1 && p.z === 0)), 1, 'with a block on one side it can')
})

test("no diagonal step round a wall's corner over a drop (it can't squeeze past, and stood there for a minute and a half)", () => {
  // Floor at (0, 0) and (1, 1); a wall at (0, 1), and at (1, 0) a drop, or floor.
  const world = (floor) => (p) => {
    const height = { '0,0': 63, '1,1': 63, '0,1': 66, '1,0': floor }[`${p.x},${p.z}`] ?? 0
    return p.y <= height ? 'netherrack' : 'air'
  }
  const across = (floor) => movesTo(createMovements(fakeBot(world(floor))).getNeighbors(at(0, 64, 0)), 1, 64, 1).filter((m) => m.toBreak.length === 0).length
  assert.equal(across(0), 0, 'the drop')
  assert.equal(across(63), 1, 'floor there: round by that side')
})

test("no diagonal jump up round a wall's corner over a drop (it jumped against the wall, and fell in the lava)", () => {
  // Floor at (0, 0), one higher at (1, 1); a wall at (0, 1), and at (1, 0) a drop, or floor.
  const world = (floor, wall = 67) => (p) => {
    const height = { '0,0': 63, '1,1': 64, '0,1': wall, '1,0': floor }[`${p.x},${p.z}`] ?? 0
    return p.y <= height ? 'netherrack' : 'air'
  }
  const up = (...args) => movesTo(createMovements(fakeBot(world(...args))).getNeighbors(at(0, 64, 0)), 1, 65, 1).filter((m) => m.toBreak.length === 0).length
  assert.equal(up(0), 0, 'the drop')
  assert.equal(up(63), 1, 'floor there: fine')
  assert.equal(up(0, 64), 1, 'no wall, just a step up on that side: fine')
})

test('digs and builds nothing while standing on floating gravel over lava (the whole sheet fell in, with the bot)', () => {
  const world = (gravelTop) => (p) => (p.y < 60 ? 'lava' : p.y === 63 && Math.abs(p.x) < 3 ? 'gravel' : p.y === 62 && gravelTop === 'held' ? 'netherrack' : 'air')
  const cheapestBuild = (w) => Math.min(...createMovements(fakeBot(w, [['cobblestone', 64]])).getNeighbors(at(2, 64, 0, 64)).filter((m) => m.toPlace.length > 0).map((m) => m.cost))
  assert.ok(cheapestBuild(world('floating')) > 60, 'only if there is nothing else for it')
  assert.ok(cheapestBuild(world('held')) < 20, 'gravel lying on rock is fine')
})

test("doesn't lean out to build with lava flowing right beside it (it caught fire)", () => {
  // Floor up to x = 0; lava over the floor at z = 1, level with our feet.
  const world = (lava) => (p) => (lava && p.y === 64 && p.z === 1 && p.x <= 0 ? 'lava@4' : p.y <= 63 && p.x <= 0 ? 'netherrack' : 'air')
  const build = (lava) => movesTo(createMovements(fakeBot(world(lava), [['cobblestone', 64]])).getNeighbors(at(0, 64, 0, 64)), 1, 64, 0).find((m) => m.toPlace.length > 0).cost
  assert.ok(build(true) - build(false) >= 60)
})

test('builds within range of a blaze spawner only as a last resort', () => {
  // A ledge ending at x = 0, open air beyond it.
  const bot = fakeBot((pos) => (pos.y < 64 && pos.x <= 0 ? 'stone' : 'air'), [['cobblestone', 20]])
  bot.game.dimension = 'the_nether'
  bot.entity.position = new Vec3(0.5, 64, 0.5)
  const movements = bot.pathfinder.movements = createMovements(bot)
  const bridge = () => movesTo(movements.getNeighbors(at(0, 64, 0, 20)), 1, 64, 0)[0]
  const before = bridge()
  assert.equal(before.toPlace.length > 0, true, 'a step out over the edge takes a block')
  noBuildingNear(bot, new Vec3(5, 66, 0), 16)
  assert.ok(bridge().cost >= before.cost + 20, `${before.cost}, then ${bridge()?.cost}`)
  assert.equal(inSpawnerRange(bot), true)
  noBuildingNear(bot, new Vec3(50, 66, 0), 16)
  assert.equal(bridge().cost, before.cost, 'further off, as usual')
  assert.equal(inSpawnerRange(bot), false)
})

test('got stuck on a step: plans around it for a while (it planned the same one again, over and over)', () => {
  const bot = Object.assign(new EventEmitter(), fakeBot((p) => (p.y < 64 ? 'stone' : 'air')))
  bot.entity.position = new Vec3(0.5, 64, 0.5)
  bot.pathfinder.movements = createMovements(bot)
  learnStuckSteps(bot)
  const step = () => movesTo(bot.pathfinder.movements.getNeighbors(at(0, 64, 0)), 1, 64, 1).length
  assert.equal(step(), 1)
  const path = [{ x: 1.5, y: 64, z: 1.5 }]
  bot.emit('path_update', { path })
  bot.emit('path_reset', 'block_updated')
  assert.equal(step(), 1, 'a change of plan is no reason')
  bot.emit('path_update', { path })
  bot.emit('path_reset', 'stuck')
  assert.equal(step(), 0)
  assert.equal(movesTo(bot.pathfinder.movements.getNeighbors(at(0, 64, 0)), 1, 64, 0).length, 1, 'other steps are fine')
  assert.equal(movesTo(bot.pathfinder.movements.getNeighbors(at(1, 64, 0)), 1, 64, 1).length, 1, 'and so is getting there from elsewhere')
})

test('digging up from deep down: not into an underground lake if there is a way round (it was washed up under its roof, and drowned)', () => {
  // Solid rock with a lake over it to the west: the block up there would let it in.
  const world = (p) => (p.x <= -1 && p.y >= 67 ? 'water' : p.x === 0 && p.z === 0 && (p.y === 64 || p.y === 65) ? 'air' : 'dirt')
  const movements = createMovements(fakeBot(world))
  const costUp = (x) => movesTo(movements.getNeighbors(at(0, 64, 0)), x, 65, 0)[0].cost
  assert.ok(costUp(-1) - costUp(1) < 1, 'usually it makes no difference (ore is often by water)')
  movements.keepDry = true
  assert.ok(costUp(-1) - costUp(1) > 50)
})

test('stuck on the same step twice, planned from somewhere else: not going there at all for a while', () => {
  const bot = Object.assign(new EventEmitter(), fakeBot((p) => (p.y < 64 ? 'stone' : 'air')))
  bot.entity.position = new Vec3(0.5, 64, 0.5)
  bot.pathfinder.movements = createMovements(bot)
  learnStuckSteps(bot)
  const stuck = () => { bot.emit('path_update', { path: [{ x: 2.5, y: 64, z: 1.5 }] }); bot.emit('path_reset', 'stuck') }
  const step = () => movesTo(bot.pathfinder.movements.getNeighbors(at(1, 64, 1)), 2, 64, 1).length
  stuck()
  assert.equal(step(), 1)
  stuck()
  assert.equal(step(), 0)
})
