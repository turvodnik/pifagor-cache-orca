import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { findStore, readStore, sendOrder, storeFolder } from '../src/store.mjs'
import { NOW, storeWith, view } from './helpers.mjs'

const now = () => NOW

test('команда добавляется, чужие записи и права файла сохраняются', async t => {
  const store = storeWith(t, { prefs: { a: 1 }, 'orca-view:s': view({ done: 5 }), 'orca-order:s': [{ id: 4 }, { id: 7, at: 1 }] })
  const id = await sendOrder(store.folder, 's', { kind: 'apply' }, now)
  const data = store.read()
  assert.deepEqual(data.prefs, { a: 1 })
  assert.deepEqual(data['orca-order:s'], [{ id: 7, at: 1 }, { kind: 'apply', id, at: NOW }])
  assert.equal(statSync(store.path).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(store.folder).length, 1)
})

test('одновременные команды не теряются, номера растут', async t => {
  const store = storeWith(t, { 'orca-view:s': view() })
  const ids = await Promise.all(Array.from({ length: 10 }, () => sendOrder(store.folder, 's', { kind: 'apply' }, now)))
  assert.equal(new Set(ids).size, 10)
  assert.equal(store.read()['orca-order:s'].length, 10)
})

test('чужая блокировка соблюдается и не снимается', async t => {
  const store = storeWith(t, { 'orca-view:s': view() })
  const lock = store.path + '.lock'
  mkdirSync(lock)
  const waiting = sendOrder(store.folder, 's', { kind: 'apply' }, now)
  await new Promise(done => setTimeout(done, 200))
  assert.equal(store.read()['orca-order:s'], undefined)
  rmdirSync(lock)
  await waiting
  mkdirSync(lock)
  await assert.rejects(sendOrder(store.folder, 's', { kind: 'apply' }, now), { code: 'unavailable' })
  assert.ok(existsSync(lock))
})

test('ошибка под блокировкой освобождает её и ничего не портит', async t => {
  const store = storeWith(t, { prefs: 1 })
  await assert.rejects(sendOrder(store.folder, 's', { kind: 'apply' }, now), { code: 'unavailable' })
  writeFileSync(store.path, '{ обрыв')
  await assert.rejects(sendOrder(store.folder, 's', { kind: 'apply' }, now))
  assert.deepEqual(readdirSync(store.folder).length, 1)
})

test('берётся только обычный файл мода', t => {
  const store = storeWith(t, { a: 1 })
  writeFileSync(join(store.folder, 'other-plugin_x.json'), '{}')
  symlinkSync('/etc/hosts', join(store.folder, 'pifagor-cache-warmer_link.json'))
  assert.equal(findStore(store.folder).path, store.path)
  assert.deepEqual(readStore(store.folder), { a: 1 })
  assert.equal(readStore(join(store.folder, 'нет')), null)
  assert.equal(storeFolder({ CLAUDE_CONFIG_DIR: '/c' }), '/c/plugins/store')
  assert.equal(storeFolder({ HOME: '/h' }), '/h/.claude/plugins/store')
})
