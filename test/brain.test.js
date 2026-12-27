// Brain tests: goal order, switching to something more important, and
// backing off from goals that fail. Uses fake goals; no server needed.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Brain } from '../src/brain/brain.js'
import { sleep } from '../src/util.js'

const fakeBot = () => ({ pathfinder: { stop () {} }, collectBlock: { cancelTask: async () => {} } })

function brainWith (goals) {
  const said = []
  const brain = new Brain(fakeBot(), { log: () => {}, say: (t) => said.push(t), goals })
  return { brain, said }
}

// Run the brain for a while, then stop it.
async function runFor (brain, ms) {
  const controller = new AbortController()
  const done = brain.run(controller.signal).catch(() => {})
  await sleep(ms)
  controller.abort()
  await done
}

test('works through goals in order', async () => {
  const order = []
  const state = { a: false, b: false }
  const { brain } = brainWith([
    { name: 'a', isDone: () => state.a, run: async () => { order.push('a'); state.a = true } },
    { name: 'b', isDone: () => state.b, run: async () => { order.push('b'); state.b = true } }
  ])
  await runFor(brain, 50)
  assert.deepEqual(order, ['a', 'b'])
})

test('drops a goal when a more important one comes up (night falls)', async () => {
  const world = { night: false, slept: false }
  const events = []
  const { brain, said } = brainWith([
    {
      name: 'get through the night',
      isDone: () => !world.night || world.slept,
      run: async () => { events.push('sleep'); world.slept = true }
    },
    {
      name: 'make a bed',
      isDone: () => false,
      run: async (signal) => { events.push('bed'); await sleep(60_000, signal) }
    }
  ])
  setTimeout(() => { world.night = true }, 100)
  await runFor(brain, 2600) // the brain checks priorities every 2s
  assert.deepEqual(events.slice(0, 2), ['bed', 'sleep'])
  assert.ok(said.some((s) => s.includes('Dropping "make a bed"')))
  assert.equal(brain.failures.has('make a bed'), false, "being set aside isn't a failure")
})

test('a failing goal waits before retrying, and others go ahead meanwhile', async () => {
  let attempts = 0
  let otherRan = false
  const { brain, said } = brainWith([
    { name: 'flaky', isDone: () => false, run: async () => { attempts++; throw new Error('no trees') } },
    { name: 'other', isDone: () => otherRan, run: async () => { otherRan = true } }
  ])
  await runFor(brain, 100)
  assert.equal(attempts, 1, 'not retried straight away')
  assert.ok(otherRan)
  assert.ok(said.some((s) => s.includes("Couldn't flaky (no trees)")))
  assert.ok(brain.failures.get('flaky').retryAt > Date.now())
})

test('something more urgent for just a moment (items on the crafting grid seem gone) is no reason to drop a goal', { timeout: 15_000 }, async () => {
  let checks = 0
  let finished = false
  const { brain, said } = brainWith([
    { name: 'urgent', isDone: () => checks++ !== 1, run: async () => {} },
    { name: 'craft', isDone: () => finished, run: async (signal) => { await sleep(4500, signal); finished = true } }
  ])
  await runFor(brain, 5000)
  assert.ok(finished)
  assert.ok(!said.some((t) => t.startsWith('Dropping')), said.join('; '))
})

test('a goal with a time limit of its own', async () => {
  const { brain, said } = brainWith([{ name: 'slow', timeLimitMs: 50, isDone: () => false, run: (signal) => sleep(5000, signal) }])
  await runFor(brain, 300)
  assert.ok(said.some((t) => /Couldn't slow \(it was taking too long\)/.test(t)), said.join('; '))
})

test("a goal that's never done and does nothing doesn't freeze the bot: other goals get their turn", async () => {
  let runs = 0
  let otherRan = false
  let ticks = 0
  const ticking = setInterval(() => ticks++, 10)
  const { brain, said } = brainWith([
    { name: 'spin', isDone: () => false, run: async () => { runs++; if (runs > 1000) throw new Error('spinning') } },
    { name: 'other', isDone: () => otherRan, run: async () => { otherRan = true } }
  ])
  const stop = new AbortController()
  const running = brain.run(stop.signal).catch(() => {})
  await sleep(1200)
  stop.abort()
  await running
  clearInterval(ticking)
  assert.ok(ticks > 50, `timers kept going: ${ticks}`)
  assert.ok(runs <= 6, `tried it a few times, not ${runs}`)
  assert.ok(otherRan)
  assert.ok(said.some((t) => t.startsWith("Couldn't spin")), said.join('; '))
})
