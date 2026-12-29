// What the bot works toward when it plays on its own, most important first.
// The brain does the first goal that isn't done yet.
//
// To teach the bot a new stage, add goals here. Item goals can reuse
// obtain(), which already knows how to mine, hunt, craft and smelt.

import { countItem } from '../skills/inventory.js'
import { obtain } from '../skills/obtain.js'
import { foodSupply } from '../skills/eat.js'
import { getFood as huntAndCook } from '../skills/food.js'
import { isNight, hasBed, sleepInBed, shelter, fetchBed, bedLeftBehind } from '../skills/night.js'
import { hasArmor, hasShield, worn } from '../skills/equipment.js'
import { hasWeapon, usesLeft } from '../skills/weapons.js'
import { hasPortal, makePortal } from '../skills/portal.js'
import { coverBlocks } from '../skills/cover.js'
import { wearingGold } from '../skills/mobs.js'
import { hunt } from '../skills/hunt.js'
import { hasBow, arrowsLeft } from '../skills/bow.js'
import { underground } from '../skills/surface.js'
import { huntHoglins, hoglinNear, porkNear, porkToCook, fitForHoglins } from '../nether/hoglins.js'
import { goToNether, goHome, endState } from '../nether/travel.js'
import { loadState } from '../state.js'
import { getBlazeRods, leaveSpawner } from '../nether/blaze.js'
import { getEnderPearls } from '../nether/pearls.js'
import { openEndPortal, goToEnd } from '../end/stronghold.js'
import { destroyCrystals } from '../end/crystals.js'
import { slayDragon, leaveEnd } from '../end/dragon.js'
import { shouldFetch, fetchThings } from '../survival/belongings.js'

const TIERS = ['wooden', 'stone', 'golden', 'copper', 'iron', 'diamond', 'netherite']
const TIER_RANK = { wooden: 0, golden: 0, stone: 1, copper: 1, iron: 2, diamond: 3, netherite: 4 }

/** Does the bot hold a `kind` (pickaxe, sword...) at least as good as `minTier`? */
export function hasTool (bot, kind, minTier) {
  return bot.inventory.items().some((item) => {
    const [tier, ...rest] = item.name.split('_')
    return rest.join('_') === kind && TIERS.includes(tier) && TIER_RANK[tier] >= TIER_RANK[minTier]
  })
}

// Food, in hunger points (a steak is 8). A few steaks before anything else,
// then plenty: there's lots of it on the surface, and none where it spends
// most of its time. Down to half of that, it gets more. (Deep underground,
// where that means climbing all the way up, once it's down to a few steaks.)
const ENOUGH_FOOD = 40
const PLENTY_OF_FOOD = 160
const LOW_FOOD = 12
const TIME_TO_GO_HOME = 24 // in the Nether: the way home can take a while
const TRY_FOR_PLENTY_MS = 10 * 60_000 // no animals to be found: get on with things for a while
const HOGLINS_AGAIN_MS = 3 * 60_000
const TORCHES = 12 // make this many...
const LOW_TORCHES = 4 // ...when down to fewer than this
// Stage 6. Twelve eyes of ender take 12 pearls and 6 rods (two powder a
// rod); a seventh rod is to spare. The rest is for the trip: food (the
// Nether has none worth hunting), blocks to wall ourselves in with when
// badly hurt, a boat to trap endermen in.
export const BLAZE_RODS = 7
export const ENDER_PEARLS = 12
const NETHER_FOOD = 64 // hunger points, about 8 steaks
// (Getting 7 rods and 10 pearls wore out an iron sword, good for 250 hits,
// and a shield, good for 336. Both broke in the middle of a fight.)
const NETHER_SWORD_USES = 300
const NETHER_SHIELD_USES = 400
const CRAFTING_MS = 5000
const SPARE_PEARLS = 2 // one for each throw it takes to find the stronghold: one eye of ender in five breaks (7 rods make 14 too)
// Stage 7: the End.
const EYES = 12
const END_FOOD = 64 // the stronghold's a long walk, and there's nothing to eat in the End
const END_SWORD_USES = 150 // the dragon takes 40 to 80 hits
const END_SHIELD_USES = 150
const END_BLOCKS = 64 // the tallest pillar is about 45 up, and we take back what we climbed on
const ARROWS = 32
const FEW_ARROWS = 20 // one to three a crystal
const STRING = 3 // for a bow
const SPIDER_HUNT_MS = 5 * 60_000
const FIT_FOR_SPIDERS = 16 // health
const PORTAL_LIMIT_MS = 60 * 60_000 // it can be a walk of 2800 blocks
const DRAGON_LIMIT_MS = 45 * 60_000 // about 4 minutes for the crystals and 6 for the dragon, if all goes well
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

/** How many more hits our good swords have in them, all together. */
export const swordUses = (bot) => bot.inventory.items().filter((i) => /^(iron|diamond|netherite)_sword$/.test(i.name))
  .reduce((sum, i) => sum + usesLeft(i) * i.count, 0)

/** ...and how much more our shields can take, the one we're holding too. */
export const shieldUses = (bot) => [worn(bot, 'off-hand'), ...bot.inventory.items()].filter((i) => i?.name === 'shield')
  .reduce((sum, i) => sum + usesLeft(i) * (i.count ?? 1), 0)

export const hasBoat = (bot) => bot.inventory.items().some((i) => /_(boat|raft)$/.test(i.name) && !i.name.includes('chest'))

/** The boat we're likeliest to make: from the wood we have most of (oak if none). */
export function likeliestBoat (bot) {
  const woods = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']
  const wood = (w) => countItem(bot, `${w}_planks`) + 4 * countItem(bot, `${w}_log`)
  return `${woods.reduce((best, w) => (wood(w) > wood(best) ? w : best), 'oak')}_boat`
}

/**
 * @returns {{ name: string, title?: () => string, isDone: () => boolean, run: (signal) => Promise,
 *   retryAfterMs?: number, timeLimitMs?: number, milestone?: boolean, label?: string }[]}
 */
export function buildGoals (bot, { gather, log, say }) {
  const opts = (signal) => ({ signal, log, say: log })
  const get = (item, count = 1) => (signal) => obtain(bot, gather, item, count, opts(signal))

  // Whatever animal is about, then cook it (see skills/food.js).
  const getFood = (signal) => huntAndCook(bot, gather, opts(signal))

  // Any color of bed will do. Sheep come in random colors, so after each
  // step re-pick the color we have the most wool for.
  const makeBed = async (signal) => {
    if (await fetchBed(bot, opts(signal))) return
    // Wool from sheep. (One string short of making some, it went after spiders instead, down in the caves.)
    const hunts = new Map(gather.hunts)
    hunts.delete('string')
    for (let i = 0; i < 30 && !hasBed(bot); i++) {
      const wool = gather.groups.get('white_wool').members
        .reduce((best, w) => (countItem(bot, w) > countItem(bot, best) ? w : best), 'white_wool')
      await obtain(bot, { ...gather, hunts }, wool.replace('_wool', '_bed'), 1, { ...opts(signal), steps: 1 })
    }
    if (!hasBed(bot)) throw new Error("I couldn't put a bed together")
  }

  // Any boat will do: re-pick the wood after each step, like the bed's wool.
  const makeBoat = async (signal) => {
    for (let i = 0; i < 20 && !hasBoat(bot); i++) await obtain(bot, gather, likeliestBoat(bot), 1, { ...opts(signal), steps: 1 })
    if (!hasBoat(bot)) throw new Error("I couldn't make a boat")
  }
  const inNether = () => bot.game.dimension === 'the_nether'
  const inEnd = () => bot.game.dimension === 'the_end'
  const leaveNether = async (signal) => {
    await leaveSpawner(bot, opts(signal)) // (its blazes would have us fighting there for ever)
    await goHome(bot, opts(signal))
  }
  // The eyes of ender still to find the makings of. Once we've thrown one,
  // we make do with what's left (it may be enough: some of the portal's frame
  // comes filled), until we've seen how many the portal takes.
  const eyesNeeded = () => {
    const { open, slain, empty, thrown, sighting, stronghold } = endState()
    if (open || slain || inEnd()) return 0
    if (empty > 0) return empty
    // (From the moment it's thrown: with 12 exactly, it had 11 while the first
    // was in the air, and went back to the Nether for another.)
    return thrown || sighting || stronghold ? 1 : ENDER_PEARLS
  }
  const rodsNeeded = () => (eyesNeeded() === ENDER_PEARLS ? BLAZE_RODS : Math.ceil(eyesNeeded() / 2))
  const enoughRods = () => countItem(bot, 'ender_eye') >= eyesNeeded() || blazeRodsWorth(bot) >= rodsNeeded()
  // (Making eyes of ender, the pearls are on the crafting grid at every other
  // look: having had them all a moment ago will do.)
  // (A spare rod is for while we're there: having lost one, it went all the way
  // back for it, with enough for the twelve eyes.)
  let hadAllAt = -Infinity
  const netherDone = () => {
    if (2 * blazeRodsWorth(bot) >= eyesNeeded() && pearlsWorth(bot) >= eyesNeeded()) hadAllAt = Date.now()
    return Date.now() - hadAllAt < CRAFTING_MS
  }
  // How many eyes to make: all we can, with two to spare, before the search;
  // once it's on, only what's still needed. (It threw one, had 13, and turned
  // back from the search to make the 14th; then again for the next.)
  const searching = () => { const { thrown, sighting, stronghold } = endState(); return Boolean(thrown || sighting || stronghold) }
  const eyesWanted = () => (searching() ? eyesNeeded() : EYES + SPARE_PEARLS)
  const eyesToMake = () => Math.min(eyesWanted() - countItem(bot, 'ender_eye'), countItem(bot, 'ender_pearl'), countItem(bot, 'blaze_powder') + 2 * countItem(bot, 'blaze_rod'))
  const pearlsWanted = () => eyesNeeded() + SPARE_PEARLS
  const pearlsMissing = () => Math.max(pearlsWanted() - pearlsWorth(bot), 0)
  const rodsMissing = () => Math.max(Math.ceil(rodsNeeded() - blazeRodsWorth(bot)), 0)
  const getMore = (n, what) => `get ${n} more ${what}${n === 1 ? '' : 's'}`
  // By the portal, underground, with our bed put down there: night or day, on with it.
  const atStronghold = () => {
    const { portal } = endState()
    return Boolean(portal) && bot.game.dimension === 'overworld' && Math.hypot(bot.entity.position.x - portal.x, bot.entity.position.z - portal.z) < 48 && bot.entity.position.y < portal.y + 24
  }
  // Stocked up on something: setting off, it uses some of it, and that's what
  // it's for. More only once half is gone. (Two cobblestone built into its way
  // out of a cave, and it dropped the stronghold to go and get two more.)
  const stocked = (count, want) => {
    let had = false
    return () => {
      const n = count()
      had = n >= want || (had && n >= want / 2)
      return had
    }
  }
  let fed = false
  const plentyOfFood = () => {
    const food = foodSupply(bot)
    fed = food >= PLENTY_OF_FOOD || (fed && food >= PLENTY_OF_FOOD / 2)
    return fed || (food >= ENOUGH_FOOD && underground(bot))
  }
  const getPlenty = async (signal) => {
    try {
      await getFood(signal)
    } catch (err) {
      signal?.throwIfAborted()
      if (foodSupply(bot) < PLENTY_OF_FOOD / 2) throw err
      log(`That will have to do for now: ${err.message}`)
      fed = true
    }
  }
  // A hoglin that's right there is a meal whenever we could do with one; with
  // little left we go and look for them.
  const wantsHoglin = () => {
    if (!inNether()) return false
    if (porkToCook(bot)) return true
    if (!fitForHoglins(bot)) return false
    const food = foodSupply(bot)
    return food < ENOUGH_FOOD || (food < PLENTY_OF_FOOD && porkNear(bot)) || (food < PLENTY_OF_FOOD / 2 && hoglinNear(bot) !== null)
  }
  const blocksForNether = stocked(() => coverBlocks(bot), NETHER_BLOCKS)
  const foodForNether = stocked(() => foodSupply(bot), NETHER_FOOD)
  const blocksForEnd = stocked(() => coverBlocks(bot), END_BLOCKS)
  const foodForEnd = stocked(() => foodSupply(bot), END_FOOD)
  const wantsBow = () => !hasBow(bot) && !endState().slain
  // Blazes take a weapon and a shield; endermen a shield, or a boat to trap them in.
  const geared = () => (enoughRods() ? hasShield(bot) || hasBoat(bot) : hasShield(bot) && hasWeapon(bot))
  // The overworld's goals wait until we're back (a lost torch isn't worth looking for in the Nether).
  const overworld = (goal) => ({ ...goal, isDone: () => inNether() || inEnd() || goal.isDone(), achieved: goal.achieved ?? goal.isDone })

  // A bow takes string, and that takes spiders, which come out at night.
  const huntSpiders = async (signal) => {
    const time = AbortSignal.timeout(SPIDER_HUNT_MS)
    try {
      await hunt(bot, ['spider', 'cave_spider'], ['string'], STRING - countItem(bot, 'string'), { ...opts(signal), signal: AbortSignal.any([signal, time].filter(Boolean)) })
    } catch (err) {
      if (time.aborted && !signal?.aborted) throw new Error("I didn't find enough spiders tonight")
      throw err
    }
  }

  const beatDragon = async (signal) => {
    await destroyCrystals(bot, opts(signal))
    await slayDragon(bot, opts(signal))
  }

  return [
    {
      // Died, and dropped everything: before anything else, or it's gone.
      name: 'get my things back',
      isDone: () => !shouldFetch(bot),
      run: (signal) => fetchThings(bot, { signal, log, say }),
      timeLimitMs: PORTAL_LIMIT_MS
    },
    {
      name: 'hunt hoglins for food',
      isDone: () => !wantsHoglin(),
      run: (signal) => huntHoglins(bot, gather, opts(signal)),
      retryAfterMs: HOGLINS_AGAIN_MS
    },
    {
      // No hoglins to be had: home for more.
      name: 'go home for food',
      isDone: () => !inNether() || foodSupply(bot) >= TIME_TO_GO_HOME,
      run: leaveNether
    },
    {
      // They wore out, spares and all.
      name: 'go home for a new sword and shield',
      isDone: () => !inNether() || netherDone() || geared(),
      run: leaveNether
    },
    overworld({
      name: 'hunt spiders for string',
      isDone: () => !isNight(bot) || !wantsBow() || !netherDone() || countItem(bot, 'string') >= STRING || atStronghold() ||
        bot.health < FIT_FOR_SPIDERS || !hasShield(bot) || !hasWeapon(bot) || !hasArmor(bot, 'torso', 'iron'),
      run: huntSpiders,
      retryAfterMs: 10 * 60_000 // (another night)
    }),
    {
      name: 'get through the night',
      isDone: () => !isNight(bot) || atStronghold(),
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
    overworld({ name: 'stock up on food', isDone: () => foodSupply(bot) >= (atStronghold() ? LOW_FOOD : ENOUGH_FOOD), run: getFood }),
    overworld(milestone('a bed', () => (hasBed(bot) && !bedLeftBehind(bot)) || Boolean(endState().bed), makeBed)),
    overworld({ name: 'gather plenty of food', isDone: () => atStronghold() || plentyOfFood(), run: getPlenty, retryAfterMs: TRY_FOR_PLENTY_MS }),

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
    milestone('a Nether portal', () => hasPortal(bot) || inNether() || inEnd() || Boolean(loadState().portals?.overworld) || netherDone(),
      (signal) => makePortal(bot, gather, opts(signal)), () => hasPortal(bot) || Boolean(loadState().portals?.overworld)),

    // Stage 6: the Nether, for blaze rods and ender pearls. Ready the trip
    // first, then go: rods from a fortress's spawner, pearls from endermen.
    // (Piglins leave alone anyone wearing a piece of gold.)
    overworld(milestone('golden boots', () => hasGoldPiece(bot) || netherDone(), get('golden_boots'))),
    overworld(milestone('a boat', () => hasBoat(bot) || pearlsWorth(bot) >= eyesNeeded(), makeBoat)),
    // Enough sword and shield to last the trip: there's no iron there to make more.
    overworld({
      name: 'make a spare sword for the Nether',
      isDone: () => swordUses(bot) >= NETHER_SWORD_USES || netherDone(),
      run: (signal) => get('iron_sword', countItem(bot, 'iron_sword') + 1)(signal)
    }),
    overworld({
      name: 'make a spare shield for the Nether',
      isDone: () => shieldUses(bot) >= NETHER_SHIELD_USES || netherDone(),
      run: (signal) => get('shield', countItem(bot, 'shield') + 1)(signal)
    }),
    overworld({
      name: 'gather blocks for the Nether',
      isDone: () => blocksForNether() || netherDone(),
      run: get('cobblestone', NETHER_BLOCKS)
    }),
    overworld({ name: 'stock up on food for the Nether', isDone: () => foodForNether() || netherDone(), run: getFood }),
    {
      name: 'go to the Nether',
      isDone: () => inNether() || inEnd() || netherDone(),
      run: async (signal) => {
        // Not without what keeps it alive there. (Gold and a boat help, but
        // it can fight piglins, and endermen behind the shield, without them.)
        const short = [foodSupply(bot) < NETHER_FOOD / 2 && 'food', coverBlocks(bot) < NETHER_BLOCKS / 2 && 'blocks'].filter(Boolean)
        if (short.length) throw new Error(`I'm not ready for the Nether: I need more ${short.join(' and ')}`)
        return goToNether(bot, opts(signal))
      }
    },
    // (These two are for the Nether: in the overworld they wait for the trip.)
    // (Said with how many are still missing: with eleven eyes of ender made, "make 12 ender pearls" was to get three.)
    {
      ...milestone(`${BLAZE_RODS} blaze rods`, () => enoughRods() || !inNether(),
        (signal) => getBlazeRods(bot, rodsMissing(), { ...opts(signal), total: countItem(bot, 'blaze_rod') + rodsMissing() }), enoughRods),
      title: () => getMore(rodsMissing(), 'blaze rod')
    },
    {
      ...milestone(`${ENDER_PEARLS} ender pearls`, () => pearlsWorth(bot) >= pearlsWanted() || !inNether(),
        (signal) => getEnderPearls(bot, pearlsMissing(), { ...opts(signal), total: countItem(bot, 'ender_pearl') + pearlsMissing() }),
        () => pearlsWorth(bot) >= eyesNeeded()),
      title: () => getMore(pearlsMissing(), 'ender pearl')
    },
    { name: 'come home from the Nether', isDone: () => !inNether(), run: leaveNether },

    // Stage 7: the End. Eyes of ender show the way to the stronghold, and
    // open the portal in it; then the crystals, and the dragon.
    overworld(milestone(`${EYES} eyes of ender`, () => eyesNeeded() === 0 || eyesToMake() <= 0,
      (signal) => get('ender_eye', countItem(bot, 'ender_eye') + eyesToMake())(signal),
      () => eyesNeeded() === 0 || countItem(bot, 'ender_eye') >= eyesNeeded())),
    overworld({
      name: 'make a spare sword for the End',
      isDone: () => swordUses(bot) >= (atStronghold() ? 1 : END_SWORD_USES) || Boolean(endState().slain),
      run: (signal) => get('iron_sword', countItem(bot, 'iron_sword') + 1)(signal)
    }),
    overworld({
      name: 'make a spare shield for the End',
      isDone: () => shieldUses(bot) >= (atStronghold() ? 1 : END_SHIELD_USES) || Boolean(endState().slain),
      run: (signal) => get('shield', countItem(bot, 'shield') + 1)(signal)
    }),
    // A bow, if it has met enough spiders: without one it climbs up to every crystal.
    overworld({ name: 'make a bow', isDone: () => !wantsBow() || countItem(bot, 'string') < STRING, run: get('bow') }),
    overworld({
      name: 'make arrows',
      isDone: () => !hasBow(bot) || arrowsLeft(bot) >= FEW_ARROWS || atStronghold() || Boolean(endState().slain),
      run: get('arrow', ARROWS)
    }),
    overworld({
      name: 'gather blocks for the End',
      isDone: () => blocksForEnd() || Boolean(endState().portal ?? endState().slain), // (there's plenty of end stone in there)
      run: get('cobblestone', END_BLOCKS)
    }),
    overworld({
      name: 'stock up on food for the End',
      isDone: () => foodForEnd() || Boolean(endState().stronghold ?? endState().slain),
      run: getFood
    }),
    // (There's no making an End portal: it's in a stronghold, to be found with the eyes and filled with them.)
    overworld({
      timeLimitMs: PORTAL_LIMIT_MS,
      ...milestone('an open End portal', () => Boolean(endState().open || endState().slain) || !netherDone(), (signal) => openEndPortal(bot, opts(signal)),
        () => Boolean(endState().open || endState().slain)),
      name: 'open the End portal',
      title: () => {
        const { stronghold, portal } = endState()
        return portal ? 'open the End portal with my eyes of ender' : stronghold ? 'find the End portal in the stronghold' : 'find the stronghold'
      }
    }),
    // (Dying in there brings us back to our bed beside the portal: in again.)
    { name: 'go to the End', timeLimitMs: PORTAL_LIMIT_MS, isDone: () => inEnd() || Boolean(endState().slain) || !endState().open, run: (signal) => goToEnd(bot, opts(signal)) },
    { timeLimitMs: DRAGON_LIMIT_MS, ...milestone('a dead ender dragon', () => !inEnd() || Boolean(endState().slain), beatDragon, () => Boolean(endState().slain)), name: 'slay the ender dragon' },
    { name: 'leave the End', isDone: () => !inEnd(), run: (signal) => leaveEnd(bot, opts(signal)) }
  ]
}

// A step on the way to beating the game. `label` is how !status lists it, once
// it's `achieved`. (Some count as done while they have to wait.)
function milestone (label, isDone, run, achieved = isDone) {
  return { name: `make ${label}`, label, milestone: true, isDone, run, achieved }
}

