// Making the pathfinder plan a whole route first, and then stick to it.
//
// mineflayer-pathfinder starts walking while it's still planning, along the
// best half of a route it has so far. That half changes every tick, so the
// bot sets off one way, turns, hops toward something else, and by the time
// the plan is done it isn't standing where the plan begins. Seen live, with
// a recorder running: it jumped for one route, the plan changed in mid-air,
// it let go of the keys and came down in lava. And again: it had hopped off
// the block its route began on, was moved to the middle of one with no floor
// (to dig from there), and fell into lava, and died.
//
// It also drops its route each time a block changes near it, its own digging
// included, and plans the rest all over again: twice for every block of
// tunnel. Waiting for a whole plan each time would take for ever. So a route
// stays good while the only changes are the ones it meant to make.

import pathfinderPkg from 'mineflayer-pathfinder'
import { stepBack } from './fixes.js'

const CHASE_THINK_MS = 500 // after something that moves: a quick plan, or as far as it got
const CHASE_KEEP_MS = 1000 // ...then follow that a while, before looking where it is now
const OFF_THE_START = 1.2 // blocks from where a plan begins: too far to follow it
const MAX_RESTARTS = 3 // (pushed about by a current, say: then make do)
const ENDED_SHORT_TICKS = 4 // a route's done, but we're not there: plan again
const LANDING_TICKS = 25 // a jump takes 12, and a drop we'd planned not much more
const KEYS = ['forward', 'back', 'left', 'right', 'jump', 'sprint']

/** mineflayer-pathfinder, as a mineflayer plugin, with the above seen to. */
export function pathfinder (bot, options) {
  const listenersOf = (event) => new Set(bot.listeners(event))
  const before = { blockUpdate: listenersOf('blockUpdate'), chunkColumnLoad: listenersOf('chunkColumnLoad') }
  pathfinderPkg.pathfinder(bot, options)
  const route = keepToRoutes(bot)
  // Its own reactions to a changed block and a new chunk: drop the route.
  // Only let through what isn't part of the plan.
  const only = (event, matters) => {
    for (const listener of bot.listeners(event)) {
      if (before[event].has(listener)) continue
      bot.removeListener(event, listener)
      bot.on(event, (...args) => { if (matters(...args)) listener(...args) })
    }
  }
  only('blockUpdate', (was, now) => !(was && now && route.expects(was, now)))
  only('chunkColumnLoad', () => !bot.pathfinder.isMoving())
}

const key = (p) => `${p.x},${p.y},${p.z}`

function keepToRoutes (bot) {
  const finder = bot.pathfinder
  let goal = null
  let dynamic = false
  let start = null // where the plan we're waiting for begins
  let restarts = 0
  let status = null
  let idleTicks = 0
  let toDig = new Set() // what the route we're on is going to change
  let toBuild = new Set()
  let thinkMs // for this goal, if not the usual
  let keepUntil = 0 // chasing: don't plan again before this
  const patient = new WeakSet() // goals made to wait for that

  let steps = [] // the route we're on (the pathfinder takes steps off the front as it goes)
  let landing = null // cut off in mid-air: the step we were on our way to, and for how long

  const setGoal = finder.setGoal
  finder.setGoal = (newGoal, isDynamic = false) => {
    if (inTheAir() && steps[0] && !landing) landing = { to: steps[0], ticks: 0 }
    if (newGoal !== goal) restarts = 0
    goal = newGoal ?? null
    dynamic = isDynamic
    status = null
    idleTicks = 0
    thinkMs = isDynamic ? CHASE_THINK_MS : undefined
    keepUntil = 0
    if (isDynamic && newGoal?.hasChanged) waitForPlan(newGoal)
    setGoal(newGoal, isDynamic)
  }
  // It starts its plan over each time what it's after has moved. If that takes
  // longer to plan than the mob takes to move a block, it never sets off.
  // (Nor in mid-air: it let go of the keys halfway through a jump over a
  // corner, and fell 8 blocks.)
  const inTheAir = () => bot.entity.onGround === false && !bot.entity.isInWater
  const waitForPlan = (to) => {
    if (patient.has(to)) return
    patient.add(to)
    const hasChanged = to.hasChanged.bind(to)
    to.hasChanged = () => status !== 'partial' && Date.now() >= keepUntil && !inTheAir() && hasChanged()
  }
  bot.on('goal_reached', () => { if (!dynamic) goal = null })
  bot.on('path_stop', () => { goal = null })

  const getPathTo = finder.getPathTo
  finder.getPathTo = (movements, to, timeout = thinkMs) => {
    // Halfway over an edge (a new route can come at any point of a step): back onto the block first.
    const back = bot.entity.onGround && !bot.entity.isInWater && stepBack(bot)
    if (back) Object.assign(bot.entity.position, back)
    start = bot.entity.position.clone()
    return getPathTo(movements, to, timeout)
  }

  // Before anyone else sees a new route (and the pathfinder takes `results.path` from here).
  bot.prependListener('path_update', (results) => {
    const tookAWhile = status === 'partial'
    status = results.status
    idleTicks = 0
    steps = results.path
    toDig = new Set()
    toBuild = new Set()
    if (results.status === 'partial') return wait(results)
    // Moved since it began planning (pushed, hit, carried off)? Then it's no good from here.
    const { position, onGround } = bot.entity
    const off = start && Math.hypot(position.x - start.x, position.z - start.z)
    if (off > OFF_THE_START && onGround && restarts < MAX_RESTARTS && goal) {
      restarts++
      wait(results)
      setGoal(goal, dynamic)
      return
    }
    restarts = 0
    if (dynamic && tookAWhile) keepUntil = Date.now() + CHASE_KEEP_MS
    followable(results.path)
    for (const move of results.path) {
      for (const p of move.toBreak) toDig.add(key(p))
      for (const p of move.toPlace) if (!p.useOne) toBuild.add(key({ x: p.x + p.dx, y: p.y + p.dy, z: p.z + p.dz }))
    }
  })

  // Stand still while it plans. (In water, keepAfloat holds us up.)
  const wait = (results) => {
    results.path.length = 0
    for (const k of KEYS) if (bot.getControlState(k)) bot.setControlState(k, false)
  }

  // A walk that's called off (time's up, a fight, another goal) lets go of the
  // keys at once. Halfway through a jump that was a fall into whatever it was
  // jumping over: lava, once. So come down where the step was going first.
  bot.on('physicsTick', () => {
    if (!landing) return
    const { position: p, onGround, isInWater, isInLava } = bot.entity
    const dx = landing.to.x - p.x
    const dz = landing.to.z - p.z
    const over = onGround || isInWater || isInLava || ++landing.ticks > LANDING_TICKS || Math.hypot(dx, dz) > 2
    if (over) landing = null
    if (over && finder.isMoving()) return // on its new way
    const there = Math.hypot(dx, dz) < 0.15
    if (!over && !there) bot.look(Math.atan2(-dx, -dz), 0, true)
    bot.setControlState('forward', !over && !there)
  })

  // It leans out backwards to put a block down in front of an edge. If the
  // block came down while it wasn't quite in place, "back" stayed pressed, and
  // it walked off the other end of its bridge.
  bot.on('physicsTick', () => {
    if (finder.isMoving() && !finder.isBuilding() && bot.getControlState('back')) bot.setControlState('back', false)
  })

  // A route walked to its end that didn't get us there: plan on from here.
  bot.on('physicsTick', () => {
    if (!goal || finder.isMoving() || status !== 'success') { idleTicks = 0; return }
    if (goal.isEnd(bot.entity.position.floored()) || ++idleTicks < ENDED_SHORT_TICKS) return
    idleTicks = 0
    setGoal(goal, dynamic)
  })

  /**
   * Go to a goal, as the pathfinder's own goto does. If it can't work out the
   * whole way in time, it goes as far as it had worked out, and then rejects
   * with a Timeout.
   * @param opts.think - ms it may take to work it out (default: the pathfinder's thinkTimeout)
   */
  finder.goto = (to, { think } = {}) => new Promise((resolve, reject) => {
    let partway = false
    const fail = (name, message) => done(Object.assign(new Error(message), { name }))
    const on = {
      goal_reached: () => done(),
      path_stop: () => fail('PathStopped', 'Path was stopped before it could be completed! Thus, the desired goal was not reached.'),
      goal_updated: (newGoal) => { if (newGoal !== to) fail('GoalChanged', 'The goal was changed before it could be completed!') },
      path_update: (results) => {
        if (results.status === 'partial' || (status === null && results.path.length === 0)) return // still planning
        if (results.path.length === 0) return done()
        if (results.status === 'noPath') return fail('NoPath', 'No path to the goal!')
        partway = results.status === 'timeout'
      },
      physicsTick: () => { if (partway && !finder.isMoving()) fail('Timeout', 'Took too long to work out the way to the goal') }
    }
    const done = (err) => {
      for (const [event, listener] of Object.entries(on)) bot.removeListener(event, listener)
      setTimeout(() => { // (let the pathfinder finish its step first)
        if (!err) return resolve()
        if (goal === to) finder.setGoal(null) // it would walk on, toward a goal nobody's waiting for
        reject(err)
      }, 0)
    }
    for (const [event, listener] of Object.entries(on)) bot.on(event, listener)
    finder.setGoal(to)
    thinkMs = think
  })

  return {
    expects: (was, now) => {
      const p = key(now.position)
      if (toDig.has(p)) return now.boundingBox === 'empty' && !['lava', 'water', 'fire'].includes(now.name)
      return toBuild.has(p) && now.boundingBox === 'block' && was.boundingBox === 'empty'
    }
  }
}

/**
 * Make a finished plan safe to follow to its end without planning again.
 * - Walk to the middle of each block. The pathfinder leaves every step from
 *   the first one with digging in it as whole numbers, which is the block's
 *   corner: right on the edge, along a drop or lava.
 * - The planner looks at the world as it is now, and forgets what the route
 *   itself changes. Dig each block only once, and stop short of a step that
 *   stands on a block we'll have dug away (it plans on from there).
 */
export function followable (path) {
  const dug = new Set()
  for (let i = 0; i < path.length; i++) {
    const move = path[i]
    if (Number.isInteger(move.x)) move.x += 0.5
    if (Number.isInteger(move.z)) move.z += 0.5
    const floor = key({ x: Math.floor(move.x), y: Math.floor(move.y) - 1, z: Math.floor(move.z) })
    move.toBreak = move.toBreak.filter((p) => !dug.has(key(p)))
    for (const p of move.toPlace) dug.delete(key({ x: p.x + p.dx, y: p.y + p.dy, z: p.z + p.dz }))
    if (dug.has(floor) && i > 0) {
      path.length = i
      return path
    }
    for (const p of move.toBreak) dug.add(key(p))
  }
  return path
}
