// What the bot works toward when it plays on its own, most important first.
// The brain does the first goal that isn't done yet.
//
// To teach the bot a new stage, add goals here. Item goals can reuse
// obtain(), which already knows how to mine, hunt, craft and smelt.

import { countItem } from '../skills/inventory.js'
import { obtain } from '../skills/obtain.js'
import { foodSupply } from '../skills/eat.js'
import { getFood as huntAndCook } from '../skills/food.js'
import { isNight, hasBed, sleepInBed, shelter } from '../skills/night.js'
import { hasArmor, hasShield } from '../skills/equipment.js'
import { hasPortal, makePortal } from '../skills/portal.js'
import { coverBlocks } from '../skills/cover.js'
import { wearingGold } from '../skills/mobs.js'
import { goToNether, goHome, loadState } from '../nether/travel.js'
import { getBlazeRods, leaveSpawner } from '../nether/blaze.js'
import { getEnderPearls } from '../nether/pearls.js'

const TIERS = ['wooden', 'stone', 'golden', 'copper', 'iron', 'diamond', 'netherite']
const TIER_RANK = { wooden: 0, golden: 0, stone: 1, copper: 1, iron: 2, diamond: 3, netherite: 4 }

/** Does the bot hold a `kind` (pickaxe, sword...) at least as good as `minTier`? */
export function hasTool (bot, kind, minTier) {
  return bot.inventory.items().some((item) => {
    const [tier, ...rest] = item.name.split('_')
    return rest.join('_') === kind && TIERS.includes(tier) && TIER_RANK[tier] >= TIER_RANK[minTier]
  })
}

const ENOUGH_FOOD = 40 // hunger points, about 5 steaks
const LOW_FOOD = 12
const TORCHES = 12 // make this many...
const LOW_TORCHES = 4 // ...when down to fewer than this
// Stage 6. Twelve eyes of ender take 12 pearls and 6 rods (two powder a
// rod); a seventh rod is to spare. The rest is for the trip: food (the
// Nether has none worth hunting), blocks to wall ourselves in with when
// badly hurt, a boat to trap endermen in.
export const BLAZE_RODS = 7
export const ENDER_PEARLS = 12
const NETHER_FOOD = 64 // hunger points, about 8 steaks
const NETHER_BLOCKS = 64 // (a cover takes about 10, and they're taken back down when it's safe)

/** Blaze rods we have, counting what we've already made of them (powder, eyes of ender). */
export function blazeRodsWorth (bot) {
  return countItem(bot, 'blaze_rod') + (countItem(bot, 'blaze_powder') + countItem(bot, 'ender_eye')) / 2
}

/** Ender pearls we have, counting eyes of ender made of them. */
export function pearlsWorth (bot) {
  return countItem(bot, 'ender_pearl') + countItem(bot, 'ender_eye')
}

/** A piece of gold armor, worn or carried. (Iron is better armor, but it's gold that piglins respect.) */
export const hasGoldPiece = (bot) => wearingGold(bot) || bot.inventory.items().some((i) => /^golden_(helmet|chestplate|leggings|boots)$/.test(i.name))

export const hasBoat = (bot) => bot.inventory.items().some((i) => /_(boat|raft)$/.test(i.name) && !i.name.includes('chest'))

/** The boat we're likeliest to make: from the wood we have most of (oak if none). */
export function likeliestBoat (bot) {
  const woods = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']
  const wood = (w) => countItem(bot, `${w}_planks`) + 4 * countItem(bot, `${w}_log`)
  return `${woods.reduce((best, w) => (wood(w) > wood(best) ? w : best), 'oak')}_boat`
}

/**
 * @returns {{ name: string, isDone: () => boolean, run: (signal) => Promise,
 *   retryAfterMs?: number, milestone?: boolean, label?: string }[]}
 */
export function buildGoals (bot, { gather, log, say }) {
  const opts = (signal) => ({ signal, log, say: log })
  const get = (item, count = 1) => (signal) => obtain(bot, gather, item, count, opts(signal))

  // Whatever animal is about, then cook it (see skills/food.js).
  const getFood = (signal) => huntAndCook(bot, gather, opts(signal))

  // Any color of bed will do. Sheep come in random colors, so after each
  // step re-pick the color we have the most wool for.
  const makeBed = async (signal) => {
    for (let i = 0; i < 30 && !hasBed(bot); i++) {
      const wool = gather.groups.get('white_wool').members
        .reduce((best, w) => (countItem(bot, w) > countItem(bot, best) ? w : best), 'white_wool')
      await obtain(bot, gather, wool.replace('_wool', '_bed'), 1, { ...opts(signal), steps: 1 })
    }
    if (!hasBed(bot)) throw new Error("I couldn't put a bed together")
  }

  // Any boat will do: re-pick the wood after each step, like the bed's wool.
  const makeBoat = async (signal) => {
    for (let i = 0; i < 20 && !hasBoat(bot); i++) await obtain(bot, gather, likeliestBoat(bot), 1, { ...opts(signal), steps: 1 })
    if (!hasBoat(bot)) throw new Error("I couldn't make a boat")
  }
  const inNether = () => bot.game.dimension === 'the_nether'
  const leaveNether = async (signal) => {
    await leaveSpawner(bot, opts(signal)) // (its blazes would have us fighting there for ever)
    await goHome(bot, opts(signal))
  }
  const netherDone = () => blazeRodsWorth(bot) >= BLAZE_RODS && pearlsWorth(bot) >= ENDER_PEARLS
  // The overworld's goals wait until we're back (a lost torch isn't worth looking for in the Nether).
  const overworld = (goal) => ({ ...goal, isDone: () => inNether() || goal.isDone() })

  return [
    {
      // Nothing worth eating in the Nether (hoglins fight back): home for more.
      name: 'go home for food',
      isDone: () => !inNether() || foodSupply(bot) >= LOW_FOOD,
      run: leaveNether
    },
    {
      name: 'get through the night',
      isDone: () => !isNight(bot),
      run: (signal) => hasBed(bot) ? sleepInBed(bot, opts(signal)) : shelter(bot, opts(signal)),
      retryAfterMs: 10_000 // e.g. "monsters nearby": fight, then try again soon
    },
    overworld({
      // Only urgent once the bot is actually getting hungry.
      name: 'find something to eat',
      isDone: () => foodSupply(bot) >= LOW_FOOD || bot.food >= 14,
      run: getFood
    }),
    // Stages 1-3: tools, food, a bed.
    overworld(milestone('a wooden pickaxe', () => hasTool(bot, 'pickaxe', 'wooden'), get('wooden_pickaxe'))),
    overworld(milestone('a stone pickaxe', () => hasTool(bot, 'pickaxe', 'stone'), get('stone_pickaxe'))),
    overworld(milestone('a stone sword', () => hasTool(bot, 'sword', 'stone'), get('stone_sword'))),
    overworld({ name: 'stock up on food', isDone: () => foodSupply(bot) >= ENOUGH_FOOD, run: getFood }),
    overworld(milestone('a bed', () => hasBed(bot), makeBed)),

    // Stage 4: iron. Torches first, since iron means going underground.
    overworld({
      name: 'make torches',
      isDone: () => countItem(bot, 'torch') >= LOW_TORCHES,
      run: get('torch', TORCHES)
    }),
    overworld(milestone('an iron pickaxe', () => hasTool(bot, 'pickaxe', 'iron'), get('iron_pickaxe'))),
    overworld(milestone('a shield', () => hasShield(bot), get('shield'))),
    overworld(milestone('an iron sword', () => hasTool(bot, 'sword', 'iron'), get('iron_sword'))),
    overworld(milestone('a water bucket', () => countItem(bot, 'water_bucket') > 0, get('water_bucket'))),
    // Armor, most protection per ingot first.
    overworld(milestone('an iron chestplate', () => hasArmor(bot, 'torso', 'iron'), get('iron_chestplate'))),
    overworld(milestone('iron leggings', () => hasArmor(bot, 'legs', 'iron'), get('iron_leggings'))),
    overworld(milestone('iron boots', () => hasArmor(bot, 'feet', 'iron'), get('iron_boots'))),
    overworld(milestone('an iron helmet', () => hasArmor(bot, 'head', 'iron'), get('iron_helmet'))),

    // Stage 5: a way into the Nether. Obsidian takes a diamond pickaxe to
    // mine (the bot makes it from lava), and flint and steel lights the portal.
    overworld(milestone('a diamond pickaxe', () => hasTool(bot, 'pickaxe', 'diamond'), get('diamond_pickaxe'))),
    overworld(milestone('a flint and steel', () => countItem(bot, 'flint_and_steel') > 0, get('flint_and_steel'))),
    // (One in the Nether means we came through it; the state file remembers ours over a restart.)
    milestone('a Nether portal', () => hasPortal(bot) || inNether() || Boolean(loadState().portals?.overworld),
      (signal) => makePortal(bot, gather, opts(signal))),

    // Stage 6: the Nether, for blaze rods and ender pearls. Ready the trip
    // first, then go: rods from a fortress's spawner, pearls from endermen.
    // (Piglins leave alone anyone wearing a piece of gold.)
    overworld(milestone('golden boots', () => hasGoldPiece(bot) || netherDone(), get('golden_boots'))),
    overworld(milestone('a boat', () => hasBoat(bot) || pearlsWorth(bot) >= ENDER_PEARLS, makeBoat)),
    overworld({
      name: 'gather blocks for the Nether',
      isDone: () => coverBlocks(bot) >= NETHER_BLOCKS || netherDone(),
      run: get('cobblestone', NETHER_BLOCKS)
    }),
    overworld({ name: 'stock up on food for the Nether', isDone: () => foodSupply(bot) >= NETHER_FOOD || netherDone(), run: getFood }),
    {
      name: 'go to the Nether',
      isDone: () => inNether() || netherDone(),
      run: async (signal) => {
        // Not without what keeps it alive there. (Gold and a boat help, but
        // it can fight piglins, and endermen behind the shield, without them.)
        const short = [foodSupply(bot) < NETHER_FOOD / 2 && 'food', coverBlocks(bot) < NETHER_BLOCKS / 2 && 'blocks'].filter(Boolean)
        if (short.length) throw new Error(`I'm not ready for the Nether: I need more ${short.join(' and ')}`)
        return goToNether(bot, opts(signal))
      }
    },
    // (These two are for the Nether: in the overworld they wait for the trip.)
    milestone(`${BLAZE_RODS} blaze rods`, () => blazeRodsWorth(bot) >= BLAZE_RODS || !inNether(),
      (signal) => getBlazeRods(bot, BLAZE_RODS, { ...opts(signal), total: countItem(bot, 'blaze_rod') + Math.ceil(BLAZE_RODS - blazeRodsWorth(bot)) })),
    milestone(`${ENDER_PEARLS} ender pearls`, () => pearlsWorth(bot) >= ENDER_PEARLS || !inNether(),
      (signal) => getEnderPearls(bot, ENDER_PEARLS, { ...opts(signal), total: countItem(bot, 'ender_pearl') + ENDER_PEARLS - pearlsWorth(bot) })),
    { name: 'come home from the Nether', isDone: () => !inNether(), run: leaveNether }
  ]
}

// A step on the way to beating the game. `label` is how !status lists it.
function milestone (label, isDone, run) {
  return { name: `make ${label}`, label, milestone: true, isDone, run }
}

