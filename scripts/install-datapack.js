// Copies Endeavor's data pack (test helpers like /function endeavor:nether_kit)
// into the server's world. Run it once (npm run datapack), then /reload in
// the server console, or restart the server.

import { cpSync, existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = join(repo, 'server')
const properties = existsSync(join(server, 'server.properties')) ? readFileSync(join(server, 'server.properties'), 'utf8') : ''
const world = properties.match(/^level-name=(.*)$/m)?.[1]?.trim() || 'world'
const worldDir = join(server, world)

if (!existsSync(worldDir)) {
  console.error(`No world at ${worldDir} yet: start the server once (npm run server:start) so it makes one.`)
  process.exit(1)
}
const target = join(worldDir, 'datapacks', 'endeavor')
cpSync(join(repo, 'datapack', 'endeavor'), target, { recursive: true })
console.log(`Installed the data pack in ${target}.`)
console.log('Now type "reload" in the server console (or restart the server). Then: function endeavor:nether_kit (or endeavor:end_kit)')
