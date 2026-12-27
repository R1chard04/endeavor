// What to fight with, and how worn it is.

import { holdShield } from './equipment.js'

// Best first. Axes hit hard but swing slowly; swords are the safer pick.
export const WEAPONS = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'copper_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'copper_axe', 'stone_axe', 'golden_axe', 'wooden_axe'
]
// With none of those left (its sword wore out in the middle of a fight, and it
// went on with its bare hand: 1 damage a hit, and it died): a pickaxe hits
// nearly as hard as a sword.
const MAKESHIFT = [
  'netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'copper_pickaxe', 'stone_pickaxe',
  'netherite_shovel', 'diamond_shovel', 'iron_shovel', 'copper_shovel', 'stone_shovel'
]
const KEEP_USES = 50 // but don't wear out the tool we dig with: a hit takes two uses

// Swings a second at full strength.
const SWORD_SPEED = 1.6
const SPEEDS = { sword: SWORD_SPEED, pickaxe: 1.2, shovel: 1, axe: 1, iron_axe: 0.9, copper_axe: 0.8, stone_axe: 0.8, wooden_axe: 0.8 }
const HAND_SPEED = 2 // (it's 4, but a mob can only be hurt twice a second)

/** How many more uses an item is good for before it breaks. */
export function usesLeft (item) {
  if (!item?.maxDurability) return Infinity
  return item.maxDurability - (item.durabilityUsed ?? 0)
}

/** The best thing we have to fight with, or null for bare hands. */
export function bestWeapon (bot) {
  const items = bot.inventory.items()
  return WEAPONS.map((name) => items.find((i) => i.name === name)).find(Boolean) ??
    MAKESHIFT.map((name) => items.find((i) => i.name === name && usesLeft(i) > KEEP_USES)).find(Boolean) ?? null
}

/** Have we a sword or an axe? */
export const hasWeapon = (bot) => bot.inventory.items().some((i) => WEAPONS.includes(i.name))

/** Hold our best weapon, and a spare shield if ours broke. Resolves to true if the weapon wasn't in hand yet. */
export async function equipWeapon (bot) {
  await holdShield(bot)
  const best = bestWeapon(bot)
  if (!best || bot.heldItem?.name === best.name) return false
  await bot.equip(best, 'hand')
  return true
}

/** How long to wait between swings with what we're holding, if a sword takes `swordMs`. */
export function swingWait (bot, swordMs) {
  const name = bot.heldItem?.name ?? ''
  const speed = SPEEDS[name] ?? SPEEDS[name.split('_').at(-1)] ?? HAND_SPEED
  return swordMs * SWORD_SPEED / speed
}
