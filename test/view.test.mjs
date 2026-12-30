import assert from 'node:assert/strict'
import { test } from 'node:test'
import { speak } from '../src/lang.mjs'
import { chatsOf, describe, LINK_TEXT, linkOf, markOf, percents, pickChat, shortName, span, unmarked } from '../src/view.mjs'
import { MIN, NOW, prefs, view } from './helpers.mjs'

speak('ru')

test('строка показывает состояние, время, режим и проценты', () => {
  const warm = describe(view(), NOW)
  assert.equal(warm.text, '▰▰▰▰▱ греет · 42 мин · Авто · кэш 96%')
  assert.equal(warm.tone, 'success')
  assert.match(warm.tooltip, /Следующий пинг в 12:34/)
  assert.equal(describe(view({ prefs: { ...prefs, time: false, details: false, shares: [], design: 'mini' } }), NOW).text, 'греет')
  const all = describe(view({ mode: 'open', prefs: { ...prefs, shares: ['read', 'written', 'fresh'] } }), NOW).text
  assert.ok(all.length <= 64, all)
})

test('цвет предупреждает, только когда прогрев не держит кэш', () => {
  const at = (left, change) => describe(view({ expiresAt: NOW + left * MIN, isGuarded: false, mode: 'off', ...change }), NOW).tone
  assert.deepEqual([at(50), at(25), at(5), at(-1)], ['neutral', 'warning', 'danger', 'neutral'])
  assert.equal(at(5, { isGuarded: true }), 'success')
  assert.equal(at(5, { prefs: { ...prefs, palette: 'calm' } }), 'neutral')
})

test('остывший, пустой, пропавший и чужой по версии чат различаются', () => {
  assert.match(describe(view({ expiresAt: NOW - 1, isGuarded: false }), NOW).text, /^▱▱▱▱▱ не греет · остыл/)
  assert.match(describe(view({ expiresAt: 0, isGuarded: false, usage: null }), NOW).text, /кэша пока нет/)
  assert.equal(linkOf(view(), NOW + 149_000), 'ok')
  assert.equal(linkOf(view(), NOW + 151_000), 'asleep')
  assert.equal(linkOf(view(), NOW + 43 * MIN), 'lost')
  assert.match(LINK_TEXT.none, /обновите его до 1\.8\.0/)
  assert.equal(linkOf(view({ v: 2 }), NOW), 'old')
  assert.equal(linkOf(undefined, NOW), 'none')
})

test('спящий чат никогда не греет, но кэш у него ещё жив', () => {
  const later = NOW + 10 * MIN
  const asleep = describe(view(), later)
  assert.equal(asleep.text, 'чат спит · кэш до 12:42')
  assert.equal(asleep.tone, 'warning')
  assert.equal(describe(view({ isGuarded: false }), later).tone, 'neutral')
  assert.match(asleep.tooltip, /Орка остановила чат.*Stop idle agents after.*Never.*Compact idle Claude chats/)
  assert.ok(asleep.tooltip.length <= 210, String(asleep.tooltip.length))
  assert.equal(describe(view(), NOW + 43 * MIN).text, 'Кэш: нет связи')
})

test('при остывшем кэше «греет» не пишется, хотя мод ещё на посту', () => {
  const cold = describe(view({ expiresAt: NOW }), NOW)
  assert.match(cold.text, /^▱▱▱▱▱ не греет · остыл/)
  assert.match(cold.tooltip, /сейчас не греет/)
  assert.equal(cold.tone, 'neutral')
})

test('проценты в сумме дают 100', () => {
  for (const usage of [{ read: 1, written: 1, fresh: 1 }, { read: 0, written: 995, fresh: 5 }, { read: 999_999, written: 1, fresh: 1 }]) {
    const { read, written, fresh } = percents(usage)
    assert.equal(read + written + fresh, 100)
    assert.ok(read >= 0 && written >= 0 && fresh >= 0)
  }
  assert.equal(percents(null), null)
  assert.equal(span(61 * MIN), '1 ч 1 мин')
})

const chat = (orcaSessionId, change) => ({ kind: 'chat', agent: 'claude', orcaSessionId, worktreeId: 'w', title: orcaSessionId, updatedAt: 1, ...change })

test('чат находится по номеру Орки, терминал — по сессии Claude', () => {
  const store = { 'orca-view:before': view({ chat: 'a', at: NOW - MIN }), 'orca-view:after': view({ chat: 'a' }), 'orca-view:t': view({ chat: '' }), prefs: {} }
  const chats = [chat('a'), chat('b', { updatedAt: 2 }), chat('c', { worktreeId: 'x' }), chat('d', { agent: 'codex' }), chat(null, { kind: 'terminal' })]
  const terminals = [{ agent: 'claude', sessionId: null }, { agent: 'claude', sessionId: 't' }, { agent: 'claude', sessionId: 't' }, { agent: 'claude', sessionId: 'after' }, { agent: 'codex', sessionId: 'z' }]
  const rows = chatsOf('w', chats, terminals, store)
  assert.deepEqual(rows.map(row => [row.chatId, row.sessionId, !!row.view]), [['b', '', false], ['a', 'after', true], ['t', 't', true]])
  assert.deepEqual(rows.map(row => row.isTerminal), [false, false, true])
  assert.deepEqual(chatsOf('w', [], [], null), [])
})

test('выбирается закреплённый чат, иначе тот, что на связи', () => {
  const rows = chatsOf('w', [chat('dead', { updatedAt: 9 }), chat('live')], [], { 'orca-view:s': view({ chat: 'live' }) })
  assert.equal(pickChat(rows, undefined, undefined, NOW).selected.chatId, 'live')
  assert.equal(pickChat(rows, 'dead', undefined, NOW).selected.chatId, 'dead')
  assert.equal(pickChat(rows, 'gone', undefined, NOW).chats.length, 2)
  assert.equal(pickChat([], undefined, undefined, NOW).selected, null)
})

test('показанный чат держится, пока другой не активнее его больше чем на минуту', () => {
  const store = { 'orca-view:a': view({ chat: 'a' }), 'orca-view:t': view({ chat: '' }) }
  const at = terminalAt => chatsOf('w', [chat('a', { updatedAt: NOW })], [{ agent: 'claude', sessionId: 't', stateStartedAt: terminalAt }], store)
  const shownOf = (terminalAt, shown, now = NOW) => pickChat(at(terminalAt), undefined, shown, now).selected.chatId
  assert.equal(shownOf(NOW + MIN, 'a'), 'a')
  assert.equal(shownOf(NOW + MIN + 1, 'a'), 't')
  assert.equal(shownOf(NOW + 1, undefined), 't')
  store['orca-view:a'].at = NOW - 10 * MIN
  assert.equal(shownOf(NOW + 1, 'a'), 't')
})

test('знак и срок метки берутся по всем чатам области', () => {
  const cold = view({ expiresAt: NOW - 1 })
  const idle = view({ isGuarded: false, expiresAt: NOW + 50 * MIN })
  const asleep = view({ at: NOW - 10 * MIN, expiresAt: NOW + 55 * MIN })
  const name = views => { const mark = markOf(views, NOW); return mark && mark.head + 'Demo' + mark.tail }
  assert.equal(name([idle, view({ expiresAt: NOW + 45 * MIN }), view(), asleep]), '🟢 Demo · до 12:42')
  assert.equal(name([idle, cold]), '🟡 Demo · до 12:50')
  assert.equal(name([idle, asleep]), '🟡 Demo · до 12:55')
  assert.equal(name([asleep]), '🟡 Demo · до 12:55')
  assert.equal(name([cold]), '⚪ Demo')
  assert.equal(name([view({ at: NOW - 10 * MIN, expiresAt: NOW - 1 })]), null)
  assert.equal(name([view({ v: 2 }), null]), null)
  assert.equal(name([]), null)
})

test('снимается только своя метка', () => {
  const mark = markOf([view()], NOW)
  assert.equal(unmarked('🟢 Demo · до 12:42', mark), 'Demo')
  for (const own of ['Demo', '🟢 Demo', 'Demo · до 12:42', '🟢 Demo · до 12:43', '🟡 Demo · до 12:42', '🟢  · до 12:42'.replace('  ', ' ')]) assert.equal(unmarked(own, mark), null, own)
  assert.equal(unmarked('⚪ Demo', { head: '⚪ ', tail: '' }), 'Demo')
})

test('имя чата в строке короткое, составные знаки не режутся', () => {
  assert.equal(shortName('Ответь одним словом: пинг'), 'Ответь одним…')
  assert.equal(shortName('  Ровно\n14 знак '), 'Ровно 14 знак')
  assert.equal(shortName('12345678901234'), '12345678901234')
  assert.equal(shortName('123456789012345'), '1234567890123…')
  assert.equal(shortName('👍🏽'.repeat(20)), '👍🏽'.repeat(7) + '…')
  assert.equal(shortName('👨‍👩‍👧‍👦'.repeat(5)), '👨‍👩‍👧‍👦'.repeat(2) + '…')
  for (const empty of [null, undefined, '', ' \n']) assert.equal(shortName(empty), '')
})

test('имя стоит перед любым состоянием, вся строка не длиннее 64', () => {
  const all = { ...prefs, shares: ['read', 'written', 'fresh'] }
  assert.equal(describe(view(), NOW, 'Чат').text, '«Чат» ▰▰▰▰▱ греет · 42 мин · Авто · кэш 96%')
  assert.equal(describe(view({ at: NOW - 5 * MIN }), NOW, 'Чат').text, '«Чат» чат спит · кэш до 12:42')
  assert.equal(describe(view({ at: 0, expiresAt: 0 }), NOW, 'Чат').text, '«Чат» Кэш: нет связи')
  assert.equal(describe(null, NOW, 'Чат').text, '«Чат» Кэш: нет данных')
  for (const change of [{ prefs: all }, { at: NOW - 5 * MIN }, { at: 0, expiresAt: 0 }]) assert.ok(describe(view(change), NOW, '👍🏽'.repeat(20)).text.length <= 64)
})

test('по-английски ни в строке, ни в метке нет русских слов', t => {
  speak('en')
  t.after(() => speak('ru'))
  const chat = view({ alerts: [] })
  assert.equal(describe(chat, NOW).text, '▰▰▰▰▱ warming · 42 min · Auto · cache 96%')
  assert.equal(markOf([chat], NOW).tail, ` · until 12:42`)
  assert.equal(span(83 * MIN), '1 h 23 min')
  for (const change of [{}, { isGuarded: false }, { expiresAt: 0 }, { expiresAt: NOW - 1 }, { at: NOW - 60 * MIN }, { at: NOW - 60 * MIN, expiresAt: NOW - 1 }, { v: 2 }]) {
    for (const mode of ['off', 'auto', 'timer', 'open']) {
      const { text, tooltip } = describe(view({ mode, prefs: { ...chat.prefs, shares: ['read', 'written', 'fresh'] }, ...change }), NOW, 'Name')
      assert.doesNotMatch(text + tooltip, /[А-Яа-яЁё]/)
    }
  }
  assert.doesNotMatch(describe(null, NOW).tooltip, /[А-Яа-яЁё]/)
})
