// The building blocks we carry: enough to wall ourselves in with?

import { SCAFFOLDING } from '../movement.js'

export const COVER_BLOCKS = 10 // 4 sides x 2 high, the roof, and one to hang the roof on
// Nether bricks too (it digs some up getting into a fortress). Netherrack
// last: fire on it never goes out.
export const BLOCKS = [...SCAFFOLDING.filter((n) => n !== 'netherrack'), 'nether_bricks', 'netherrack']

export function coverBlocks (bot) {
  return bot.inventory.items().filter((i) => BLOCKS.includes(i.name)).reduce((n, i) => n + i.count, 0)
}

export const canTakeCover = (bot) => coverBlocks(bot) >= COVER_BLOCKS
