// Chat commands. Type these in Minecraft chat, e.g. "!get stone pickaxe".

import { collect } from './skills/collect.js'
import { obtain, planFor } from './skills/obtain.js'
import { comeTo, giveTo } from './skills/players.js'
import { countItem, inventorySummary } from './skills/inventory.js'
import { eat } from './skills/eat.js'
import { hasBed, sleepInBed, shelter, noNightHere } from './skills/night.js'
import { gearSummary } from './skills/equipment.js'
import { describeStep } from './planner/planner.js'
import { makePortal } from './skills/portal.js'
import { goToNether, goHome } from './nether/travel.js'
import { getBlazeRods } from './nether/blaze.js'
import { getEnderPearls } from './nether/pearls.js'
import { openEndPortal, goToEnd } from './end/stronghold.js'
import { destroyCrystals } from './end/crystals.js'
import { slayDragon, leaveEnd } from './end/dragon.js'
import { onTheWayTo } from './skills/journey.js'
import { at } from './util.js'

const PREFIX = '!'

const HELP = [
  '!auto [off] - play on my own (or stop)',
  '!status - what I am up to, my health and food',
  '!wood [n] - chop n logs of any kind (default 16)',
  '!get <item> [n] - get an item: mine, hunt, craft or smelt. e.g. !get cooked beef 4',
  '!plan <item> [n] - show the steps without doing them',
  '!come - walk to you',
  '!give [item|logs] - bring you everything, or just one kind of item',
  '!eat - eat something now',
  '!nether - go through the portal to the Nether',
  '!home - come back from the Nether, through the portal I came by',
  '!rods [n] - get blaze rods from a Nether fortress (default 7)',
  '!pearls [n] - get ender pearls from endermen, best in a warped forest (default 12)',
  '!portal - build and light a Nether portal here (I get the obsidian and flint and steel first)',
  '!stronghold - find the stronghold with eyes of ender, and open its End portal',
  '!end - go to the End, through the portal I opened',
  '!crystals - destroy the crystals in the End',
  '!dragon - destroy the crystals, then kill the ender dragon',
  '!sleep - sleep in my bed, or dig in for the night (I also go to bed by myself at night when idle)',
  '!inv - list what I am carrying',
  '!stop - stop what I am doing (including !auto, and going to bed tonight)'
]

/**
 * @param ctx.setAuto - turn autonomous play on or off
 * @param ctx.afterJob - called when a chat job finishes (to resume autonomous play)
 * @param ctx.stayUp - !stop: don't go to bed by ourselves for the rest of the night
 */
export function createCommandHandler (bot, { gather, tasks, brain, config, log, say, setAuto, afterJob = () => {}, stayUp = () => {} }) {
  const opts = (signal) => ({ signal, log, say })
  // Run a job from chat. Jobs may be interrupted by reflexes and restarted,
  // so each one works out what's left to do when it (re)starts.
  const job = (name, fn) => tasks.run(name, fn).then(afterJob)

  const commands = {
    help () {
      for (const line of HELP) say(line)
    },

    auto (args) {
      const on = args[0]?.toLowerCase() !== 'off'
      setAuto(on)
      say(on ? "I'll play on my own. Type !auto off to stop." : 'OK, waiting for commands.')
    },

    status () {
      const { x, y, z } = bot.entity.position.floored()
      const air = bot.oxygenLevel < 20 ? `, air ${bot.oxygenLevel}/20` : ''
      const trip = onTheWayTo(bot)
      const going = trip ? ` On my way to ${trip.what} at ${at(trip.to)}, ${trip.left} blocks to go.` : ''
      const doing = tasks.busy ? brain.status() : "I'm waiting for commands (!auto: I'll play on my own)."
      say(`${doing}${going} Health ${Math.round(bot.health)}/20, food ${bot.food}/20${air}, at ${x} ${y} ${z}.`)
    },

    wood (args) {
      const count = parseCount(args[0], 16)
      const target = countItem(bot, gather.logs) + count
      job(`chop ${count} logs`, (signal) =>
        collect(bot, gather, gather.logs, Math.max(0, target - countItem(bot, gather.logs)), opts(signal)))
    },

    get (args) {
      const { item, count } = parseItem(bot, args)
      job(`get ${count} ${item}`, (signal) => obtain(bot, gather, item, count, opts(signal)))
    },

    plan (args) {
      const { item, count } = parseItem(bot, args)
      const plan = planFor(bot, gather, item, count)
      if (!plan.ok) return say(plan.reason)
      if (plan.steps.length === 0) return say(`I already have ${count} ${item}`)
      say(plan.steps.map((s, i) => `${i + 1}. ${describeStep(s, bot.registry)}`).join('  '))
    },

    come (args, username) {
      job(`come to ${username}`, (signal) => comeTo(bot, username, { gather, ...opts(signal) }))
    },

    give (args, username) {
      const what = args.join('_').toLowerCase()
      const which = what === ''
        ? () => true
        : what === 'logs' || what === 'wood'
          ? (name) => gather.logs.includes(name)
          : (name) => name === what
      job(`give ${what || 'everything'} to ${username}`, async (signal) => {
        const given = await giveTo(bot, username, which, { gather, ...opts(signal) })
        if (given === 0) say(`I don't have any ${what || 'items'}`)
      })
    },

    eat () {
      job('eat', async () => {
        if (!(await eat(bot))) say(bot.food >= 20 ? "I'm not hungry" : 'I have nothing good to eat')
      })
    },

    nether () {
      job('go to the Nether', (signal) => goToNether(bot, opts(signal)))
    },

    home () {
      job('go home', (signal) => (bot.game.dimension === 'the_end' ? leaveEnd : goHome)(bot, opts(signal)))
    },

    rods (args) {
      const count = parseCount(args[0], 7)
      // Counted from now: the job restarts after every fight, and mustn't move the goalposts.
      const total = countItem(bot, 'blaze_rod') + count
      job(`get ${count} blaze rods`, (signal) => getBlazeRods(bot, count, { ...opts(signal), total }))
    },

    pearls (args) {
      const count = parseCount(args[0], 12)
      const total = countItem(bot, 'ender_pearl') + count
      job(`get ${count} ender pearls`, (signal) => getEnderPearls(bot, count, { ...opts(signal), total }))
    },

    portal () {
      job('build a Nether portal', (signal) => makePortal(bot, gather, opts(signal)))
    },

    stronghold () {
      job('open the End portal', async (signal) => {
        // Make eyes of ender first, if it has what they're made of.
        const more = Math.min(countItem(bot, 'ender_pearl'), 2 * countItem(bot, 'blaze_rod') + countItem(bot, 'blaze_powder'))
        if (more > 0) await obtain(bot, gather, 'ender_eye', countItem(bot, 'ender_eye') + more, opts(signal))
        await openEndPortal(bot, opts(signal))
      })
    },

    end () {
      job('go to the End', (signal) => goToEnd(bot, opts(signal)))
    },

    crystals () {
      job('destroy the End crystals', (signal) => destroyCrystals(bot, opts(signal)))
    },

    dragon () {
      job('kill the ender dragon', async (signal) => {
        await destroyCrystals(bot, opts(signal))
        await slayDragon(bot, opts(signal))
      })
    },

    sleep () {
      const nowhere = noNightHere(bot)
      if (nowhere) return say(nowhere)
      job('sleep', (signal) => hasBed(bot) ? sleepInBed(bot, opts(signal)) : shelter(bot, opts(signal)))
    },

    inv () {
      say(`I have: ${inventorySummary(bot)}. Wearing: ${gearSummary(bot)}.`)
    },

    async stop () {
      setAuto(false)
      stayUp()
      if (!tasks.busy) return say("I'm not doing anything")
      await tasks.stop()
      say('Stopped')
    }
  }

  return function onChat (username, message) {
    if (username === bot.username || !message.startsWith(PREFIX)) return
    if (config.owner && username !== config.owner) return
    const [name, ...args] = message.slice(PREFIX.length).trim().split(/\s+/)
    const key = name.toLowerCase()
    const command = Object.hasOwn(commands, key) ? commands[key] : null
    if (!command) return say(`I don't know "${name}". Try !help`)
    log(`${username}: ${message}`)
    Promise.resolve()
      .then(() => command(args, username))
      .catch((err) => say(err.message))
  }
}

function parseCount (text, fallback) {
  if (text === undefined) return fallback
  const n = Number(text)
  if (!Number.isInteger(n) || n < 1) throw new Error(`"${text}" isn't a count`)
  return n
}

// "stone pickaxe 2" -> { item: 'stone_pickaxe', count: 2 }
export function parseItem (bot, args) {
  const words = [...args]
  const count = /^\d+$/.test(words.at(-1) ?? '') ? Number(words.pop()) : 1
  const item = words.join('_').toLowerCase().replace(/^minecraft:/, '')
  if (!item) throw new Error('Which item? e.g. !get stone pickaxe')
  if (!bot.registry.itemsByName[item]) throw new Error(`"${item}" isn't a Minecraft item name`)
  return { item, count }
}
