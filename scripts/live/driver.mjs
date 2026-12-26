// The test player ("Tester"): joins a live-test server, plays a scenario's
// steps (chat to Endeavor, console commands, waits), prints what happens,
// and checks the results. Run through run.mjs.
//
// Steps:
//   { "console": "time set day" }          a server console command
//   { "chat": "!come" }                    Tester says something
//   { "wait": 5 }                          seconds
//   { "control": "jump", "on": true }      Tester holds a key
//   { "where": true }                      print Endeavor's position, health, and hostile mobs near
//   { "trace": 20, "every": 1 }            print that for a while
//   { "trace": 600, "untilLog": "Done" }   ...ending early once Endeavor's log has a line like this
//   { "trace": 600, "untilNear": [0, 64, 0], "within": 12 }   ...or once it's this close to a spot
//   { "trace": 600, "follow": true }       ...with Tester (a spectator) going along, on long trips
//   { "waitFor": "Done", "timeout": 60 }   wait for a chat line from Endeavor (regex)
//   { "markLog": true }                     log checks count from here (run.mjs adds one after a setup)
// Checks (each one passes or fails; the run fails if any does):
//   { "check": "survives", "health": 10 }                         Endeavor's health at least this
//   { "check": "got rods", "chat": "!inv", "expect": "Blaze Rod" }  Endeavor's reply matches
//   { "check": "no angry piglins", "console": "execute if entity ...", "expect": "Test failed" }
//   { "check": "arrived", "near": [0, 64, 0], "within": 3 }       Endeavor is this close
//   { "check": "got away", "farFrom": [0, 64, 0], "atLeast": 30 } Endeavor is at least this far off
//   { "check": "kept calm", "notInLog": "fight zombified_piglin" }  Endeavor's log has no such line (this run)
//   { "check": "defended", "inLog": "shield from ghast|hit back" }  ...or has one
//   { "check": "never fell", "neverBelow": 98.5 }                   Endeavor's lowest height since the last markLog

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { consoleCommand, serverLog } from './server.mjs'

const require = createRequire(import.meta.url)
const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')

export async function runSteps ({ world, port, steps, version, endeavorLog, log = console.log }) {
  let logStart = endeavorLog ? readFileSync(endeavorLog, 'utf8').length : 0
  const endeavorSaid = () => endeavorLog ? readFileSync(endeavorLog, 'utf8').slice(logStart) : ''
  const started = Date.now()
  const stamp = () => `[+${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s]`
  const consoleStart = serverLog(world).length
  const heard = []
  const results = []
  const bot = mineflayer.createBot({ host: '127.0.0.1', port, username: 'Tester', version, auth: 'offline' })
  bot.on('chat', (user, message) => {
    if (user === 'Tester') return
    heard.push(`${user}: ${message}`)
    log(stamp(), `<${user}> ${message}`)
  })
  bot.on('kicked', (reason) => log('Tester kicked:', JSON.stringify(reason)))
  bot.on('error', (err) => log('Tester error:', err.message))
  await new Promise((resolve) => bot.once('spawn', resolve))

  const endeavor = () => bot.players.Endeavor?.entity
  // Endeavor's lowest height, sampled 5 times a second (from the last markLog on).
  let lowest = Infinity
  let lowestAt = null
  const sampler = setInterval(() => {
    const e = endeavor()
    if (e && e.position.y < lowest) { lowest = e.position.y; lowestAt = e.position.clone() }
  }, 200)
  const healthOf = (e) => e?.metadata?.[9]
  const where = () => {
    const e = endeavor()
    if (!e) return log(stamp(), 'Endeavor: not in sight')
    const mobs = Object.values(bot.entities)
      .filter((m) => m !== e && m.type !== 'player' && ['hostile', 'mob'].includes(m.type) && m.position.distanceTo(e.position) < 24)
      .map((m) => `${m.name}@${m.position.distanceTo(e.position).toFixed(0)}`).join(' ')
    const p = e.position
    log(stamp(), `Endeavor ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)} hp ${Math.round(healthOf(e) ?? -1)}${mobs ? `  mobs: ${mobs}` : ''}`)
  }
  const waitForChat = async (pattern, seconds) => {
    const re = new RegExp(pattern)
    const from = heard.length
    const until = Date.now() + seconds * 1000
    while (Date.now() < until) {
      const line = heard.slice(from).find((h) => re.test(h))
      if (line) return line
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return null
  }
  const record = (name, ok, detail) => {
    results.push({ name, ok, detail })
    log(stamp(), `${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? ` (${detail})` : ''}`)
  }

  for (const step of steps) {
    // From here on is what counts in Endeavor's log (not what happened while setting up).
    if (step.markLog && endeavorLog) logStart = readFileSync(endeavorLog, 'utf8').length
    if (step.markLog) { lowest = Infinity; lowestAt = null }
    if (step.console && !step.check) { log(stamp(), `console> ${step.console}`); consoleCommand(world, step.console) }
    if (step.chat && !step.check) { log(stamp(), `Tester> ${step.chat}`); bot.chat(step.chat) }
    if (step.control) bot.setControlState(step.control, step.on)
    if (step.wait) await new Promise((resolve) => setTimeout(resolve, step.wait * 1000))
    if (step.where) where()
    if (step.trace) {
      const until = Date.now() + step.trace * 1000
      const there = () => step.untilNear && endeavor()?.position.distanceTo(new Vec3(...step.untilNear)) <= step.within
      const done = () => there() || (step.untilLog && new RegExp(step.untilLog).test(endeavorSaid()))
      while (Date.now() < until && !done()) {
        where()
        if (step.follow) consoleCommand(world, 'execute at Endeavor run tp Tester ~ ~5 ~')
        const next = Date.now() + (step.every ?? 1) * 1000
        while (Date.now() < next && !done()) await new Promise((resolve) => setTimeout(resolve, 250))
      }
      if (done()) { log(stamp(), there() ? `Endeavor is within ${step.within} of ${step.untilNear}` : `saw /${step.untilLog}/ in Endeavor's log`); where() }
    }
    if (step.waitFor && !step.check) {
      const line = await waitForChat(step.waitFor, step.timeout ?? 60)
      log(stamp(), line ? `saw /${step.waitFor}/` : `timed out waiting for /${step.waitFor}/`)
    }
    if (!step.check) continue

    // Checks.
    if (step.health !== undefined) {
      const hp = healthOf(endeavor())
      record(step.check, hp !== undefined && hp >= step.health, `health ${hp === undefined ? '?' : Math.round(hp)}, needs ${step.health}`)
    } else if (step.chat) {
      log(stamp(), `Tester> ${step.chat}`)
      bot.chat(step.chat)
      const line = await waitForChat(step.expect, step.timeout ?? 10)
      record(step.check, Boolean(line), line ?? `no reply matching /${step.expect}/`)
    } else if (step.waitFor) {
      const line = await waitForChat(step.waitFor, step.timeout ?? 60)
      record(step.check, Boolean(line), line ?? `no /${step.waitFor}/ within ${step.timeout ?? 60}s`)
    } else if (step.console) {
      const { length } = serverLog(world)
      consoleCommand(world, step.console)
      // Up to 5 seconds for the reply (a busy server can take a while).
      const re = new RegExp(step.expect)
      let reply = ''
      for (let waited = 0; waited < 5000 && !re.test(reply); waited += 250) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        reply = serverLog(world, length).lines.map((l) => l.replace(/^.*?INFO\]: /, '')).join(' | ')
      }
      record(step.check, re.test(reply), reply)
    } else if (step.notInLog || step.inLog) {
      const re = new RegExp(step.notInLog ?? step.inLog)
      const line = endeavorSaid().split('\n').find((l) => re.test(l))
      record(step.check, step.inLog ? Boolean(line) : !line, line?.trim() ?? `no line matching /${re.source}/`)
    } else if (step.neverBelow !== undefined) {
      record(step.check, lowest >= step.neverBelow, lowestAt ? `lowest ${lowest.toFixed(1)}, at ${lowestAt.x.toFixed(1)} ${lowestAt.z.toFixed(1)}` : 'never seen')
    } else if (step.farFrom) {
      const e = endeavor()
      const d = e ? e.position.distanceTo(new Vec3(...step.farFrom)) : 0
      record(step.check, d >= step.atLeast, `${d.toFixed(1)} blocks away, needs ${step.atLeast}`)
    } else if (step.near) {
      const e = endeavor()
      const d = e ? e.position.distanceTo(new Vec3(...step.near)) : Infinity
      record(step.check, d <= step.within, `${d.toFixed(1)} blocks away`)
    }
  }
  clearInterval(sampler)
  // A setup command the server didn't understand (a renamed game rule, say)
  // means the test wasn't what it says it is: fail, don't carry on quietly.
  const rejected = serverLog(world, consoleStart).lines.filter((l) => /<--\[HERE\]|That position is not loaded/.test(l)).map((l) => l.replace(/^.*?INFO\]: /, ''))
  if (rejected.length > 0) record('the server carried out every console command', false, [...new Set(rejected)].join(' | '))
  bot.quit()
  return results
}
