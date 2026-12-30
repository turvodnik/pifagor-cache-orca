import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspaceCli, startWorker } from '../src/worker.mjs'
import { MIN, NOW, storeWith, view } from './helpers.mjs'

const settle = () => new Promise(done => setTimeout(done, 30))

const chat = (orcaSessionId, title = null) => ({ kind: 'chat', agent: 'claude', orcaSessionId, worktreeId: 'w', title, updatedAt: 1 })

function stand(t, data, { workspace = 'w', chats = [chat('c')], names = { w: 'Проект' }, rows = {}, info = {}, saved = {}, answerMs = 1_000, lang = 'ru' } = {}) {
  const store = storeWith(t, data)
  const seen = { bars: [], posts: [], logs: [], names: { ...names }, workspace, chats, asked: 0, time: NOW, saved: new Map(Object.entries(saved)), rows, agents: null, renames: [], shows: [], broken: new Set(), disabled: false, truncated: false }
  const handlers = {}
  let tick
  const calls = {
    'workspace.readContext': () => (seen.workspace ? { workspaceId: seen.workspace, displayName: 'Проект', branch: '', terminals: [] } : null),
    // What Orca really says about chats: Claude's session after the first answer, and no title.
    'agents.list': () => ({ agents: seen.agents ?? [{ agent: 'claude', sessionId: null, title: null, terminalId: null }, { agent: 'claude', sessionId: 'unknown', title: null, terminalId: null }] }),
    'workspace.list': () => ({ workspaces: Object.entries(seen.names).filter(([id]) => !seen.hidden?.includes(id)).map(([id, name]) => ({ id, name, kind: 'worktree', project: 'P', projectId: 'p', path: '/' + id, branch: null, ...seen.rows[id] })), truncated: Boolean(seen.hidden) && !seen.isWhole }),
    'statusBar.update': params => { seen.bars.push(params); return { ok: true } }
  }
  // The command line names workspaces and, for an empty name, lets Orca take the branch.
  const cli = {
    show: async id => {
      seen.shows.push(id)
      seen.onShow?.(id)
      if (seen.broken.has(id)) throw new Error('отказ')
      return id in seen.names ? { displayName: seen.names[id], displayNameMode: 'fixed', ...info[id] } : null
    },
    rename: async (id, name) => {
      seen.onRename?.(id)
      if (seen.broken.has(id)) throw new Error('отказ')
      seen.renames.push([id, name])
      seen.names[id] = name || seen.rows[id]?.branch || 'P'
      info[id] = { ...info[id], displayNameMode: name ? 'fixed' : 'automatic' }
    }
  }
  const allowed = work => (...args) => { if (seen.disabled) throw Object.assign(new Error('off'), { code: 'consent_required' }); return work(...args) }
  const nothing = { dispose() {} }
  const stop = startWorker({
    host: { call: async (name, params) => allowed(calls[name])(params) },
    storage: { get: async key => structuredClone(seen.saved.get(key) ?? null), set: async (key, value) => allowed(() => { seen.saved.set(key, structuredClone(value)) })() },
    panels: { handle: (name, work) => { handlers[name] = work; return nothing }, post: name => seen.posts.push(name) },
    commands: { register: () => nothing }, events: { on: (name, work) => { handlers[name] = work; return nothing } }, log: text => seen.logs.push(text)
  }, { now: () => seen.time, folder: store.folder, startTimer: work => { tick = work }, stopTimer() {}, answerMs, cli, askLang: async () => lang, askChats: async () => { seen.asked += 1; if (!seen.chats) throw new Error('нет связи'); return seen.chats } })
  t.after(stop)
  return { store, seen, stop, next: async () => { for (let i = 0; i < 11; i += 1) { seen.time += 3_000; tick(); await new Promise(done => setTimeout(done, 5)) } await settle() }, event: async name => { handlers[name](); await settle() }, ask: (name, input = {}) => handlers['warmer.' + name](input), tick: async () => { tick(); await settle() } }
}

// Stands for the mod: carries out what is in the store.
function mod(store, refusal) {
  const timer = setInterval(() => {
    const data = store.read()
    const last = data['orca-order:s']?.at(-1)
    if (!last || data['orca-view:s'].done >= last.id) return
    data['orca-view:s'] = { ...data['orca-view:s'], done: last.id, mode: last.mode ?? data['orca-view:s'].mode, ...(refusal && { failed: { id: last.id, text: refusal } }) }
    store.write(data)
  }, 50)
  return () => clearInterval(timer)
}

test('строка обновляется только при изменениях, панель узнаёт о них', async t => {
  const { store, seen, tick } = stand(t, { 'orca-view:s': view() })
  await settle()
  assert.equal(seen.bars.length, 1)
  assert.equal(seen.bars[0].id, 'warmer')
  assert.match(seen.bars[0].text, /42 мин/)
  await tick()
  assert.equal(seen.bars.length, 1)
  assert.equal(seen.posts.length, 1)
  seen.time += MIN
  store.write({ 'orca-view:s': view({ at: seen.time }) })
  await tick()
  assert.match(seen.bars.at(-1).text, /41 мин/)
  seen.time += 5 * MIN
  await tick()
  assert.equal(seen.bars.at(-1).text, 'чат спит · кэш до 12:42')
  seen.time += 60 * MIN
  await tick()
  assert.equal(seen.bars.at(-1).text, 'Кэш: нет связи')
  assert.deepEqual(seen.logs, [])
})

test('без проекта, без чата и без мода причина названа', async t => {
  const { seen, ask, store } = stand(t, {})
  assert.match((await ask('view')).problem, /Нет данных о чате/)
  seen.chats = []
  seen.time += 31_000
  assert.match((await ask('view')).problem, /нет чата Claude/)
  seen.workspace = null
  assert.match((await ask('view')).problem, /Выберите проект/)
  seen.workspace = 'w'
  store.write('мусор')
  assert.match((await ask('view')).problem, /не читается/)
})

test('панель не пишет «греет» при остывшем кэше', async t => {
  const { ask } = stand(t, { 'orca-view:s': view({ expiresAt: NOW }) })
  assert.equal((await ask('view')).view.isGuarded, false)
})

test('команда ждёт подтверждения мода', async t => {
  const { store, ask } = stand(t, { 'orca-view:s': view() })
  t.after(mod(store))
  const next = await ask('order', { chatId: 'c', order: { kind: 'mode', mode: 'open' } })
  assert.equal(next.view.mode, 'open')
})

test('молчание мода, чужой чат и неизвестная команда дают ошибку', async t => {
  const { seen, store, ask } = stand(t, { 'orca-view:s': view() }, { answerMs: 300 })
  await assert.rejects(ask('order', { chatId: 'c', order: { kind: 'apply' } }), { code: 'timeout' })
  const before = store.read()
  await assert.rejects(ask('order', { chatId: 'other', order: { kind: 'apply' } }), { code: 'conflict' })
  await assert.rejects(ask('order', { chatId: 'c', order: { kind: 'rm' } }), { code: 'invalid_params' })
  seen.time += 5 * MIN
  await assert.rejects(ask('order', { chatId: 'c', order: { kind: 'apply' } }), { code: 'unavailable' })
  assert.deepEqual(store.read(), before)
})

test('выбор чата запоминается для рабочей области', async t => {
  const chats = [chat('c'), chat('d')]
  const { ask } = stand(t, { 'orca-view:s': view(), 'orca-view:b': view({ chat: 'd', mode: 'off' }) }, { chats })
  assert.equal((await ask('view')).selected, 'c')
  assert.equal((await ask('pick', { chatId: 'd' })).view.mode, 'off')
  assert.equal((await ask('view')).selected, 'd')
  assert.equal((await ask('view')).chats.length, 2)
  assert.equal((await ask('pick', { chatId: '' })).selected, 'c')
  assert.equal((await ask('view')).isPinned, false)
  await assert.rejects(ask('pick', { chatId: 'нет' }), { code: 'conflict' })
})

test('метка включена сразу, меняется со сроком и снимается полностью', async t => {
  const { seen, ask, next, store } = stand(t, { 'orca-view:s': view() }, { names: { w: 'Проект', other: '🟢 Моё · до 12:42' } })
  await settle()
  assert.equal((await ask('view')).mark, true)
  assert.deepEqual(seen.names, { w: '🟢 Проект · до 12:42', other: '🟢 Моё · до 12:42' })
  await next()
  assert.equal(seen.renames.length, 1)
  store.write({ 'orca-view:s': view({ isGuarded: false, expiresAt: NOW + 50 * MIN }) })
  await next()
  assert.equal(seen.names.w, '🟡 Проект · до 12:50')
  store.write({ 'orca-view:s': view({ expiresAt: NOW }) })
  await next()
  assert.equal(seen.names.w, '⚪ Проект')
  await ask('mark', { on: false })
  assert.deepEqual(seen.names, { w: 'Проект', other: '🟢 Моё · до 12:42' })
  assert.deepEqual(seen.saved.get('marked'), {})
})

test('явное «выкл» сохраняется', async t => {
  const { seen, next } = stand(t, { 'orca-view:s': view() }, { saved: { mark: false } })
  await next()
  assert.deepEqual(seen.renames, [])
})

test('имя, которое человек дал под меткой или с такими же знаками, остаётся его', async t => {
  const own = '🟢 Demo · до 12:42'
  const { seen, ask, next } = stand(t, { 'orca-view:s': view() }, { names: { w: own } })
  await settle()
  assert.equal(seen.names.w, `🟢 ${own} · до 12:42`)
  await ask('mark', { on: false })
  assert.equal(seen.names.w, own)
  await ask('mark', { on: true })
  seen.names.w = 'Сам · до 15:00'
  await next()
  assert.equal(seen.names.w, '🟢 Сам · до 15:00 · до 12:42')
  await ask('mark', { on: false })
  assert.equal(seen.names.w, 'Сам · до 15:00')
})

test('пока агент работает, срок в имени не трогается, а знак меняется', async t => {
  const working = { ...chat('c'), state: 'working' }
  const { seen, next, store } = stand(t, { 'orca-view:s': view() })
  await settle()
  seen.chats = [working]
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 55 * MIN }) })
  await next()
  assert.equal(seen.names.w, '🟢 Проект · до 12:42')
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 55 * MIN, isGuarded: false }) })
  await next()
  assert.equal(seen.names.w, '🟡 Проект · до 12:55')
  seen.chats = [chat('c')]
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 58 * MIN, isGuarded: false }) })
  await next()
  assert.equal(seen.names.w, '🟡 Проект · до 12:58')
})

test('после сна компьютера метка ждёт, пока мод обновит данные', async t => {
  const { seen, tick, next, store } = stand(t, { 'orca-view:s': view() })
  await settle()
  seen.time += 20 * MIN
  await tick()
  await next()
  assert.equal(seen.renames.length, 1)
  store.write({ 'orca-view:s': view({ at: seen.time }) })
  await next()
  await next()
  assert.equal(seen.renames.length, 1)
  seen.time += 5 * MIN
  await tick()
  for (let i = 0; i < 4; i += 1) await next()
  assert.equal(seen.names.w, '🟡 Проект · до 12:42')
})

test('отказ на одной области не мешает остальным, имя возвращается позже', async t => {
  const chats = ['a', 'b', 'c'].map(id => ({ ...chat(id), worktreeId: id }))
  const data = Object.fromEntries(['a', 'b', 'c'].map(id => ['orca-view:' + id, view({ chat: id })]))
  const { seen, ask, next } = stand(t, data, { workspace: 'a', chats, names: { a: 'A', b: 'B', c: 'C' } })
  await settle()
  assert.deepEqual(Object.values(seen.names), ['🟢 A · до 12:42', '🟢 B · до 12:42', '🟢 C · до 12:42'])
  seen.broken.add('a')
  seen.hidden = ['b']
  await ask('mark', { on: false })
  assert.deepEqual(Object.values(seen.names), ['🟢 A · до 12:42', '🟢 B · до 12:42', 'C'])
  assert.deepEqual(Object.keys(seen.saved.get('marked')).sort(), ['a', 'b'])
  await next()
  assert.equal(seen.logs.filter(line => /Метка не обновлена/.test(line)).length, 1)
  seen.broken.clear()
  seen.hidden = undefined
  await next()
  assert.deepEqual(Object.values(seen.names), ['A', 'B', 'C'])
})

test('имя, которое вела Орка, снова ведёт она', async t => {
  const options = { names: { w: 'main' }, rows: { w: { branch: 'main' } }, info: { w: { displayNameMode: 'automatic' } } }
  const { seen, ask, next } = stand(t, { 'orca-view:s': view() }, options)
  await settle()
  seen.rows.w = { branch: 'feature' }
  await next()
  assert.equal(seen.names.w, '🟢 feature · до 12:42')
  await ask('mark', { on: false })
  assert.deepEqual(seen.renames.at(-1), ['w', ''])
  await ask('mark', { on: true })
  seen.names.w = '🟢 Моя ветка · до 12:42'
  await ask('mark', { on: false })
  assert.equal(seen.names.w, 'Моя ветка')
})

test('папка-проект возвращается к имени проекта, а имя по первому сообщению ждут', async t => {
  const folder = stand(t, { 'orca-view:s': view() }, { names: { w: 'P' }, info: { w: { displayNameMode: undefined } } })
  await settle()
  await folder.ask('mark', { on: false })
  assert.deepEqual(folder.seen.renames.at(-1), ['w', ''])
  const fresh = stand(t, { 'orca-view:s': view() }, { info: { w: { pendingFirstAgentMessageRename: true } } })
  await settle()
  assert.deepEqual(fresh.seen.renames, [])
})

test('при отключении плагина имена возвращаются, хотя Орка уже отказывает ему во всём', async t => {
  const { seen, stop } = stand(t, { 'orca-view:s': view() })
  await settle()
  assert.equal(seen.names.w, '🟢 Проект · до 12:42')
  seen.disabled = true
  await stop()
  assert.equal(seen.names.w, 'Проект')
  const again = stand(t, { 'orca-view:s': view() }, { names: seen.names, saved: Object.fromEntries(seen.saved) })
  await settle()
  assert.equal(again.seen.names.w, '🟢 Проект · до 12:42')
})

test('чат Git-области находится, хотя плагину и списку чатов Орка даёт разные номера', async t => {
  const id = 'identity:wt2:local:1'
  const { seen, ask } = stand(t, { 'orca-view:s': view() }, { workspace: id, chats: [{ ...chat('c'), worktreeId: 'p::/Проект' }], names: { [id]: 'main' }, rows: { [id]: { path: '/Проект' } } })
  await settle()
  assert.equal((await ask('view')).selected, 'c')
  assert.equal(seen.names[id], '🟢 main · до 12:42')
})

test('команда идёт показанному чату, даже если активнее стал другой', async t => {
  const chats = [chat('c'), { ...chat('d'), updatedAt: 0 }]
  const { store, seen, ask } = stand(t, { 'orca-view:s': view(), 'orca-view:b': view({ chat: 'd' }) }, { chats })
  t.after(mod(store))
  assert.equal((await ask('view')).selected, 'c')
  seen.chats = [chat('c'), { ...chat('d'), updatedAt: MIN }]
  seen.time += 31_000
  assert.equal((await ask('view')).selected, 'c')
  seen.chats = [chat('c'), { ...chat('d'), updatedAt: 2 * MIN }]
  seen.time += 31_000
  assert.equal((await ask('view')).selected, 'd')
  await ask('order', { chatId: 'c', order: { kind: 'mode', mode: 'open' } })
  assert.equal(store.read()['orca-order:s'].length, 1)
  assert.equal(store.read()['orca-order:b'], undefined)
})

test('неудачная команда показывает слова мода', async t => {
  const { store, ask } = stand(t, { 'orca-view:s': view({ failed: { id: 1, text: 'старая' } }) })
  const stopFirst = mod(store)
  await ask('order', { chatId: 'c', order: { kind: 'apply' } })
  stopFirst()
  t.after(mod(store, 'Срок не подходит.'))
  await assert.rejects(ask('order', { chatId: 'c', order: { kind: 'hours', hours: 3 } }), { code: 'action_failed', message: 'Срок не подходит.' })
})

test('при сбое список чатов спрашивается всё реже, в лог идёт первый отказ', async t => {
  const { seen, tick } = stand(t, { 'orca-view:s': view() }, { chats: null })
  await settle()
  for (let i = 0; i < 40; i += 1) { seen.time += 3_000; await tick() }
  assert.ok(seen.asked >= 5 && seen.asked <= 8, String(seen.asked))
  assert.equal(seen.logs.length, 1)
  seen.chats = [chat('c')]
  seen.time += 31_000
  await tick()
  seen.chats = null
  seen.time += 31_000
  await tick()
  assert.equal(seen.logs.length, 2)
})

test('список чатов спрашивается по событию, а не каждые три секунды', async t => {
  const { seen, tick, event, ask } = stand(t, { 'orca-view:s': view() })
  await settle()
  for (let i = 0; i < 5; i += 1) { seen.time += 3_000; await tick() }
  assert.equal(seen.asked, 1)
  await event('agent.status.changed')
  await event('agent.status.changed')
  assert.equal(seen.asked, 2)
  seen.chats = null
  seen.time += 31_000
  await tick()
  assert.equal((await ask('view')).selected, 'c')
  assert.match(seen.logs.join(), /Список чатов не получен/)
})

test('папка стала Git-проектом: номер новый, метка та же и снимается', async t => {
  const id = 'identity:wt2:local:1'
  const info = { 'p::/x': { displayNameMode: undefined } }
  const { seen, ask, next } = stand(t, { 'orca-view:s': view() }, { workspace: 'p::/x', chats: [{ ...chat('c'), worktreeId: 'p::/x' }], names: { 'p::/x': 'P' }, rows: { 'p::/x': { path: '/x' }, [id]: { path: '/x', branch: 'main' } }, info })
  await settle()
  seen.names = { [id]: seen.names['p::/x'] }
  seen.workspace = id
  await next()
  assert.deepEqual(seen.names, { [id]: '🟢 P · до 12:42' })
  assert.deepEqual(Object.keys(seen.saved.get('marked')), [id])
  await ask('mark', { on: false })
  // Without the mark Orca keeps the folder's name here and does not take the branch.
  assert.deepEqual(seen.names, { [id]: 'P' })
  assert.deepEqual(seen.saved.get('marked'), {})
})

test('имя, данное во время прохода, не затирается ни меткой, ни её снятием', async t => {
  const { seen, ask, next, store } = stand(t, { 'orca-view:s': view() }, { chats: [chat('c'), { ...chat('d'), worktreeId: 'b' }], names: { w: 'А', b: 'Б' } })
  store.write({ 'orca-view:s': view(), 'orca-view:b': view({ chat: 'd' }) })
  await settle()
  await next()
  const renameNext = name => { seen.onRename = id => { if (id === 'w') { seen.names.b = name; seen.onRename = null } } }
  assert.equal(seen.names.b, '🟢 Б · до 12:42')
  renameNext('Новое')
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 50 * MIN }), 'orca-view:b': view({ chat: 'd', expiresAt: NOW + 50 * MIN }) })
  await next()
  assert.equal(seen.names.b, '🟢 Новое · до 12:50')
  renameNext('Ещё новее')
  await ask('mark', { on: false })
  assert.deepEqual(seen.names, { w: 'А', b: 'Ещё новее' })
})

test('плагин отключили до первого прохода: прежние метки сняты', async t => {
  const first = stand(t, { 'orca-view:s': view() })
  await settle()
  const { seen, stop } = stand(t, { 'orca-view:s': view() }, { chats: null, names: first.seen.names, saved: Object.fromEntries(first.seen.saved) })
  await settle()
  assert.equal(seen.names.w, '🟢 Проект · до 12:42')
  seen.disabled = true
  await stop()
  assert.equal(seen.names.w, 'Проект')
})

test('после гибели процесса новый срок ставится вместо старого', async t => {
  const first = stand(t, { 'orca-view:s': view() })
  await settle()
  const { seen, ask } = stand(t, { 'orca-view:s': view({ expiresAt: NOW + 50 * MIN }) }, { names: first.seen.names, saved: Object.fromEntries(first.seen.saved) })
  await settle()
  assert.equal(seen.names.w, '🟢 Проект · до 12:50')
  await ask('mark', { on: false })
  assert.equal(seen.names.w, 'Проект')
})

test('новый срок записан, а переименовать не вышло: старая метка всё равно снимается', async t => {
  const { seen, ask, next, store } = stand(t, { 'orca-view:s': view() })
  await settle()
  seen.onRename = () => { throw new Error('отказ') }
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 50 * MIN }) })
  await next()
  assert.equal(seen.names.w, '🟢 Проект · до 12:42')
  assert.equal(seen.saved.get('marked').w.worn.length, 2)
  seen.onRename = null
  await ask('mark', { on: false })
  assert.equal(seen.names.w, 'Проект')
})

test('удалённая область забыта, скрытой возвращено имя, при сбое запись остаётся', async t => {
  const ids = ['w', 'gone', 'hidden', 'failed']
  const { seen, next } = stand(t, Object.fromEntries(ids.map(id => ['orca-view:' + id, view({ chat: id })])), { chats: ids.map(id => ({ ...chat(id), worktreeId: id })), names: Object.fromEntries(ids.map(id => [id, id])) })
  await settle()
  const calls = seen.renames.length
  assert.equal(calls, 4)
  delete seen.names.gone
  seen.hidden = ['hidden', 'failed']
  await next()
  assert.equal(Object.keys(seen.saved.get('marked')).length, 4)
  seen.isWhole = true
  seen.broken.add('failed')
  await next()
  assert.deepEqual(Object.keys(seen.saved.get('marked')).sort(), ['failed', 'w'])
  assert.equal(seen.names.hidden, 'hidden')
  seen.broken.clear()
  await next()
  assert.equal(seen.names.failed, 'failed')
  const shows = seen.shows.length
  await next()
  assert.equal(seen.shows.length, shows)
})

test('командная строка: область названа верно, имя идёт одним аргументом', async () => {
  const calls = []
  const cli = createWorkspaceCli(async (...args) => { calls.push(args); return '{"result":{"worktree":{"displayName":"Имя"}}}' })
  assert.equal((await cli.show('identity:wt2:local:1')).displayName, 'Имя')
  await cli.show('folder:1')
  await cli.rename('p::/x', '--имя')
  assert.deepEqual(calls.map(args => args[3]), ['identity:wt2:local:1', 'folder:1', 'id:p::/x'])
  assert.deepEqual(calls[2], ['worktree', 'set', '--worktree', 'id:p::/x', '--display-name=--имя', '--json'])
  const failing = stdout => createWorkspaceCli(async () => { throw Object.assign(new Error('rc 1'), { stdout }) })
  assert.equal(await failing('{"error":{"code": "selector_not_found"}}').show('x'), null)
  await assert.rejects(failing('').show('x'))
})

test('один проект на двух хостах, папкой и Git: у каждой области своя метка', async t => {
  const id = 'identity:wt2:ssh:1'
  const { seen, ask, next, store } = stand(t, { 'orca-view:s': view() }, { workspace: 'p::/x', chats: [{ ...chat('c'), worktreeId: 'p::/x' }], names: { 'p::/x': 'Папка', [id]: 'main' }, rows: { 'p::/x': { path: '/x' }, [id]: { path: '/x', branch: 'main' } }, info: { [id]: { displayNameMode: 'automatic' } } })
  await settle()
  for (let i = 0; i < 4; i += 1) await next()
  assert.deepEqual(seen.names, { 'p::/x': '🟢 Папка · до 12:42', [id]: '🟢 main · до 12:42' })
  await ask('mark', { on: false })
  assert.deepEqual(seen.names, { 'p::/x': 'Папка', [id]: 'main' })
  await ask('mark', { on: true })
  delete seen.names['p::/x']
  store.write({ 'orca-view:s': view({ at: seen.time }) })
  await next()
  await next()
  assert.deepEqual(seen.names, { [id]: '🟢 main · до 12:42' })
  await ask('mark', { on: false })
  assert.deepEqual(seen.renames.at(-1), [id, ''])
})

test('область удалили во время прохода: это не сбой', async t => {
  const { seen, next } = stand(t, { 'orca-view:s': view() })
  seen.onShow = id => { delete seen.names[id] }
  await settle()
  await next()
  assert.deepEqual([seen.renames, seen.logs], [[], []])
})

test('ожидание имени по первому сообщению не мешает обновить уже стоящую метку', async t => {
  const info = {}
  const { seen, next, store } = stand(t, { 'orca-view:s': view() }, { info })
  await settle()
  info.w = { pendingFirstAgentMessageRename: true }
  store.write({ 'orca-view:s': view({ expiresAt: NOW + 50 * MIN }) })
  await next()
  assert.equal(seen.names.w, '🟢 Проект · до 12:50')
})

test('имя чата видно в строке, только когда чатов несколько; хвост имени строку не обновляет', async t => {
  const title = 'Ответь одним словом: пинг'
  const { seen, tick } = stand(t, { 'orca-view:s': view() }, { chats: [chat('c', title)] })
  await settle()
  assert.match(seen.bars.at(-1).text, /^▰/)
  const show = async (...chats) => { seen.chats = chats; seen.time += 31_000; await tick() }
  await show(chat('c', title), chat('d'))
  assert.match(seen.bars.at(-1).text, /^«Ответь одним…» ▰/)
  assert.match(seen.bars.at(-1).tooltip, /^«Ответь одним словом: пинг»\. /)
  await show(chat('c'), chat('d'))
  assert.match(seen.bars.at(-1).text, /^▰/)
  const long = 'Очень длинное название чата, которое не помещается '
  await show(chat('c', long + '1'), chat('d'))
  const { length } = seen.bars
  await tick()
  await show(chat('c', long + '2'), chat('d'))
  assert.ok(seen.bars.length <= length + 1)
  assert.match(seen.bars.at(-1).text, /^«Очень длинное…» /)
})

test('язык берётся у мода, а пока мод молчит - у системы', async t => {
  const { ask, store, seen } = stand(t, {}, { lang: 'en' })
  assert.match((await ask('view')).problem, /No data about this chat/)
  assert.equal((await ask('view')).lang, 'en')
  store.write({ 'orca-view:s': view({ lang: 'ru' }) })
  assert.equal((await ask('view')).lang, 'ru')
  assert.match((await ask('view')).drawn.text, /греет/)
  store.write({ prefs: { lang: 'en' }, 'orca-view:s': view({ lang: 'ru' }) })
  assert.match((await ask('view')).drawn.text, /warming · 42 min/)
  // A file caught half-written changes no language.
  store.write('{')
  assert.equal((await ask('view')).lang, 'en')
  await assert.rejects(ask('order', { chatId: 'c', order: { kind: 'x' } }), /Unknown request/)
  assert.deepEqual(seen.logs.filter(line => /[А-Яа-я]/.test(line)), [])
})
