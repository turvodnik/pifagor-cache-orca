// The store file of the Claude Code mod. The mod owns `orca-view:*`, this plugin owns `orca-order:*`.
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { say } from './lang.mjs'

const FILE = /^pifagor-cache-warmer_[\w.-]+\.json$/
const MAX_BYTES = 8 * 1024 * 1024
const LOCK_WAIT_MS = 2_000
const LOCK_RETRY_MS = 25
const KEPT_ORDERS = 20

const problem = (code, message) => Object.assign(new Error(message), { code })
const pause = ms => new Promise(done => setTimeout(done, ms))

export function storeFolder(env = process.env) {
  return join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'plugins', 'store')
}

/** The mod's newest store file, or null when the mod has never run here. */
export function findStore(folder) {
  let names
  try { names = readdirSync(folder) } catch { return null }
  let found = null
  for (const name of names.filter(name => FILE.test(name))) {
    const path = join(folder, name)
    try {
      const info = lstatSync(path)
      if (info.isFile() && info.size <= MAX_BYTES && (!found || info.mtimeMs > found.mtimeMs)) {
        found = { path, mtimeMs: info.mtimeMs, mode: info.mode & 0o777 }
      }
    } catch { /* Replaced while we looked: the next check sees the new one. */ }
  }
  return found
}

function parse(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw problem('action_failed', say('Файл мода не читается.', "The mod's file cannot be read."))
  return data
}

export function readStore(folder) {
  const file = findStore(folder)
  return file ? parse(file.path) : null
}

/**
 * Adds one order for a session, under the same lock directory Claude Code uses. A lock left by
 * someone else is never removed. Everything under the lock is synchronous, so it is held briefly.
 */
export async function sendOrder(folder, sessionId, order, now = Date.now) {
  const file = findStore(folder)
  if (!file) throw problem('unavailable', say('Мод «Пифагор Кэш Вармер» ещё не запускался.', 'The Pifagor Cache Warmer mod has not run yet.'))
  const lock = file.path + '.lock'
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try { mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (Date.now() >= until) throw problem('unavailable', say('Файл мода занят. Повторите через несколько секунд.', "The mod's file is busy. Try again in a few seconds."))
      await pause(LOCK_RETRY_MS)
    }
  }
  const temporary = `${file.path}.tmp.${randomUUID().slice(0, 8)}`
  try {
    const data = parse(file.path)
    const view = data['orca-view:' + sessionId]
    if (!view) throw problem('unavailable', say('Этот чат не на связи с модом.', 'The mod has no contact with this chat.'))
    const key = 'orca-order:' + sessionId
    const waiting = (Array.isArray(data[key]) ? data[key] : []).filter(item => item?.id > (view.done ?? 0))
    const at = now()
    const id = Math.max(at, (view.done ?? 0) + 1, ...waiting.map(item => item.id + 1))
    data[key] = [...waiting, { ...order, id, at }].slice(-KEPT_ORDERS)
    writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: file.mode })
    renameSync(temporary, file.path)
    return id
  } finally {
    rmSync(temporary, { force: true })
    rmdirSync(lock)
  }
}
