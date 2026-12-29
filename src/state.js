// What the bot remembers over a restart (portals, places in the Nether, the
// End, a bed it left somewhere), in a small file: .endeavor/state.json.
//
// Each world has its own memory in there: { worlds: { <id>: { age, state } } }.
// (It was one for all: having beaten the game, it would have thought the
// dragon dead in every new world too.)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REAL_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '.endeavor', 'state.json')
// (A unit test that forgot to name a file of its own mustn't touch the real one.)
const STATE_FILE = process.env.ENDEAVOR_STATE ?? (process.env.NODE_TEST_CONTEXT ? join(tmpdir(), `endeavor-test-${process.pid}.json`) : REAL_FILE)

let world = null // which world we're in: { id, age () }, once we know

/**
 * Tells one world from another: a fingerprint of its seed, that the server
 * sends as we join (the same one in the Nether and the End). Without one, the
 * server's address has to do.
 */
export function worldId (loginPacket, address) {
  const { hashedSeed } = loginPacket?.worldState ?? loginPacket ?? {}
  const seed = BigInt.asUintN(64, BigInt(hashedSeed?.valueOf() ?? 0))
  return seed === 0n ? address : seed.toString(16).padStart(16, '0')
}

/** The world we're in: null until we've joined one. */
export const currentWorld = () => world?.id ?? null

/**
 * From now on, remember things for this world. Returns whether we've been
 * there before.
 * @param age - how long that world has been going, in ticks. That never goes
 *   down, so if it's younger than when we last wrote something down, it's a
 *   new world made from the same seed.
 */
export function enterWorld (id, age = () => null) {
  world = { id, age }
  const { worlds = {}, ...before } = readFile()
  // What it knew before it told worlds apart: that goes to the first one it joins.
  if (Object.keys(before).length > 0) worlds[id] ??= { age: null, state: before }
  const known = worlds[id] && !(age() !== null && worlds[id].age > age())
  worlds[id] = { age: age(), state: known ? worlds[id].state : {} }
  writeFile({ worlds })
  return Boolean(known)
}

/** Back to not knowing which world we're in. */
export function leaveWorld () {
  world = null
}

/** What we remember of the world we're in. */
export function loadState () {
  const file = readFile()
  return world ? file.worlds?.[world.id]?.state ?? {} : file
}

export function saveState (state) {
  if (!world) return writeFile(state)
  const { worlds } = readFile()
  writeFile({ worlds: { ...worlds, [world.id]: { age: world.age(), state } } })
}

function readFile () {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return {}
  }
}

function writeFile (content) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  writeFileSync(STATE_FILE, JSON.stringify(content, null, 2) + '\n')
}
