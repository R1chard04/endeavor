// Throwaway Minecraft servers for live tests, in a temp folder. Made from
// server/server.jar (run `npm run server:setup` first), never touching your
// own world in server/world.
//
//   flat:   port 25566, a superflat world (quick to set up arenas in)
//   normal: port 25567, ordinary terrain (fixed seed, so runs repeat)
//
// Each runs with its console on a named pipe, so tests can type commands.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, appendFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
// ENDEAVOR_LIVE_COPY=n: a separate pair of servers (own folder, ports 10n higher), to run tests side by side.
const COPY = Number(process.env.ENDEAVOR_LIVE_COPY ?? 0)
const WORLDS = {
  flat: { port: 25566 + COPY * 10, properties: 'level-type=minecraft\\:flat\n' },
  normal: { port: 25567 + COPY * 10, properties: 'level-type=minecraft\\:normal\nlevel-seed=20261121\n' }
}

export function serverDir (world) {
  return join(tmpdir(), COPY ? `endeavor-live-${COPY}` : 'endeavor-live', world)
}

export function portOf (world) {
  return WORLDS[world].port
}

function listening (port) {
  try {
    execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** Start the server for this world if it isn't running. Resolves once it's ready. */
export async function ensureServer (world) {
  const { port, properties } = WORLDS[world]
  const dir = serverDir(world)
  if (listening(port)) return { dir, port }

  const jar = join(repo, 'server', 'server.jar')
  if (!existsSync(jar)) throw new Error('No server/server.jar. Run: npm run server:setup')
  const eula = join(repo, 'server', 'eula.txt')
  if (!existsSync(eula) || !/^eula=true/m.test(readFileSync(eula, 'utf8'))) {
    throw new Error('Accept the Minecraft EULA in server/eula.txt first (the live servers reuse that)')
  }
  mkdirSync(dir, { recursive: true })
  copyFileSync(jar, join(dir, 'server.jar'))
  writeFileSync(join(dir, 'eula.txt'), 'eula=true\n')
  writeFileSync(join(dir, 'server.properties'), [
    '# Live-test server (scripts/live). Throwaway.',
    'server-ip=127.0.0.1', `server-port=${port}`, 'online-mode=false', 'gamemode=survival',
    'difficulty=easy', 'spawn-protection=0', 'max-players=5', 'view-distance=8', 'simulation-distance=8',
    'allow-flight=true', 'enable-command-block=true'
  ].join('\n') + '\n' + properties)

  const out = join(dir, 'server.out')
  writeFileSync(out, '')
  execSync(`rm -f console.fifo && mkfifo console.fifo`, { cwd: dir })
  const child = spawn('sh', ['-c', 'exec java -Xms1G -Xmx2G -jar server.jar nogui 0<>console.fifo > server.out 2>&1'], {
    cwd: dir, detached: true, stdio: 'ignore'
  })
  child.unref()
  writeFileSync(join(dir, 'server.pid'), String(child.pid))
  for (let i = 0; i < 240; i++) {
    const log = readFileSync(out, 'utf8')
    if (/Done \(/.test(log)) return { dir, port }
    if (/FAILED|Exception in server/.test(log)) throw new Error(`The ${world} server didn't start; see ${out}`)
    await sleep(500)
  }
  throw new Error(`The ${world} server took too long to start; see ${out}`)
}

/** Type a command into the server's console. */
export function consoleCommand (world, command) {
  appendFileSync(join(serverDir(world), 'console.fifo'), command + '\n')
}

/** Lines the server has logged since `from` (a length of server.out), and the new length. */
export function serverLog (world, from = 0) {
  const text = readFileSync(join(serverDir(world), 'server.out'), 'utf8')
  return { lines: text.slice(from).split('\n').filter(Boolean), length: text.length }
}

export async function stopServer (world) {
  if (!listening(WORLDS[world].port)) return
  consoleCommand(world, 'stop')
  for (let i = 0; i < 40 && listening(WORLDS[world].port); i++) await sleep(500)
}
