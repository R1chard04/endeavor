// Small async helpers shared by the skills.

/** Wait `ms` milliseconds, or stop early (with an error) if the signal aborts. */
export function sleep (ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    function done () {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    function onAbort () {
      clearTimeout(timer)
      reject(signal.reason)
    }
  })
}

/**
 * Resolve once check() is true, checking every game tick. Resolves false
 * after the timeout instead of throwing: callers decide whether that's bad.
 * With a signal, it stops at once (with an error) when that aborts: a job
 * that doesn't is given 5 seconds to stop before a fight can start.
 */
export function waitFor (bot, check, timeoutMs = 2000, signal = undefined) {
  if (signal?.aborted) return Promise.reject(signal.reason)
  if (check()) return Promise.resolve(true)
  return new Promise((resolve, reject) => {
    const finish = (settle, result) => {
      clearTimeout(timer)
      bot.removeListener('physicsTick', onTick)
      signal?.removeEventListener('abort', onAbort)
      settle(result)
    }
    const onTick = () => { if (check()) finish(resolve, true) }
    const onAbort = () => finish(reject, signal.reason)
    const timer = setTimeout(() => finish(resolve, false), timeoutMs)
    bot.on('physicsTick', onTick)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** How far apart two spots are across, not counting height. */
export const across = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

/** Coordinates as you'd read them off the F3 screen: "(-130, 69, -268)". */
export const at = (pos) => `(${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`

const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east']

/** How far and which way from one spot to another: "428 blocks to the north-west, 32 up". */
export function whereTo (from, to) {
  const far = Math.round(across(from, to))
  const up = Math.round(to.y - from.y)
  const height = up === 0 ? '' : `${Math.abs(up)} ${up > 0 ? 'up' : 'down'}`
  if (far === 0) return height || 'right here'
  const way = COMPASS[Math.round(Math.atan2(to.z - from.z, to.x - from.x) / (Math.PI / 4) + 8) % 8]
  return `${far} block${far === 1 ? '' : 's'} to the ${way}${height && `, ${height}`}`
}
