import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostError, mockHost, mount } from 'orca/testing'
import * as panel from '../src/panel'
import { asleep, english, off, warm } from '../src/panel.check'

async function open(first = warm) {
  const orders: unknown[] = []
  const seen = { now: first }
  const host = mockHost({ requests: {
    'warmer.view': () => seen.now,
    'warmer.pick': input => { orders.push(input); return seen.now },
    'warmer.mark': input => { orders.push(input); return { ...seen.now, mark: input.on } },
    'warmer.order': input => { orders.push(input.order); return seen.now }
  } })
  return { ui: await mount(panel, { host }), orders, seen }
}
const clean = (ui: Awaited<ReturnType<typeof open>>['ui']) => assert.deepEqual([ui.errors, ui.warnings, ui.refusals], [[], [], []])

test('этот чат: режим, срок и свои правила', async () => {
  const { ui, orders } = await open(off)
  await ui.press({ type: 'Button', text: 'Включить' })
  await ui.press({ type: 'Button', text: 'Без срока' })
  await ui.press({ type: 'Button', text: 'Как у всех' })
  await ui.select({ label: 'Греть на время' }, '5')
  assert.equal(ui.valueOf({ label: 'Греть на время' }), '7')
  assert.equal(ui.valueOf({ label: 'Пинг до остывания' }), '15')
  await ui.select({ label: 'Пинг до остывания' }, 'all')
  await ui.select({ label: '«Авто»: когда вы ушли' }, 'always')
  assert.deepEqual(orders, [
    { kind: 'mode', mode: 'auto' }, { kind: 'mode', mode: 'open' }, { kind: 'mode', mode: 'common' }, { kind: 'hours', hours: 5 },
    { kind: 'own', change: { leadMin: null } }, { kind: 'own', change: { smartHours: 'always' } }
  ])
  clean(ui)
})

test('все чаты и вид: общие настройки и метка', async () => {
  const { ui, orders } = await open()
  await ui.select({ type: 'Tabs' }, 'all')
  await ui.press({ type: 'Button', text: 'Выкл' })
  await ui.select({ label: '«Авто»: диалог от' }, '500000')
  await ui.press({ type: 'Button', text: 'Применить ко всем чатам сейчас' })
  await ui.select({ type: 'Tabs' }, 'look')
  await ui.toggle({ label: 'Проценты: новое' })
  await ui.toggle({ label: 'Проценты: из кэша' })
  await ui.toggle({ label: 'Метка у проекта в списке слева' })
  assert.deepEqual(orders, [
    { kind: 'prefs', change: { smart: false } }, { kind: 'prefs', change: { smartMin: 500_000 } }, { kind: 'apply' },
    { kind: 'prefs', change: { shares: ['read', 'written'] } }, { kind: 'prefs', change: { shares: [] } }, { on: true }
  ])
  clean(ui)
})

test('панель перечитывает данные по сигналу и показывает ошибку команды', async () => {
  const { ui, seen, orders } = await open()
  assert.ok(ui.find({ text: 'Греет' }))
  seen.now = off
  await ui.post('warmer.changed', {})
  await ui.settled()
  assert.ok(ui.find({ text: 'Не греет' }))
  assert.equal(ui.valueOf({ label: 'Чат' }), 'latest')
  await ui.select({ label: 'Чат' }, 'b')
  await ui.select({ label: 'Чат' }, 'a')
  assert.deepEqual(orders, [{ chatId: 'b' }, { chatId: 'a' }])
  const host = mockHost({ requests: { 'warmer.view': () => warm, 'warmer.order': () => { throw hostError('timeout', 'Чат не подтвердил изменение.') } } })
  const broken = await mount(panel, { host })
  await broken.press({ type: 'Button', text: 'Выключить' })
  assert.ok(broken.find({ text: /Чат не подтвердил/ }))
  assert.equal(broken.find({ type: 'Button', text: 'Выключить' })?.disabled, false)
})

test('ошибка команды остаётся на экране, когда панель перечитывает данные', async () => {
  const host = mockHost({ requests: { 'warmer.view': () => warm, 'warmer.order': () => { throw hostError('action_failed', 'Срок не подходит.') } } })
  const ui = await mount(panel, { host })
  await ui.press({ type: 'Button', text: 'Выключить' })
  await ui.post('warmer.changed', {})
  await ui.settled()
  assert.ok(ui.find({ text: /Срок не подходит/ }))
  await ui.press({ type: 'IconButton' })
  assert.equal(ui.find({ text: /Срок не подходит/ }), null)
})

test('подсказки: спящий чат, настройки Орки и телефон — только у чатов', async () => {
  const chat = await open()
  assert.ok(chat.ui.find({ text: /Stop idle agents after.*Never.*Compact idle Claude chats/ }))
  assert.ok(chat.ui.find({ text: /С телефона.*\/keepwarm 3ч/ }))
  const terminal = await open({ ...warm, isTerminal: true })
  assert.equal(terminal.ui.find({ text: /Stop idle agents after/ }), null)
  assert.equal(terminal.ui.find({ text: /С телефона/ }), null)
  const sleeping = await open(asleep)
  assert.ok(sleeping.ui.find({ type: 'EmptyState' }))
  assert.ok(sleeping.ui.find({ text: /Чат спит/ }))
  assert.ok(sleeping.ui.find({ text: /Кэш остынет в 12:42/ }))
  clean(chat.ui)
  clean(sleeping.ui)
})

test('английская панель не содержит русских слов, язык выбирается на вкладке «Вид»', async () => {
  const { ui, orders } = await open(english)
  for (const tab of ['chat', 'all', 'look']) {
    await ui.select({ type: 'Tabs' }, tab)
    // «Русский» is the name of the language in the language itself.
    assert.equal(ui.find({ text: /[А-Яа-яЁё]/ }), null)
  }
  assert.ok(ui.find({ text: 'Warming' }))
  await ui.select({ label: 'Language' }, 'ru')
  assert.deepEqual(orders, [{ kind: 'prefs', change: { lang: 'ru' } }])
  clean(ui)
})
