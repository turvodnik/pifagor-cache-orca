// What the status bar and the panel say about a chat, in the language `speak` was last told.
import { say } from './lang.mjs'

export const VIEW_VERSION = 1
export const VIEW_PREFIX = 'orca-view:'
// The mod renews an unchanged view every minute.
export const STALE_MS = 150_000
const KEEP_MS = 60_000
const TEXT_LIMIT = 64
const CELLS = 5
const NAME_SIGNS = 14
// One emoji can take a dozen units, and the bar's text is limited in units.
const NAME_UNITS = 30
const signsOf = new Intl.Segmenter('ru')

export const MODE_NAMES = {
  get off() { return say('Выкл', 'Off') },
  get auto() { return say('Авто', 'Auto') },
  get timer() { return say('На время', 'Timer') },
  get open() { return say('Без срока', 'No limit') }
}
// Оба знака пары должны быть из одного шрифта: ▰ и ▱ на macOS из разных, и пустые стояли выше и были крупнее.
const GLYPHS = { blocks: ['■', '□'], line: ['━', '─'], dots: ['●', '○'] }
const SHARE_NAMES = {
  get read() { return say('кэш', 'cache') },
  get written() { return say('новое', 'new') },
  get fresh() { return say('мимо', 'uncached') }
}

export function span(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  if (minutes < 60) return say(`${minutes} мин`, `${minutes} min`)
  const rest = minutes % 60
  const hours = Math.floor(minutes / 60)
  return say(`${hours} ч${rest ? ` ${rest} мин` : ''}`, `${hours} h${rest ? ` ${rest} min` : ''}`)
}

export function clock(ms) {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function tokens(count) {
  const n = Math.abs(count)
  const text = n >= 1_000_000 ? say(`${(n / 1_000_000).toFixed(1).replace('.', ',')} млн`, `${(n / 1_000_000).toFixed(1)}M`) : n >= 1_000 ? say(`${Math.round(n / 1_000)} тыс.`, `${Math.round(n / 1_000)}k`) : String(Math.round(n))
  return count < 0 ? `-${text}` : text
}

/** The three parts of the last request in percent; they always add up to 100. */
export function percents(usage) {
  const total = usage ? usage.read + usage.written + usage.fresh : 0
  if (!total) return null
  const fresh = Math.round((usage.fresh / total) * 100)
  const written = Math.min(100 - fresh, Math.round((usage.written / total) * 100))
  return { read: 100 - written - fresh, written, fresh }
}

/** The mod leaves `isGuarded` on after the cache has gone cold; there is nothing to keep warm then. */
export const isWarming = (view, now) => view.isGuarded && view.expiresAt > now

/** 'ok', 'none' (the mod does not know this chat), 'old' (another version of the mod), 'asleep' (silent, but the cache still lives) or 'lost'. */
export function linkOf(view, now) {
  if (!view) return 'none'
  if (view.v !== VIEW_VERSION) return 'old'
  if (now - view.at <= STALE_MS) return 'ok'
  return view.expiresAt > now ? 'asleep' : 'lost'
}

export const LINK_TEXT = {
  get none() { return say('Нет данных о чате. Установите мод «Пифагор Кэш Вармер» или обновите его до 1.8.0. Затем откройте новый чат или наберите в этом /reload-plugins.', 'No data about this chat. Install the Pifagor Cache Warmer mod or update it to 1.8.0. Then open a new chat, or type /reload-plugins in this one.') },
  get old() { return say('Версии мода и плагина не подходят друг другу. Обновите оба.', 'The mod and the plugin are of versions that do not fit each other. Update both.') },
  get asleep() { return say('Орка остановила чат, прогрев остановился вместе с ним. Напишите в чат, чтобы продолжить. В настройках чатов Орки поставьте «Stop idle agents after» на «Never» и выключите «Compact idle Claude chats».', 'Orca stopped the chat, and keep-warm stopped with it. Write in the chat to go on. In the chat settings of Orca set "Stop idle agents after" to "Never" and turn "Compact idle Claude chats" off.') },
  get lost() { return say('Нет связи с чатом: мод давно не обновлял данные. Чат закрыт или спит.', 'No contact with the chat: the mod has not updated its data for a while. The chat is closed or asleep.') }
}

/** A chat's name for the bar, cut between whole signs; empty for a chat without one. */
export function shortName(title) {
  const signs = Array.from(signsOf.segment((title ?? '').trim().replace(/\s+/g, ' ')), part => part.segment)
  const full = signs.join('')
  if (signs.length <= NAME_SIGNS && full.length <= NAME_UNITS) return full
  let name = ''
  for (const sign of signs.slice(0, NAME_SIGNS - 1)) {
    if (name.length + sign.length >= NAME_UNITS) break
    name += sign
  }
  return name && `${name.trimEnd()}…`
}

function toneOf(palette, share, guarded) {
  if (palette === 'calm') return guarded && share > 0 ? 'success' : 'neutral'
  if (share <= 0) return 'neutral'
  if (palette === 'heat') return share > 0.2 || guarded ? 'warning' : 'accent'
  if (guarded) return 'success'
  return share > 0.5 ? 'neutral' : share > 0.2 ? 'warning' : 'danger'
}

/** Everything drawn about one session, worked out for this moment. A title goes before the bar's text. */
export function describe(view, now, title = '') {
  const link = linkOf(view, now)
  const name = shortName(title)
  const prefix = name && say(`«${name}» `, `"${name}" `)
  if (link === 'asleep') return { link, text: prefix + say(`чат спит · кэш до ${clock(view.expiresAt)}`, `chat asleep · cache until ${clock(view.expiresAt)}`), tone: view.isGuarded ? 'warning' : 'neutral', tooltip: LINK_TEXT.asleep, until: clock(view.expiresAt) }
  if (link !== 'ok') return { link, text: prefix + (link === 'none' ? say('Кэш: нет данных', 'Cache: no data') : say('Кэш: нет связи', 'Cache: no contact')), tone: link === 'none' ? 'neutral' : 'warning', tooltip: LINK_TEXT[link] }
  const { prefs } = view
  const warming = isWarming(view, now)
  const life = view.ttl?.ms ?? 3_600_000
  const left = view.expiresAt - now
  const share = view.expiresAt > 0 ? Math.min(1, Math.max(0, left / life)) : 0
  const mode = MODE_NAMES[view.mode]
  const parts = percents(view.usage)
  const main = view.expiresAt === 0 ? say('кэша пока нет', 'no cache yet') : left > 0 ? span(left) : say('остыл', 'cold')
  const [full, empty] = GLYPHS[prefs.design] ?? []
  const filled = share > 0 ? Math.max(1, Math.ceil(share * CELLS)) : 0
  const scale = full ? `${full.repeat(filled)}${empty.repeat(CELLS - filled)} ` : ''
  // The state itself always shows; time, mode and percent follow the person's "Look" settings.
  const pieces = [
    warming ? say('греет', 'warming') : say('не греет', 'not warming'),
    ...(prefs.time || left <= 0 ? [main] : []),
    ...(prefs.details ? [mode] : []),
    ...(parts ? prefs.shares.map(id => `${SHARE_NAMES[id]} ${parts[id]}%`) : [])
  ]
  let text = prefix + scale + pieces[0]
  for (const piece of pieces.slice(1)) if (text.length + 3 + piece.length <= TEXT_LIMIT) text += ` · ${piece}`
  const next = view.nextPingAt > now ? say(`Следующий пинг в ${clock(view.nextPingAt)}.`, `Next ping at ${clock(view.nextPingAt)}.`) : ''
  const tooltip = [say(`Прогрев: ${mode}, ${warming ? 'греет' : 'сейчас не греет'}. Кэш: ${main}.`, `Keep-warm: ${mode}, ${warming ? 'warming' : 'not warming now'}. Cache: ${main}.`), next, ...view.alerts].filter(Boolean).join(' ').slice(0, 256)
  return { link, text, tone: view.alerts.length && !warming && share > 0 ? 'warning' : toneOf(prefs.palette, share, warming), tooltip, main, share, percents: parts, next: view.nextPingAt > now ? clock(view.nextPingAt) : '', until: left > 0 && view.expiresAt ? clock(view.expiresAt) : '' }
}

/**
 * The Claude chats of one workspace with what the mod says about each. Orca knows a chat by its own
 * number, which /clear keeps, and the mod's view carries that number; a terminal goes by Claude's session.
 */
export function chatsOf(workspaceId, chats, terminals, store) {
  const newest = new Map()
  for (const [key, view] of Object.entries(store ?? {})) {
    if (!key.startsWith(VIEW_PREFIX) || !view?.chat || view.at <= (newest.get(view.chat)?.view.at ?? -1)) continue
    newest.set(view.chat, { sessionId: key.slice(VIEW_PREFIX.length), view })
  }
  const rows = chats
    .filter(chat => chat.kind === 'chat' && chat.agent === 'claude' && chat.orcaSessionId && chat.worktreeId === workspaceId)
    .map(chat => ({ chatId: chat.orcaSessionId, title: chat.title, activeAt: chat.updatedAt ?? 0, isTerminal: false, sessionId: '', view: null, ...newest.get(chat.orcaSessionId) }))
  for (const { agent, sessionId, title, stateStartedAt } of terminals) {
    if (agent !== 'claude' || !sessionId || rows.some(row => row.chatId === sessionId || row.sessionId === sessionId)) continue
    rows.push({ chatId: sessionId, title, activeAt: stateStartedAt ?? 0, isTerminal: true, sessionId, view: store?.[VIEW_PREFIX + sessionId] ?? null })
  }
  return rows.sort((a, b) => b.activeAt - a.activeAt)
}

/**
 * Orca does not tell a plugin which tab is open, so without a pick this is the latest chat the mod
 * answers for. The chat already shown stays while another is ahead by less than a minute.
 */
export function pickChat(rows, picked, shown, now) {
  const pinned = rows.find(row => row.chatId === picked)
  const linked = rows.filter(row => linkOf(row.view, now) === 'ok')
  const kept = linked.find(row => row.chatId === shown && linked[0].activeAt - row.activeAt <= KEEP_MS)
  return {
    isPinned: Boolean(pinned),
    selected: pinned ?? kept ?? linked[0] ?? rows[0] ?? null,
    chats: rows.map((row, index) => ({
      chatId: row.chatId,
      label: row.title || say('Чат', 'Chat') + ` ${index + 1}${row.view?.lastRequestAt ? `, ${say('ответ в', 'answered at')} ${clock(row.view.lastRequestAt)}` : ''}`
    }))
  }
}

/** What a workspace's name wears before and after it, from what the mod says about its chats; null for nothing. */
export function markOf(views, now) {
  const alive = views.filter(view => ['ok', 'asleep'].includes(linkOf(view, now)) && view.expiresAt > now)
  const warm = alive.filter(view => linkOf(view, now) === 'ok' && isWarming(view, now))
  const mark = (sign, until) => ({ head: `${sign} `, tail: say(` · до ${clock(until)}`, ` · until ${clock(until)}`) })
  if (warm.length) return mark('🟢', Math.min(...warm.map(view => view.expiresAt)))
  if (alive.length) return mark('🟡', Math.max(...alive.map(view => view.expiresAt)))
  return views.some(view => linkOf(view, now) === 'ok') ? { head: '⚪ ', tail: '' } : null
}

/** The name under exactly this mark, or null when the name does not wear it. */
export function unmarked(name, { head, tail }) {
  return name.length > head.length + tail.length && name.startsWith(head) && name.endsWith(tail) ? name.slice(head.length, name.length - tail.length) : null
}
