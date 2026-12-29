// Starts the bot: connects to the server, loads plugins, turns on survival
// reflexes, and listens for chat commands.
//
//   npm start                              join and wait for chat commands
//   npm start -- --auto                    play on its own (reconnects if dropped)
//   npm start -- --get stone_pickaxe       do one job as soon as it spawns
//   npm start -- --wood 10 --exit          chop 10 logs, then disconnect

import { parseArgs, format } from 'node:util'
import { appendFileSync, createWriteStream, mkdirSync, renameSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import mineflayer from 'mineflayer'
import collectBlockPkg from 'mineflayer-collectblock'
import { config } from './config.js'
import { createMovements, guardEdges, adjustDrops, learnStuckSteps } from './movement.js'
import { fixRegistry, fixToolPlugin, fixPathfinderStop, fixTowerPlacement, fixPathStartInAir, fixSkippedSteps, fixBlockSearch, fixWallCollisions, fixHangingOverEdge } from './fixes.js'
import { keepEyesDown } from './skills/gaze.js'
import { logFights, recordAccidents } from './debug.js'
import { pathfinder } from './routes.js'
import { buildGatherData } from './planner/sources.js'
import { TaskRunner } from './tasks.js'
import { Reflexes } from './survival/reflexes.js'
import { Bedtime } from './survival/bedtime.js'
import { Brain } from './brain/brain.js'
import { createCommandHandler, parseItem } from './commands.js'
import { collect } from './skills/collect.js'
import { obtain } from './skills/obtain.js'
import { countItem, inventorySummary } from './skills/inventory.js'
import { announceBreaks } from './skills/equipment.js'
import { watchForWin } from './end/dragon.js'
import { enterWorld, worldId } from './state.js'
import { watchDeaths, fetchThings } from './survival/belongings.js'

const { values: cli } = parseArgs({
  options: {
    auto: { type: 'boolean', default: false }, // play on its own
    get: { type: 'string' }, // e.g. --get stone_pickaxe
    count: { type: 'string', default: '1' },
    wood: { type: 'string' }, // e.g. --wood 10
    exit: { type: 'boolean', default: false } // disconnect when the job is done
  }
})

// Everything it logs also goes to a file (.endeavor/endeavor.log), so what
// happened can be read afterwards. The previous one is kept as endeavor.log.1
// once it gets big.
const LOG_FILE = process.env.ENDEAVOR_LOG ?? join(dirname(fileURLToPath(import.meta.url)), '..', '.endeavor', 'endeavor.log')
mkdirSync(dirname(LOG_FILE), { recursive: true })
try { if (statSync(LOG_FILE).size > 10_000_000) renameSync(LOG_FILE, `${LOG_FILE}.1`) } catch {}
const logFile = createWriteStream(LOG_FILE, { flags: 'a' })
const log = (...args) => {
  const line = format(new Date().toLocaleString(), ...args)
  console.log(line)
  logFile.write(line + '\n')
}

// Why it went, if it goes suddenly: a crash's message only went to the
// terminal, and the file just stopped. (Written at once: the stream above
// wouldn't get the chance.)
const lastWords = (text) => {
  try { appendFileSync(LOG_FILE, `${new Date().toLocaleString()} ${text}\n`) } catch {}
}
process.on('uncaughtExceptionMonitor', (err) => lastWords(`Crashed: ${err?.stack ?? err}`))
for (const [name, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) {
  process.once(name, () => {
    lastWords(`Stopped from outside (${name === 'SIGINT' ? 'Ctrl+C' : name})`)
    process.exit(128 + number)
  })
}

// Survives reconnects, unlike the bot object.
const state = {
  auto: cli.auto,
  quitting: false,
  startupJobDone: false
}

function connect () {
  log(`Connecting to ${config.host}:${config.port} as ${config.username} (Minecraft ${config.version})`)
  const bot = mineflayer.createBot({
    host: config.host,
    port: config.port,
    username: config.username,
    version: config.version,
    auth: config.auth
  })
  bot.setMaxListeners(50) // (it's many small parts, each listening for itself)
  bot.loadPlugin(pathfinder)
  bot.loadPlugin(collectBlockPkg.plugin)

  let world = null
  let simulationDistance // in chunks: how far around us the world is running
  bot._client.on('login', (packet) => {
    world = worldId(packet, `${config.host}:${config.port}`)
    simulationDistance = packet.simulationDistance
  })

  // Talk in game chat and in the terminal. Chat lines max out at 256 characters.
  const say = (text) => {
    log(`[chat] ${text}`)
    for (let i = 0; i < text.length; i += 250) bot.chat(text.slice(i, i + 250))
  }

  bot.once('spawn', async () => {
    // The world arrives in chunks after spawning; look around only once it's here.
    await bot.waitForChunksToLoad()
    if (!enterWorld(world, () => bot.time.age)) log("I haven't been in this world before: starting from the beginning")
    fixRegistry(bot.registry)
    fixToolPlugin(bot)
    fixPathfinderStop(bot)
    fixTowerPlacement(bot)
    fixPathStartInAir(bot)
    fixSkippedSteps(bot)
    fixBlockSearch(bot)
    fixWallCollisions()
    fixHangingOverEdge(bot)
    keepEyesDown(bot)

    bot.pathfinder.setMovements(createMovements(bot))
    guardEdges(bot)
    learnStuckSteps(bot, log)
    adjustDrops(bot)
    // ENDEAVOR_DEBUG_PATH=1: log every route the pathfinder plans, and why it drops one.
    if (process.env.ENDEAVOR_DEBUG_PATH) {
      let route = []
      let putBack = 0
      bot.on('forcedMove', () => putBack++)
      bot.on('path_update', (r) => { route = r.path })
      bot.on('path_update', (r) => log(`path: ${r.status}, ${r.path.length} steps (${r.visitedNodes} looked at), from ${bot.entity.position.floored()}${r.path.length ? ` to ${r.path.at(-1).x},${r.path.at(-1).y},${r.path.at(-1).z}` : ''}`))
      bot.on('path_reset', (reason) => {
        log(`path reset: ${reason} at ${bot.entity.position.floored()}`)
        if (reason !== 'stuck') return
        const keys = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].filter((key) => bot.getControlState(key)).join('+')
        const next = route.slice(0, 3).map((n) => `${n.x},${n.y},${n.z}${n.toBreak.length ? ' dig' : ''}${n.toPlace.length ? ' place' : ''}`).join(' > ')
        log(`  stuck: at ${bot.entity.position}, ${bot.entity.onGround ? 'on the ground' : 'in the air'}, moving ${bot.entity.velocity}, pressing ${keys || 'nothing'}, holding ${bot.heldItem?.name}${bot.pathfinder.isMining() ? ', digging' : ''}${bot.pathfinder.isBuilding() ? ', building' : ''}, put back by the server ${putBack} times; next: ${next}`)
      })
      const placeBlock = bot.placeBlock.bind(bot)
      bot.placeBlock = (ref, face, ...rest) => placeBlock(ref, face, ...rest).catch((err) => {
        const p = bot.entity.position
        log(`place failed: ${err.message} (against ${ref?.name} at ${ref?.position}, face ${face}; we're at ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}, ${bot.entity.onGround ? 'on the ground' : 'in the air'}, holding ${bot.heldItem?.name})`)
        throw err
      })
    }
    // ENDEAVOR_DEBUG_FIGHT=1: log what each hit was made with, and how long
    // after a kill it has the drop. (The live tests turn this on.)
    if (process.env.ENDEAVOR_DEBUG_FIGHT) {
      logFights(bot, log)
      recordAccidents(bot, log)
    }
    // Ore is often 30+ blocks down; give the pathfinder longer to plan a dig route.
    bot.pathfinder.thinkTimeout = 10_000
    // collectBlock brings its own movement settings, which allow breaking
    // blocks next to lava. Without them it uses ours.
    bot.collectBlock.movements = null

    const gather = buildGatherData(bot.registry)
    const tasks = new TaskRunner(bot, { log, say })
    const brain = new Brain(bot, { gather, log, say })
    new Reflexes(bot, { tasks, log }).start()
    announceBreaks(bot, say)
    const bedtime = new Bedtime(bot, { tasks, isIdle: () => !state.auto && !tasks.busy, log, say })
    bedtime.start()

    const playOnMyOwn = () => tasks.run('play on my own', (signal) => brain.run(signal))
    const setAuto = (on) => {
      state.auto = on
      if (on) playOnMyOwn()
    }
    // After a chat job finishes, go back to playing if we were.
    const afterJob = () => { if (state.auto && !tasks.busy) playOnMyOwn() }

    // The game's won: that's it. (A second later it was off to fill a bucket.)
    watchForWin(bot, {
      won: () => {
        state.auto = false
        tasks.stop()
      },
      home: () => say("I beat the game! That's me done. Type !auto if you'd like me to play on.")
    })

    bot.on('chat', createCommandHandler(bot, { gather, tasks, brain, config, log, say, setAuto, afterJob, stayUp: () => bedtime.stayUpTonight() }))
    const belongings = watchDeaths(bot, { simulationDistance, log, say })
    let died = false
    bot.on('death', () => {
      say('I died!')
      died = true
      tasks.stop()
    })
    // Mineflayer respawns automatically; 'spawn' fires again when it does.
    // (It also fires on going through a portal: carry on with the job then.)
    bot.on('spawn', async () => {
      if (!died) return
      died = false
      const lostThings = await belongings.settle()
      if (died || (tasks.current && !tasks.current.reflex)) return // (died again, or was told to do something)
      if (state.auto) playOnMyOwn() // (that starts with getting them back)
      else if (lostThings) tasks.run('get my things back', (signal) => fetchThings(bot, { signal, log, say }))
    })

    const { x, y, z } = bot.entity.position.floored()
    log(`Spawned at ${x} ${y} ${z}. Type !help in game chat.`)

    if (state.auto) {
      say("I'm playing on my own. Type !auto off to stop, or !status to see what I'm doing.")
      playOnMyOwn()
    } else if (!state.startupJobDone) {
      state.startupJobDone = true
      // (Started again without --auto, it stood there for minutes: nobody knew it was waiting.)
      if (!cli.get && !cli.wood) say("I'm waiting for commands. Type !auto and I'll play on my own.")
      runStartupJob(bot, gather, tasks, say)
    }
  })

  bot.on('kicked', (reason) => log('Kicked:', typeof reason === 'string' ? reason : JSON.stringify(reason)))
  bot.on('error', (err) => {
    log('Error:', err.message)
    if (err.code === 'ECONNREFUSED') log('Is the server running? Try: npm run server:start')
  })
  bot.on('end', (reason) => {
    log(`Disconnected (${reason})`)
    if (state.auto && !state.quitting) {
      log('Reconnecting in 10 seconds...')
      setTimeout(connect, 10_000)
    } else {
      process.exit(process.exitCode ?? 0)
    }
  })
}

// --get / --wood from the command line.
function runStartupJob (bot, gather, tasks, say) {
  const opts = (signal) => ({ signal, log, say })
  let job = null
  try {
    if (cli.wood) {
      const count = Number(cli.wood)
      const target = countItem(bot, gather.logs) + count
      job = {
        name: `chop ${count} logs`,
        run: (signal) => collect(bot, gather, gather.logs, Math.max(0, target - countItem(bot, gather.logs)), opts(signal))
      }
    } else if (cli.get) {
      const { item, count } = parseItem(bot, [cli.get, cli.count])
      job = { name: `get ${count} ${item}`, run: (signal) => obtain(bot, gather, item, count, opts(signal)) }
    }
  } catch (err) {
    log(err.message)
    if (cli.exit) quit(bot, 1)
    return
  }
  if (!job) return

  process.exitCode = 1 // until the job finishes; a disconnect midway counts as a failure
  tasks.run(job.name, job.run).then((ok) => {
    log(`Inventory: ${inventorySummary(bot)}`)
    if (cli.exit) quit(bot, ok ? 0 : 1)
  })
}

function quit (bot, code) {
  state.quitting = true
  process.exitCode = code
  bot.quit()
}

connect()
