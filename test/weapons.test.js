// What it fights with when its sword or shield wears out.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import prismarineRegistry from 'prismarine-registry'
import prismarineItem from 'prismarine-item'
import { bestWeapon, equipWeapon, swingWait, usesLeft } from '../src/skills/weapons.js'
import { announceBreaks } from '../src/skills/equipment.js'
import { attack } from '../src/skills/combat.js'
import { MC_VERSION } from '../src/config.js'

const registry = prismarineRegistry(MC_VERSION)
const Item = prismarineItem(registry)

// As the server sends them: the wear is one of the item's components.
const worn = (name, damage) => Item.fromNotch({ itemId: registry.itemsByName[name].id, itemCount: 1, addedComponentCount: 1, removedComponentCount: 0, components: [{ type: 'damage', data: damage }], removeComponents: [] })

function fakeBot (items, { offHand = null } = {}) {
  const bot = {
    items,
    heldItem: null,
    inventory: { items: () => bot.items, slots: { 45: offHand } },
    getEquipmentDestSlot: () => 45,
    equip: async (item, where) => {
      if (where !== 'off-hand') { bot.heldItem = item; return }
      bot.inventory.slots[45] = item
      bot.items = bot.items.filter((i) => i !== item)
    }
  }
  return bot
}

test('reads how worn an item is', () => {
  assert.equal(usesLeft(worn('iron_sword', 225)), 25)
  assert.equal(usesLeft(worn('shield', 330)), 6)
  assert.equal(usesLeft(new Item(registry.itemsByName.iron_sword.id, 1)), 250)
  assert.equal(usesLeft({ name: 'cobblestone' }), Infinity)
})

test('with no sword or axe left it fights with its pickaxe, not its bare hand, but not one about to break', () => {
  const has = (...items) => bestWeapon(fakeBot(items))?.name
  assert.equal(has({ name: 'cobblestone' }, { name: 'diamond_pickaxe' }, { name: 'iron_sword' }), 'iron_sword')
  assert.equal(has({ name: 'oak_boat' }, { name: 'diamond_pickaxe' }), 'diamond_pickaxe')
  assert.equal(has(worn('diamond_pickaxe', 1530), { name: 'iron_shovel' }), 'iron_shovel')
  assert.equal(has({ name: 'cobblestone' }), undefined)
})

test('takes a spare shield in hand when the one it held broke', async () => {
  const bot = fakeBot([{ name: 'iron_sword' }, { name: 'shield' }])
  await equipWeapon(bot)
  assert.equal(bot.inventory.slots[45]?.name, 'shield')
  assert.equal(bot.heldItem.name, 'iron_sword')
  assert.equal(await equipWeapon(bot), false, 'nothing more to do')
})

test('waits as long as what it holds takes to charge up', () => {
  const wait = (name) => Math.round(swingWait({ heldItem: name && { name } }, 625))
  assert.equal(wait('iron_sword'), 625)
  assert.equal(wait('diamond_pickaxe'), 833)
  assert.equal(wait('diamond_axe'), 1000)
  assert.equal(wait('stone_axe'), 1250)
  assert.equal(wait(null), 500)
})

test('its sword breaks in the middle of a fight: on with the pickaxe', async () => {
  const bot = Object.assign(new EventEmitter(), fakeBot([{ name: 'oak_boat' }, { name: 'iron_sword' }, { name: 'diamond_pickaxe' }]), {
    entity: { position: new Vec3(0, 64, 0) },
    pathfinder: { setGoal () {} },
    blockAt: () => ({ name: 'air' }),
    lookAt: async () => {},
    activateItem () {},
    deactivateItem () {}
  })
  bot.inventory.items = () => bot.items
  bot.equip = async (item) => { bot.heldItem = item }
  const mob = { name: 'zombie', position: new Vec3(2, 64, 0), height: 1.95, isValid: true }
  const hitWith = []
  bot.attack = () => {
    hitWith.push(bot.heldItem?.name)
    if (hitWith.length === 2) { bot.items = bot.items.filter((i) => i.name !== 'iron_sword'); bot.heldItem = null }
    if (hitWith.length === 4) mob.isValid = false
  }
  await attack(bot, mob, { swingEveryMs: 10, giveUpAfterMs: 2000 })
  assert.deepEqual(hitWith, ['iron_sword', 'iron_sword', 'diamond_pickaxe', 'diamond_pickaxe'])
})

test('says so when something breaks (its own things only)', () => {
  const said = []
  const bot = fakeBot([], { offHand: { displayName: 'Shield' } })
  Object.assign(bot, { _client: new EventEmitter(), entity: { id: 7 }, heldItem: { displayName: 'Iron Sword' } })
  announceBreaks(bot, (text) => said.push(text))
  bot._client.emit('entity_status', { entityId: 7, entityStatus: 47 })
  bot._client.emit('entity_status', { entityId: 7, entityStatus: 48 })
  bot._client.emit('entity_status', { entityId: 8, entityStatus: 47 })
  bot._client.emit('entity_status', { entityId: 7, entityStatus: 2 })
  assert.deepEqual(said, ['My Iron Sword wore out and broke', 'My Shield wore out and broke'])
})
