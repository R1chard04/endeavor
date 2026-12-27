// What the bot remembers over a restart (portals, places in the Nether, the
// End, a bed it left somewhere), in a small file: .endeavor/state.json.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REAL_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', '.endeavor', 'state.json')
// (A unit test that forgot to name a file of its own mustn't touch the real one.)
const STATE_FILE = process.env.ENDEAVOR_STATE ?? (process.env.NODE_TEST_CONTEXT ? join(tmpdir(), `endeavor-test-${process.pid}.json`) : REAL_FILE)

export function loadState () {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return {}
  }
}

export function saveState (state) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n')
}
