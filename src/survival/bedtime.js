// Bedtime: at night in the overworld, when the bot is waiting for commands
// and nothing dangerous is close, it goes to bed. That also lets the night
// be skipped, which needs every player asleep.
//
// It never interrupts a job: a command wakes it up, and once the job is done
// it goes back to bed. !stop keeps it up for the rest of that night. While
// playing on its own (!auto), the brain's "get through the night" goal does
// this instead.

import { isNight, nightNumber, hasBed, sleepInBed, danger } from '../skills/night.js'

const CHECK_EVERY_MS = 5000
const RETRY_AFTER_MS = 30_000 // after a failed try (no room for the bed, say)

export class Bedtime {
  /** @param isIdle - true while the bot is waiting for commands */
  constructor (bot, { tasks, isIdle, log, say }) {
    this.bot = bot
    this.tasks = tasks
    this.isIdle = isIdle
    this.log = log
    this.say = say
    this.stayUpNight = null // the night !stop said to stay up
    this.noBedNight = null // the night we said we have no bed (once is enough)
    this.triedAt = 0
  }

  start () {
    const timer = setInterval(() => this.check(), CHECK_EVERY_MS)
    this.bot.once('end', () => clearInterval(timer))
  }

  /** !stop: don't go back to bed by ourselves until the next night. */
  stayUpTonight () {
    if (isNight(this.bot)) this.stayUpNight = nightNumber(this.bot)
  }

  /** Is it time to go to bed now? */
  shouldSleep () {
    const bot = this.bot
    if (!bot.entity || bot.isSleeping || bot.health <= 0 || !this.isIdle() || !isNight(bot)) return false
    const night = nightNumber(bot)
    if (this.stayUpNight === night || Date.now() - this.triedAt < RETRY_AFTER_MS) return false
    if (!hasBed(bot)) {
      if (this.noBedNight !== night) this.say("It's night, but I don't have a bed to sleep in.")
      this.noBedNight = night
      return false
    }
    return danger(bot) === null
  }

  check () {
    if (!this.shouldSleep()) return
    this.triedAt = Date.now()
    this.say("It's night: going to bed.")
    this.tasks.run('sleep for the night', (signal) => sleepInBed(this.bot, { signal, log: this.log }))
  }
}
