// The brain: when the bot plays on its own, keep doing the most important
// goal that isn't done yet. Survival reflexes (fighting, eating) interrupt
// it as needed; afterwards the brain just picks up again.

import { buildGoals } from './goals.js'
import { sleep } from '../util.js'

const GOAL_TIME_LIMIT_MS = 10 * 60_000 // give up on a goal that takes longer than this (unless it has a timeLimitMs of its own)
const FIRST_RETRY_MS = 30_000
const MAX_RETRY_MS = 5 * 60_000
// A goal that isn't done, but whose work comes back at once with nothing done,
// would be picked again straight away, for ever, without a moment for anything
// else: the whole bot froze, and the server dropped it. So: a breather each
// time, and after a few of those in a row it counts as failed.
const NOTHING_DONE_MS = 500
const NOTHING_DONE_TIMES = 5
const BREATHER_MS = 100
const PRIORITY_CHECK_MS = 1000 // how often to check whether something more important came up

export class Brain {
  /** @param opts.goals - override the goal list (used by the tests) */
  constructor (bot, { gather, log, say, goals }) {
    this.bot = bot
    this.log = log
    this.say = say
    this.goals = goals ?? buildGoals(bot, { gather, log, say })
    this.failures = new Map() // goal name -> { count, retryAt }
    this.current = null
    this.idling = { name: null, times: 0 } // the goal that keeps coming back at once, nothing done
  }

  /** The goal to work on now, or null if everything is done (or waiting to retry). */
  next () {
    const now = Date.now()
    return this.goals.find((g) => !g.isDone() && !(this.failures.get(g.name)?.retryAt > now)) ?? null
  }

  /** What to call a goal in chat. (`name` stays the same throughout: it's what failures are kept under.) */
  title (goal) {
    return goal.title?.() ?? goal.name
  }

  /** Runs until the signal aborts. Restarting it is safe: it just re-checks the goals. */
  async run (signal) {
    let idleSaid = false
    while (true) {
      signal.throwIfAborted()
      const goal = this.next()
      if (!goal) {
        if (!idleSaid) this.say("I've done everything I know how to do for now.")
        idleSaid = true
        await sleep(10_000, signal)
        continue
      }
      idleSaid = false
      if (this.current !== goal.name) this.say(`Next: ${this.title(goal)}`)
      this.current = goal.name
      await this.attempt(goal, signal)
    }
  }

  async attempt (goal, signal) {
    // Each goal gets a time limit, so one that's stuck doesn't stall everything.
    // And if something more important comes up (night falls, we get hungry),
    // drop this goal for now: the loop will pick the more important one.
    const switchTo = new AbortController()
    const goalSignal = AbortSignal.any([signal, switchTo.signal, AbortSignal.timeout(goal.timeLimitMs ?? GOAL_TIME_LIMIT_MS)])
    const rank = this.goals.indexOf(goal)
    let wanted = null // what was more important at the last check
    const started = Date.now()
    const watcher = setInterval(() => {
      // Done some other way (picked one up, someone gave it to us)? Move on.
      if (goal.isDone()) {
        clearInterval(watcher)
        switchTo.abort()
        return
      }
      const next = this.next()
      // Only if it still is at the next check: while it's crafting, what we
      // have is on the crafting grid for a moment, and seems to be gone.
      const urgent = next && this.goals.indexOf(next) < rank ? next : null
      const still = urgent && urgent === wanted
      wanted = urgent
      if (still) {
        clearInterval(watcher)
        this.say(`Dropping "${this.title(goal)}" for now: ${this.title(next)}`)
        switchTo.abort()
      }
    }, PRIORITY_CHECK_MS)
    const stopMoving = () => {
      if (signal.aborted) return
      this.bot.pathfinder.stop()
      this.bot.collectBlock.cancelTask().catch(() => {})
    }
    goalSignal.addEventListener('abort', stopMoving, { once: true })
    try {
      await goal.run(goalSignal)
      if (!goal.isDone() && Date.now() - started < NOTHING_DONE_MS) {
        this.idling = { name: goal.name, times: this.idling.name === goal.name ? this.idling.times + 1 : 1 }
        await sleep(BREATHER_MS, signal)
        if (this.idling.times >= NOTHING_DONE_TIMES && !goal.isDone()) {
          this.idling = { name: null, times: 0 }
          throw new Error("there's nothing more I can do for it right now")
        }
        return
      }
      this.idling = { name: null, times: 0 }
      this.failures.delete(goal.name)
    } catch (err) {
      if (signal.aborted) throw err // stopped or interrupted by a reflex: not the goal's fault
      if (switchTo.signal.aborted) return // set aside for something more important: not a failure
      const reason = goalSignal.aborted ? 'it was taking too long' : err.message
      const f = this.failures.get(goal.name) ?? { count: 0 }
      f.count++
      const wait = goal.retryAfterMs ?? Math.min(FIRST_RETRY_MS * 2 ** (f.count - 1), MAX_RETRY_MS)
      f.retryAt = Date.now() + wait
      this.failures.set(goal.name, f)
      this.say(`Couldn't ${this.title(goal)} (${reason}). I'll come back to it in ${Math.round(wait / 1000)}s.`)
      this.log(err.stack)
    } finally {
      clearInterval(watcher)
      goalSignal.removeEventListener('abort', stopMoving)
    }
  }

  /** A one-line status for chat. */
  status () {
    const done = this.goals.filter((g) => g.milestone && (g.achieved ?? g.isDone)()).map((g) => g.label)
    const next = this.next()
    return `Working on: ${next ? this.title(next) : 'nothing'}. Done: ${done.join(', ') || 'nothing yet'}.`
  }
}
