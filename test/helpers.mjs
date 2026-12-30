import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const NOW = new Date(2026, 11, 30, 12, 0).getTime()
export const MIN = 60_000
export const prefs = { design: 'blocks', palette: 'traffic', time: true, details: true, shares: ['read'], leadMin: 8, timerHours: 3, smart: true, smartHours: 'workdays', smartPings: 2, smartMin: 200_000 }

export function view(change = {}) {
  return { v: 1, at: NOW, chat: 'c', done: 0, mode: 'auto', isOwnMode: false, isGuarded: true, canToggle: true, status: '', explain: [], alerts: [], lastRequestAt: NOW - 18 * MIN,
    expiresAt: NOW + 42 * MIN, ttl: { ms: 60 * MIN, reason: 'subscription' }, stopAt: 0, nextPingAt: NOW + 34 * MIN, isNextVisible: false, contextTokens: 400_000,
    usage: { read: 960, written: 30, fresh: 10 }, pings: [], pingCount: 0, prefs, own: {}, totals: { since: 0, pings: 0, spent: 0, returns: 0, saved: 0 }, ...change }
}

export function storeWith(t, data) {
  const folder = mkdtempSync(join(tmpdir(), 'warmer-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'pifagor-cache-warmer_pifagor-cache-warmer-abc.json')
  const write = next => writeFileSync(path, JSON.stringify(next), { mode: 0o600 })
  write(data)
  return { folder, path, write, read: () => JSON.parse(readFileSync(path, 'utf8')) }
}
