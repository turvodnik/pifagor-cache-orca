import { defineCheck, hostError } from 'orca/testing'
import type { WarmerView } from './panel'

const at = Date.UTC(2026, 11, 30, 12, 0)
export const warm: WarmerView = {
  lang: 'ru',
  label: 'Учебный проект', chats: [{ chatId: 'a', label: 'Чат 1' }], selected: 'a', isPinned: false, isTerminal: false, problem: '', mark: false,
  drawn: { link: 'ok', text: '▰▰▰▰▱ греет · 42 мин · Авто · кэш 96%', tone: 'success', main: '42 мин', share: 0.7, percents: { read: 96, written: 3, fresh: 1 }, next: '12:34', until: '12:42' },
  view: {
    mode: 'auto', isOwnMode: false, isGuarded: true, canToggle: true, explain: ['Сам решает, греть или нет, пока вы отошли.'], alerts: [], contextTokens: 412_000, isNextVisible: false,
    pings: [{ at, isHit: true, read: 400_000 }], pingCount: 1,
    prefs: { lang: 'auto', design: 'blocks', palette: 'traffic', time: true, details: true, shares: ['read'], sideWidget: true, titleStyle: 'bars', leadMin: 8, timerHours: 3, smart: true, smartHours: 'workdays', smartPings: 2, smartMin: 200_000 },
    own: {}, totals: { since: at, pings: 4, spent: 160_000, returns: 2, saved: 1_500_000 }
  }
}
export const off: WarmerView = { ...warm, chats: [...warm.chats, { chatId: 'b', label: 'Чат 2' }],
  drawn: { ...warm.drawn, tone: 'warning', main: '12 мин', share: 0.2, next: '', percents: null },
  view: { ...warm.view!, mode: 'off', isOwnMode: true, isGuarded: false, alerts: ['Claude ждёт ваш ответ'], pings: [], pingCount: 0, own: { leadMin: 15, timerHours: 7 } } }
export const lost: WarmerView = { ...warm, view: null, mark: true, problem: 'Нет связи с чатом.', drawn: { link: 'lost', text: 'Кэш: нет связи', tone: 'warning' } }
export const asleep: WarmerView = { ...lost, problem: 'Орка остановила чат, прогрев остановился вместе с ним.', drawn: { link: 'asleep', text: 'чат спит · кэш до 12:42', tone: 'warning', until: '12:42' } }

export const english: WarmerView = { ...warm, lang: 'en', label: 'Demo', chats: [{ chatId: 'a', label: 'Chat 1' }],
  drawn: { ...warm.drawn, text: '▰▰▰▰▱ warming · 42 min · Auto · cache 96%', main: '42 min' },
  view: { ...warm.view!, explain: ['Decides by itself whether to keep warm while you are away.'] } }

export default defineCheck({
  english: { requests: { 'warmer.view': () => english } },
  warm: { requests: { 'warmer.view': () => warm } },
  off: { requests: { 'warmer.view': () => off } },
  lost: { requests: { 'warmer.view': () => lost } },
  asleep: { requests: { 'warmer.view': () => asleep } },
  empty: { requests: { 'warmer.view': () => ({ ...lost, chats: [], selected: '', mark: false }) } },
  error: { requests: { 'warmer.view': () => { throw hostError('unavailable') } } }
})
