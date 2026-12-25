// Live tests: run Endeavor through a scenario on a throwaway server.
//
//   node scripts/live/run.mjs <scenario> [<scenario>...]   e.g. nether-piglins
//   node scripts/live/run.mjs --all                        every scenario
//   node scripts/live/run.mjs --stop                       stop the test servers
//
// To run several at once, give each its own servers: ENDEAVOR_LIVE_COPY=1
// (then 2, 3...) in front of the command, and of --stop.
//
// Scenarios are JSON in scripts/live/scenarios/: { "world": "flat" | "normal",
// "about": "...", "steps": [...] } (steps: see driver.mjs). The server stays
// up between runs (quicker); Endeavor is restarted for each scenario, so it
// runs the code as it is now. Exits non-zero if any check failed.

import { spawn } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync, createWriteStream, cpSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureServer, stopServer, serverDir } from './server.mjs'
import { runSteps } from './driver.mjs'
import { MC_VERSION } from '../../src/config.js'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const scenariosDir = join(here, 'scenarios')

async function startEndeavor (world, port) {
  const logPath = join(serverDir(world), 'endeavor.log')
  const logFile = createWriteStream(logPath, { flags: 'a' })
  // Its own state file (remembered portals...), never the real one in .endeavor/.
  const env = { ...process.env, MC_PORT: String(port), ENDEAVOR_STATE: join(serverDir(world), 'endeavor-state.json'), ENDEAVOR_LOG: join(serverDir(world), 'endeavor-file.log'), ENDEAVOR_DEBUG_FIGHT: '1' }
  const child = spawn(process.execPath, ['src/index.js'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(logFile)
  child.stderr.pipe(logFile)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Endeavor didn't join; see ${logPath}`)), 60_000)
    child.stdout.on('data', (data) => { if (/Spawned at/.test(data)) { clearTimeout(timer); resolve() } })
    child.on('exit', () => { clearTimeout(timer); reject(new Error(`Endeavor exited; see ${logPath}`)) })
  })
  return { child, logPath }
}

async function runScenario (name) {
  const scenario = JSON.parse(readFileSync(join(scenariosDir, `${name}.json`), 'utf8'))
  // "setup": "nether-arena" runs the steps in _nether-arena.json first.
  const setup = scenario.setup ? JSON.parse(readFileSync(join(scenariosDir, `_${scenario.setup}.json`), 'utf8')).steps : []
  console.log(`\n=== ${name}: ${scenario.about ?? ''}`)
  const { port } = await ensureServer(scenario.world)
  // "datapack": true puts Endeavor's data pack (datapack/endeavor) in the test world; the scenario reloads.
  if (scenario.datapack) cpSync(join(repo, 'datapack', 'endeavor'), join(serverDir(scenario.world), 'world', 'datapacks', 'endeavor'), { recursive: true })
  // It starts out remembering no places, not ones from the last scenario (or "state": what it remembers).
  writeFileSync(join(serverDir(scenario.world), 'endeavor-state.json'), JSON.stringify(scenario.state ?? {}))
  const { child, logPath } = await startEndeavor(scenario.world, port)
  try {
    const steps = [...setup, ...(setup.length ? [{ markLog: true }] : []), ...scenario.steps]
    const results = await runSteps({ world: scenario.world, port, steps, version: MC_VERSION, endeavorLog: logPath })
    const failed = results.filter((r) => !r.ok)
    console.log(`=== ${name}: ${results.length - failed.length}/${results.length} checks passed. Endeavor's log: ${logPath}`)
    return failed.length === 0
  } finally {
    child.kill()
  }
}

const args = process.argv.slice(2)
if (args.includes('--stop')) {
  await stopServer('flat')
  await stopServer('normal')
  process.exit(0)
}
const names = args.includes('--all')
  ? readdirSync(scenariosDir).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => f.replace(/\.json$/, '')).sort()
  : args
if (names.length === 0) {
  console.log('Usage: node scripts/live/run.mjs <scenario>... | --all | --stop')
  process.exit(2)
}
let ok = true
for (const name of names) ok = (await runScenario(name)) && ok
process.exit(ok ? 0 : 1)
