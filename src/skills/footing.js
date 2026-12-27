// Where it's safe to stand in a fight: a hit knocks us back a block or two,
// and in the Nether that can be into the lava sea, 20 blocks down.

const WITHIN = 2 // blocks: how far a hit can knock us
const DEEP = 8 // blocks down: a fall that really hurts
const LOOK_FOR = 6 // blocks: firm ground this close

/** Is there a deep drop, or lava, close enough to `feet` to be knocked into? */
export function nearDrop (bot, feet, within = WITHIN) {
  const at = feet.floored()
  const open = (p) => bot.blockAt(p)?.boundingBox === 'empty'
  for (let dx = -within; dx <= within; dx++) {
    for (let dz = -within; dz <= within; dz++) {
      const side = at.offset(dx, 0, dz)
      if (!open(side) || !open(side.offset(0, 1, 0))) continue // a wall
      for (let down = 0; down <= DEEP; down++) {
        const block = bot.blockAt(side.offset(0, -down, 0))
        if (!block) break
        if (block.name === 'lava') return true
        if (block.boundingBox === 'block' || block.name === 'water') break
        if (down === DEEP) return true
      }
    }
  }
  return false
}

/** The nearest spots to stand where we can't be knocked into anything, nearest first. */
export function firmGround (bot, count = 3) {
  const from = bot.entity.position.floored()
  const spots = []
  for (let dx = -LOOK_FOR; dx <= LOOK_FOR; dx++) {
    for (let dz = -LOOK_FOR; dz <= LOOK_FOR; dz++) {
      for (let dy = -1; dy <= 1; dy++) spots.push(from.offset(dx, dy, dz))
    }
  }
  const found = []
  for (const p of spots.sort((a, b) => a.distanceTo(from) - b.distanceTo(from))) {
    const free = [0, 1].every((dy) => bot.blockAt(p.offset(0, dy, 0))?.boundingBox === 'empty')
    if (!free || bot.blockAt(p.offset(0, -1, 0))?.boundingBox !== 'block' || nearDrop(bot, p)) continue
    found.push(p)
    if (found.length >= count) break
  }
  return found
}
