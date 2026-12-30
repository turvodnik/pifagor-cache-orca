// Which of the two languages the plugin speaks: the mod's own choice, else the computer's.
// Every text is a pair where it is used: `say('Выкл', 'Off')`.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const VIEW_PREFIX = 'orca-view:'
let current = 'en'

export const say = (ru, en) => (current === 'ru' ? ru : en)
export const speak = lang => { current = lang === 'ru' ? 'ru' : 'en' }
export const langNow = () => current

/** Russian for a name like "ru-RU" or "ru_RU.UTF-8", English for any other. */
export const langOf = name => (/^\s*ru(?![a-z])/i.test(name ?? '') ? 'ru' : 'en')

/**
 * What the mod speaks, out of its store: the language picked by hand, else the one its newest state was
 * written in. A mod before 1.8.0 knows no languages and speaks Russian. Null when the store cannot tell.
 */
export function langOfMod(store) {
  if (!store) return null
  const picked = store.prefs?.lang
  if (picked === 'ru' || picked === 'en') return picked
  if (store.prefs && picked === undefined) return 'ru'
  const views = Object.entries(store).filter(([key, view]) => key.startsWith(VIEW_PREFIX) && view?.at).map(([, view]) => view)
  if (!views.length) return null
  const newest = views.reduce((a, b) => (b.at > a.at ? b : a))
  return newest.lang === 'en' ? 'en' : 'ru'
}

/** The first of the languages chosen in macOS settings, else the environment's. */
export async function systemLang(env = process.env, run = promisify(execFile)) {
  try {
    const { stdout } = await run('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { timeout: 2_000, env: { HOME: env.HOME, PATH: '/usr/bin:/bin' } })
    const first = /([A-Za-z]{2,3}(?:[-_]\w+)*)/.exec(stdout)?.[1]
    if (first) return langOf(first)
  } catch { /* Not macOS: the environment is the next best. */ }
  return langOf(env.LC_ALL || env.LC_MESSAGES || env.LANG)
}
