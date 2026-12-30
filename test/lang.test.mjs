import assert from 'node:assert/strict'
import { test } from 'node:test'
import { langOf, langOfMod, systemLang } from '../src/lang.mjs'

test('русский только для русского', () => {
  for (const name of ['ru', 'ru-RU', 'ru_RU.UTF-8']) assert.equal(langOf(name), 'ru')
  for (const name of ['', undefined, 'en-US', 'es-ES', 'uk-UA', 'rup']) assert.equal(langOf(name), 'en')
})

test('язык системы: первый в списке macOS, иначе из окружения', async () => {
  const mac = list => async () => ({ stdout: `(\n${list.map(name => `    "${name}"`).join(',\n')}\n)\n` })
  const none = async () => { throw new Error('ENOENT') }
  assert.equal(await systemLang({ LANG: 'en_US.UTF-8' }, mac(['ru-RU', 'en-US'])), 'ru')
  assert.equal(await systemLang({ LANG: 'ru_RU.UTF-8' }, mac(['en-GB', 'ru-RU'])), 'en')
  assert.equal(await systemLang({ LANG: 'ru_RU.UTF-8' }, none), 'ru')
  assert.equal(await systemLang({}, none), 'en')
})

test('язык мода: выбор человека, затем последнее состояние, старый мод говорит по-русски', () => {
  const at = (lang, time) => ({ at: time, ...(lang && { lang }) })
  assert.equal(langOfMod(null), null)
  assert.equal(langOfMod({}), null)
  assert.equal(langOfMod({ prefs: { lang: 'en' }, 'orca-view:a': at('ru', 1) }), 'en')
  assert.equal(langOfMod({ prefs: { design: 'blocks' }, 'orca-view:a': at(null, 1) }), 'ru')
  assert.equal(langOfMod({ prefs: { lang: 'auto' } }), null)
  assert.equal(langOfMod({ prefs: { lang: 'auto' }, 'orca-view:a': at('ru', 1), 'orca-view:b': at('en', 2) }), 'en')
  assert.equal(langOfMod({ 'orca-view:a': at(null, 1) }), 'ru')
})
