// Putting a furnace or crafting table down in tight spots, in a small fake
// world built from real Minecraft blocks.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import minecraftData from 'minecraft-data'
import blockLoader from 'prismarine-block'
import { Vec3 } from 'vec3'
import { placeNearby } from '../src/skills/stations.js'
import { MC_VERSION } from '../src/config.js'

const registry = minecraftData(MC_VERSION)
const Block = blockLoader(registry)

// Solid stone all around, with `open` cells of air. The bot stands at `at`.
function fakeBot ({ open, at, items }) {
  const world = new Map(open.map((p) => [p, 'air']))
  const nameAt = (p) => world.get(`${p.x},${p.y},${p.z}`) ?? 'stone'
  const inv = new Map(Object.entries(items))
  const bot = {
    registry,
    held: null,
    entity: { position: at },
    inventory: { items: () => [...inv].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) },
    blockAt (pos) {
      const p = pos.floored()
      const block = Block.fromStateId(registry.blocksByName[nameAt(p)].defaultState, 0)
      block.position = p
      return block
    },
    tool: { equipForBlock: async () => {} },
    pathfinder: { movements: { safeToBreak: () => true }, goto: async () => { throw new Error('no way out') } },
    async dig (block) { world.set(`${block.position.x},${block.position.y},${block.position.z}`, 'air') },
    async equip (item) { bot.held = item.name },
    async placeBlock (against, face) {
      const p = against.position.plus(face)
      world.set(`${p.x},${p.y},${p.z}`, bot.held)
      inv.set(bot.held, inv.get(bot.held) - 1)
    }
  }
  return bot
}

test('in a 1x1 shaft, standing off to one side: carves a niche it is not standing in, and puts the furnace there', async () => {
  // Off-center toward +x: half in the wall block on that side.
  const bot = fakeBot({ open: ['0,64,0', '0,65,0'], at: new Vec3(0.78, 64, 0.5), items: { furnace: 1 } })
  const furnace = await placeNearby(bot, 'furnace')
  assert.equal(furnace.name, 'furnace')
  assert.notDeepEqual(furnace.position, new Vec3(1, 64, 0), 'not in the wall it was leaning into')
})
