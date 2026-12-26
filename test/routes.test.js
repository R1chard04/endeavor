// Following routes: planned whole before the first step, and kept while only
// the route's own digging and building changes the world. The real
// pathfinder and the real physics, in a fake world.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import minecraftData from 'minecraft-data'
import prismarineBlock from 'prismarine-block'
import pathfinderPkg from 'mineflayer-pathfinder'
import { pathfinder, followable } from '../src/routes.js'
import { createMovements } from '../src/movement.js'
import { fixHangingOverEdge } from '../src/fixes.js'
import { MC_VERSION } from '../src/config.js'

const { goals } = pathfinderPkg
const { Physics, PlayerState } = createRequire(createRequire(import.meta.url).resolve('mineflayer'))('prismarine-physics')
const registry = minecraftData(MC_VERSION)
const Block = prismarineBlock(MC_VERSION)

/** A bot that walks and digs for real, in `world(pos)` (block names). tick() is a game tick. */
function walker (world, at) {
  const bot = new EventEmitter()
  const changed = new Map()
  const nameAt = (p) => changed.get(`${p.x},${p.y},${p.z}`) ?? world(p)
  const blockAt = (pos) => {
    const p = pos.floored()
    const block = Block.fromStateId(registry.blocksByName[nameAt(p)].defaultState, 0)
    block.position = p
    return block
  }
  const keys = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
  Object.assign(bot, {
    version: MC_VERSION,
    registry,
    blockAt,
    changed,
    game: { minY: 0, dimension: 'the_nether' },
    entities: {},
    controlState: keys,
    inventory: { items: () => [], slots: [] },
    entity: { position: at.clone(), velocity: new Vec3(0, 0, 0), onGround: true, isInWater: false, isInLava: false, effects: {}, height: 1.8, width: 0.6, yaw: 0, pitch: 0, attributes: {}, equipment: [] },
    getControlState: (k) => keys[k],
    setControlState: (k, on) => { keys[k] = on },
    clearControlStates: () => { for (const k in keys) keys[k] = false },
    look: async (yaw) => { bot.entity.yaw = yaw },
    lookAt: async (p) => { bot.entity.yaw = Math.atan2(-(p.x - bot.entity.position.x), -(p.z - bot.entity.position.z)) },
    equip: async () => {},
    stopDigging: () => {},
    dug: [],
    dig: async (block) => {
      if (nameAt(block.position) === 'air') throw new Error('nothing there')
      bot.dug.push(`${block.position.x},${block.position.y},${block.position.z}`)
      await null
      bot.setBlock(block.position, 'air')
    },
    setBlock: (p, name) => {
      const was = blockAt(p)
      changed.set(`${p.x},${p.y},${p.z}`, name)
      bot.emit('blockUpdate', was, blockAt(p))
    }
  })
  bot.jumpTicks = 0
  bot.jumpQueued = false
  bot.fireworkRocketDuration = 0
  bot.physics = Physics(registry, { getBlock: blockAt })
  pathfinder(bot)
  bot.pathfinder.bestHarvestTool = () => null
  bot.pathfinder.setMovements(createMovements(bot))
  bot.tick = async (n = 1) => {
    for (let i = 0; i < n; i++) {
      bot.physics.simulatePlayer(new PlayerState(bot, keys), { getBlock: blockAt }).apply(bot)
      bot.emit('physicsTick')
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return bot
}

const flat = (p) => (p.y < 64 ? 'netherrack' : 'air')

/** Make planning take `ticks` ticks: half-finished plans until then. */
function slowPlans (bot, ticks) {
  const { getPathTo } = bot.pathfinder
  bot.pathfinder.getPathTo = (...args) => {
    const result = getPathTo(...args)
    const compute = result.context.compute
    let left = ticks
    const half = () => ({ ...result, status: 'partial', path: result.path.slice(0, 3) })
    result.context.compute = () => (--left > 0 ? half() : { ...result, path: [...result.path], context: { ...result.context, compute } })
    return half()
  }
}

test('it stands still until the whole route is planned, then walks it', async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  slowPlans(bot, 10)
  let there = false
  bot.pathfinder.goto(new goals.GoalBlock(6, 64, 0)).then(() => { there = true })
  await bot.tick(9)
  assert.equal(bot.entity.position.x, 0.5, 'not a step on half a plan')
  await bot.tick(60)
  assert.ok(there)
  assert.equal(Math.floor(bot.entity.position.x), 6)
})

test('pushed off the spot the plan starts from, it plans again from where it is', async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  slowPlans(bot, 6)
  const from = []
  const { getPathTo } = bot.pathfinder
  bot.pathfinder.getPathTo = (...args) => { from.push(Math.floor(bot.entity.position.z)); return getPathTo(...args) }
  bot.pathfinder.goto(new goals.GoalBlock(6, 64, 0)).catch(() => {})
  await bot.tick(3)
  bot.entity.position.z += 4 // a hoglin, say
  await bot.tick(5)
  assert.deepEqual(from, [0, 4])
})

test("a tunnel is one plan: its own digging doesn't make it start over", async () => {
  const bot = walker((p) => (p.x < 1 && p.x > -3 && Math.abs(p.z) < 2 && p.y >= 64 && p.y < 67 ? 'air' : 'netherrack'), new Vec3(0.5, 64, 0.5))
  let plans = 0
  bot.on('path_update', (r) => { if (r.status !== 'partial') plans++ })
  let there = false
  bot.pathfinder.goto(new goals.GoalBlock(6, 64, 0)).then(() => { there = true })
  await bot.tick(200)
  assert.ok(there, `got to ${bot.entity.position}`)
  assert.equal(bot.dug.length, 12, 'six blocks of tunnel, two high')
  assert.equal(plans, 1)
})

test('but when something else changes on the way (lava coming in), it does plan again', async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  let plans = 0
  bot.on('path_update', (r) => { if (r.status !== 'partial') plans++ })
  bot.pathfinder.goto(new goals.GoalBlock(8, 64, 0)).catch(() => {})
  await bot.tick(5)
  assert.equal(plans, 1)
  bot.setBlock(new Vec3(5, 64, 0), 'lava')
  await bot.tick(60)
  assert.equal(plans, 2)
  assert.equal(Math.floor(bot.entity.position.x), 8, 'round it')
})

test('out of time to think, it goes as far as it had worked out, then says so', async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  const { getPathTo } = bot.pathfinder
  bot.pathfinder.getPathTo = (...args) => { const r = getPathTo(...args); return { ...r, status: 'timeout', path: r.path.slice(0, 4) } }
  let error = null
  bot.pathfinder.goto(new goals.GoalBlock(20, 64, 0)).catch((err) => { error = err })
  await bot.tick(5)
  assert.equal(error, null)
  await bot.tick(40)
  assert.equal(error.name, 'Timeout')
  assert.equal(Math.floor(bot.entity.position.x), 4)
})

test('a route is walked down the middle of its blocks, digs each once, and stops before a floor it dug away itself', () => {
  const step = (x, y, z, toBreak = []) => ({ x, y, z, toBreak: toBreak.map((p) => new Vec3(...p)), toPlace: [] })
  const path = followable([
    step(1.5, 64, 0.5),
    step(2, 64, 0, [[2, 64, 0], [2, 65, 0]]),
    step(3, 65, 0, [[2, 65, 0], [2, 66, 0]]),
    step(2, 65, 0) // stands on 2,64,0: gone by then
  ])
  assert.deepEqual(path.map((m) => [m.x, m.z]), [[1.5, 0.5], [2.5, 0.5], [3.5, 0.5]])
  assert.equal(path[2].toBreak.length, 1)
})

test('after a mob that keeps moving, it still sets off (its plan started over each time the mob took a step)', async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  slowPlans(bot, 6)
  const mob = { position: new Vec3(12.5, 64, 0.5), isValid: true }
  bot.pathfinder.setGoal(new goals.GoalFollow(mob, 1.5), true)
  for (let i = 0; i < 40; i++) {
    mob.position.z += i % 8 < 4 ? 1 : -1 // back and forth, a block a tick
    await bot.tick()
  }
  assert.ok(bot.entity.position.x > 3, `got to ${bot.entity.position.x}`)
})

test('after a mob that moves while it is in mid-air, it lands first (it let go of the keys halfway through a jump, and fell 8 blocks)', async () => {
  const bot = walker((p) => (p.y < (p.x >= 3 ? 65 : 64) ? 'netherrack' : 'air'), new Vec3(0.5, 64, 0.5)) // a step up at x = 3
  const mob = { position: new Vec3(12.5, 65, 0.5), isValid: true }
  const dropped = []
  bot.on('path_reset', (reason) => dropped.push({ reason, onGround: bot.entity.onGround }))
  bot.pathfinder.setGoal(new goals.GoalFollow(mob, 1.5), true)
  let jumped = false
  for (let i = 0; i < 80; i++) {
    mob.position.z += i % 8 < 4 ? 1 : -1
    await bot.tick()
    jumped ||= !bot.entity.onGround
  }
  assert.ok(jumped && bot.entity.position.y >= 65, `up the step: ${bot.entity.position}`)
  assert.ok(dropped.some((d) => d.reason === 'goal_moved'), 'it does follow the mob about')
  assert.ok(dropped.filter((d) => d.reason === 'goal_moved').every((d) => d.onGround), 'but only from the ground')
})

test('called off in the middle of a jump, it still lands where it was going (it let go of the keys, and fell in the lava)', async () => {
  const stepUp = (p) => (p.y < (p.x >= 3 ? 65 : 64) ? 'netherrack' : 'air')
  for (const callOff of [(bot) => bot.pathfinder.setGoal(null), (bot) => bot.pathfinder.setGoal(new goals.GoalBlock(-3, 64, 0))]) {
    const bot = walker(stepUp, new Vec3(2.69, 64, 0.5)) // right up against it: no run-up to carry it over
    bot.pathfinder.goto(new goals.GoalBlock(6, 65, 0)).catch(() => {})
    for (let i = 0; i < 80 && !(bot.entity.position.y > 64.4); i++) await bot.tick()
    assert.ok(bot.entity.position.y > 64.4 && bot.entity.position.x < 3, `in mid-air before the step: ${bot.entity.position}`)
    callOff(bot)
    const letGo = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) bot.setControlState(k, false) }
    letGo() // (as stopping a job does)
    while (!bot.entity.onGround) await bot.tick()
    assert.equal(bot.entity.position.y, 65, `on the step, not back down in front of it: ${bot.entity.position}`)
    await bot.tick()
    if (!bot.pathfinder.goal) assert.equal(bot.getControlState('forward'), false, 'and stops there')
  }
})

test("lets go of 'back' once the block is down (it walked backwards off its bridge)", async () => {
  const bot = walker(flat, new Vec3(0.5, 64, 0.5))
  bot.pathfinder.goto(new goals.GoalBlock(8, 64, 0)).catch(() => {})
  await bot.tick(3)
  bot.setControlState('back', true)
  await bot.tick()
  assert.equal(bot.getControlState('back'), false)
})

test('stopped while leaning out over an edge, it steps back, not into the middle of nothing', async () => {
  const bot = walker((p) => (p.y < 64 && p.x <= 0 ? 'netherrack' : 'air'), new Vec3(1.2, 64, 0.5))
  fixHangingOverEdge(bot)
  bot.pathfinder.setGoal(new goals.GoalBlock(-8, 64, 0))
  bot.pathfinder.stop()
  bot.pathfinder.setGoal(null)
  assert.equal(Math.floor(bot.entity.position.x), 0)
  await bot.tick(20)
  assert.equal(bot.entity.position.y, 64, "didn't fall")
})
