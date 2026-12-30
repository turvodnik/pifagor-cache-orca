import {
  atom, read, set, plugin, type PanelContext, type Tone,
  Badge, Button, Callout, Card, Checkbox, Collapsible, EmptyState, Heading, IconButton, KeyValue,
  Progress, Row, Select, Separator, Spinner, Stack, Switch, Tab, Tabs, Text
} from 'orca'

type Mode = 'off' | 'auto' | 'timer' | 'open'
type Share = 'read' | 'written' | 'fresh'
type Lang = 'auto' | 'ru' | 'en'
type Prefs = {
  // Absent before the mod's 1.8.0, which spoke Russian only.
  lang?: Lang
  design: string; palette: string; time: boolean; details: boolean; shares: Share[]; sideWidget: boolean; titleStyle: string
  leadMin: number; timerHours: number; smart: boolean; smartHours: string; smartPings: number; smartMin: number
}
type Rule = 'leadMin' | 'smartHours' | 'smartPings' | 'smartMin'
type ChatView = {
  mode: Mode; isOwnMode: boolean; isGuarded: boolean; canToggle: boolean; explain: string[]; alerts: string[]
  contextTokens: number; isNextVisible: boolean
  pings: { at: number; isHit: boolean; read: number }[]; pingCount: number
  prefs: Prefs; own: Partial<Prefs>
  totals: { since: number; pings: number; spent: number; returns: number; saved: number }
}
export type WarmerView = {
  lang: 'ru' | 'en'
  label: string
  chats: { chatId: string; label: string }[]
  selected: string
  isPinned: boolean
  isTerminal: boolean
  problem: string
  drawn: { link: string; text: string; tone: Tone; main?: string; share?: number; percents?: Record<Share, number> | null; next?: string; until?: string }
  view: ChatView | null
  mark: boolean
}
type Order =
  | { kind: 'mode'; mode: Mode | 'common' }
  | { kind: 'hours'; hours: number }
  | { kind: 'own'; change: Record<string, string | number | null> }
  | { kind: 'prefs'; change: Record<string, string | number | boolean | string[]> }
  | { kind: 'apply' }

declare module 'orca' {
  interface PluginRequests {
    'warmer.view': { input: Record<string, never>; output: WarmerView }
    'warmer.pick': { input: { chatId: string }; output: WarmerView }
    'warmer.mark': { input: { on: boolean }; output: WarmerView }
    'warmer.order': { input: { chatId: string; order: Order }; output: WarmerView }
  }
}

const state = atom<WarmerView | null>(null)
const busy = atom(false)
const failure = atom('')
const tab = atom('chat')

// Every text is a pair, Russian and English; the worker says which one is in force.
const say = (ru: string, en: string) => (read(state)?.lang === 'ru' ? ru : en)

const modes = (): { id: Mode; name: string }[] => [
  { id: 'off', name: say('Выкл', 'Off') }, { id: 'auto', name: say('Авто', 'Auto') }, { id: 'timer', name: say('На время', 'Timer') }, { id: 'open', name: say('Без срока', 'No limit') }
]
const HOURS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24]
const AS_ALL = 'all'
const rules = (): { key: Rule; label: string; options: { value: string; label: string }[] }[] => [
  { key: 'leadMin', label: say('Пинг до остывания', 'Ping before it expires'), options: [5, 8, 10, 15, 20].map(n => ({ value: String(n), label: say(`за ${n} мин`, `${n} min`) })) },
  { key: 'smartMin', label: say('«Авто»: диалог от', 'Auto: conversation from'), options: [100, 200, 300, 500].map(n => ({ value: `${n}000`, label: say(`${n} тыс. токенов`, `${n}k tokens`) })) },
  { key: 'smartHours', label: say('«Авто»: когда вы ушли', 'Auto: when you left'), options: [
    { value: 'workdays', label: say('Будни с 8 до 20', 'Weekdays, 8 to 20') }, { value: 'days', label: say('Каждый день с 8 до 20', 'Every day, 8 to 20') }, { value: 'always', label: say('Круглосуточно', 'Around the clock') }
  ] },
  { key: 'smartPings', label: say('«Авто»: пингов за перерыв', 'Auto: pings per break'), options: [1, 2, 3, 4, 5, 6].map(n => ({ value: String(n), label: String(n) })) }
]
const designs = () => [{ value: 'blocks', label: say('Блоки ▰▰▱', 'Blocks ▰▰▱') }, { value: 'line', label: say('Полоса ━━─', 'Bar ━━─') }, { value: 'dots', label: say('Точки ●●○', 'Dots ●●○') }, { value: 'mini', label: say('Без шкалы', 'No scale') }]
const palettes = () => [{ value: 'traffic', label: say('Светофор', 'Traffic light') }, { value: 'heat', label: say('Тепло', 'Heat') }, { value: 'calm', label: say('Спокойная', 'Calm') }]
const shareNames = (): { id: Share; name: string }[] => [{ id: 'read', name: say('Из кэша', 'From cache') }, { id: 'written', name: say('Новое', 'New') }, { id: 'fresh', name: say('Мимо кэша', 'Uncached') }]

const ruleValue = (key: Rule, value: string) => (key === 'smartHours' ? value : Number(value))

function tokens(count: number) {
  const n = Math.abs(count)
  const text = n >= 1_000_000 ? say(`${(n / 1_000_000).toFixed(1).replace('.', ',')} млн`, `${(n / 1_000_000).toFixed(1)}M`) : n >= 1_000 ? say(`${Math.round(n / 1_000)} тыс.`, `${Math.round(n / 1_000)}k`) : String(Math.round(n))
  return count < 0 ? `-${text}` : text
}

function clock(ms: number) {
  return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

let version = 0
// A failed order stays on screen while the panel redraws itself.
let isOrderFailure = false

// The latest answer wins: a slow one must not bring back what the person has since left.
async function ask(request: () => Promise<WarmerView>, isChange: boolean) {
  const mine = ++version
  if (isChange) set(busy, true)
  try {
    const next = await request()
    if (mine === version) {
      set(state, next)
      if (isChange || !isOrderFailure) set(failure, '')
    }
  } catch (error) {
    if (mine === version || isChange) {
      isOrderFailure = isChange
      set(failure, error instanceof Error && error.message ? error.message : say('Орка не ответила.', 'Orca did not answer.'))
    }
  } finally {
    if (isChange) set(busy, false)
  }
}

const refresh = () => ask(() => plugin.request('warmer.view', {}), false)
const change = (request: () => Promise<WarmerView>) => (read(busy) ? undefined : ask(request, true))
const send = (chatId: string, order: Order) => change(() => plugin.request('warmer.order', { chatId, order }))

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('warmer.changed', () => { if (!read(busy)) void refresh() }))
  void refresh()
}

function Now({ seen, view }: { seen: WarmerView; view: ChatView }) {
  const { drawn } = seen
  const isBusy = read(busy)
  const parts = drawn.percents
  return <Card>
    <Stack gap="sm">
      <Row justify="between" align="center" wrap gap="xs">
        <Badge tone={view.isGuarded ? 'success' : 'neutral'}>{view.isGuarded ? say('Греет', 'Warming') : say('Не греет', 'Not warming')}</Badge>
        {view.canToggle && <Button size="sm" variant={view.mode === 'off' ? 'solid' : 'outline'} icon={view.mode === 'off' ? 'play' : 'stop'} disabled={isBusy}
          onPress={() => send(seen.selected, { kind: 'mode', mode: view.mode === 'off' ? 'auto' : 'off' })}>
          {view.mode === 'off' ? say('Включить', 'Turn on') : say('Выключить', 'Turn off')}
        </Button>}
      </Row>
      <Progress label={say(`Остаток кэша: ${drawn.main ?? ''}`, `Cache left: ${drawn.main ?? ''}`)} value={Math.round((drawn.share ?? 0) * 100)} />
      <KeyValue label={say('Состояние кэша', 'State of the cache')} items={[
        ...(drawn.until ? [{ label: say('Остынет в', 'Expires at'), value: drawn.until }] : []),
        { label: say('Следующий пинг', 'Next ping'), value: drawn.next ? drawn.next + (view.isNextVisible ? say(', будет виден в чате', ', will show in the chat') : '') : say('не запланирован', 'none planned') },
        { label: say('Размер диалога', 'Conversation'), value: view.contextTokens ? say(`${tokens(view.contextTokens)} токенов`, `${tokens(view.contextTokens)} tokens`) : say('пока неизвестен', 'not known yet') },
        ...(parts ? [{ label: say('Последний запрос', 'Last request'), value: say(`кэш ${parts.read}%, новое ${parts.written}%, мимо ${parts.fresh}%`, `cache ${parts.read}%, new ${parts.written}%, uncached ${parts.fresh}%`) }] : [])
      ]} />
      {view.alerts.map(alert => <Callout key={alert} tone="warning" icon="warning">{alert}</Callout>)}
    </Stack>
  </Card>
}

function ChatTab({ seen, view }: { seen: WarmerView; view: ChatView }) {
  const isBusy = read(busy)
  const id = seen.selected
  return <Stack gap="md">
    <Row wrap gap="xs">
      {modes().map(mode => <Button key={mode.id} size="sm" variant={view.mode === mode.id ? 'solid' : 'outline'} disabled={isBusy}
        onPress={() => send(id, { kind: 'mode', mode: mode.id })}>{mode.name}</Button>)}
    </Row>
    <Stack gap="xs">{view.explain.map(line => <Text key={line} size="sm" muted>{line}</Text>)}</Stack>
    <Row wrap gap="xs" align="center" justify="between">
      <Text size="sm">{view.isOwnMode ? say('Режим выбран для этого чата', 'Mode chosen for this chat') : say('Режим взят из общих настроек', 'Mode from the shared settings')}</Text>
      {view.isOwnMode && <Button size="sm" variant="ghost" disabled={isBusy} onPress={() => send(id, { kind: 'mode', mode: 'common' })}>{say('Как у всех', 'Use shared')}</Button>}
    </Row>
    <Select label={say('Греть на время', 'Keep warm for')} value={String(view.own.timerHours ?? view.prefs.timerHours)} disabled={isBusy}
      options={hourOptions(view.own.timerHours ?? view.prefs.timerHours)} onChange={value => send(id, { kind: 'hours', hours: Number(value) })} />
    <Text size="xs" muted>{say('Выбор времени сразу включает прогрев.', 'Picking a time switches keep-warm on at once.')}</Text>
    {!seen.isTerminal && <Stack gap="xs">
      <Text size="xs" muted>{say('Чтобы прогрев не прерывался, в настройках чатов Орки поставьте «Stop idle agents after» на «Never» и выключите «Compact idle Claude chats».', 'So that nothing interrupts it, in the chat settings of Orca set "Stop idle agents after" to "Never" and turn "Compact idle Claude chats" off.')}</Text>
      <Text size="xs" muted>{say('С телефона: напишите в чат /keepwarm, /keepwarm 3ч или /keepwarm выкл.', 'From a phone: type /keepwarm, /keepwarm 3h or /keepwarm off in the chat.')}</Text>
    </Stack>}
    <Separator />
    <Heading level={3}>{say('Правила этого чата', 'Rules of this chat')}</Heading>
    {rules().map(rule => {
      const shared = rule.options.find(option => option.value === String(view.prefs[rule.key]))?.label ?? ''
      const own = view.own[rule.key]
      return <Select key={rule.key} label={rule.label} disabled={isBusy} value={own === undefined ? AS_ALL : String(own)}
        options={[{ value: AS_ALL, label: say(`Как у всех: ${shared}`, `Shared: ${shared}`) }, ...rule.options]}
        onChange={value => send(id, { kind: 'own', change: { [rule.key]: value === AS_ALL ? null : ruleValue(rule.key, value) } })} />
    })}
    {view.pings.length > 0 && <Collapsible title={say(`Пинги подряд: ${view.pingCount}`, `Pings in a row: ${view.pingCount}`)}>
      <Stack gap="xs">
        {[...view.pings].reverse().map(ping => <Text key={ping.at} size="sm">
          {`${clock(ping.at)}: ${ping.isHit ? say(`прочитано ${tokens(ping.read)} из кэша`, `${tokens(ping.read)} read from cache`) : say('кэш уже остыл', 'cache was already cold')}`}
        </Text>)}
      </Stack>
    </Collapsible>}
  </Stack>
}

function hourOptions(hours: number) {
  return [...new Set([...HOURS, hours])].sort((a, b) => a - b).map(n => ({ value: String(n), label: say(`${n} ч`, `${n} h`) }))
}

function AllTab({ seen, view }: { seen: WarmerView; view: ChatView }) {
  const isBusy = read(busy)
  const { prefs, totals } = view
  const setPref = (key: string, value: string | number | boolean) => send(seen.selected, { kind: 'prefs', change: { [key]: value } })
  return <Stack gap="md">
    <Text size="sm" muted>{say('Действует во всех чатах на этом компьютере, где не выбрано своё.', 'In force in every chat on this computer that has no choice of its own.')}</Text>
    <Row wrap gap="xs">
      <Button size="sm" variant={prefs.smart ? 'outline' : 'solid'} disabled={isBusy} onPress={() => setPref('smart', false)}>{say('Выкл', 'Off')}</Button>
      <Button size="sm" variant={prefs.smart ? 'solid' : 'outline'} disabled={isBusy} onPress={() => setPref('smart', true)}>{say('Авто', 'Auto')}</Button>
    </Row>
    {rules().map(rule => <Select key={rule.key} label={rule.label} disabled={isBusy} value={String(prefs[rule.key])} options={rule.options}
      onChange={value => setPref(rule.key, ruleValue(rule.key, value))} />)}
    <Select label={say('Обычный срок для «На время»', 'Usual time for Timer')} disabled={isBusy} value={String(prefs.timerHours)} options={hourOptions(prefs.timerHours)}
      onChange={value => setPref('timerHours', Number(value))} />
    <Button size="sm" variant="outline" disabled={isBusy} onPress={() => send(seen.selected, { kind: 'apply' })}>{say('Применить ко всем чатам сейчас', 'Apply to every chat now')}</Button>
    <Text size="xs" muted>{say('Сбросит то, что выбрано в отдельных чатах, вместе с таймерами.', 'Clears what was chosen in single chats, timers included.')}</Text>
    <Separator />
    <Heading level={3}>{say('Выгода', 'Savings')}</Heading>
    <KeyValue label={say('Выгода прогрева', 'What keep-warm saved')} items={[
      { label: say('Пинги', 'Pings'), value: say(`${totals.pings}, потрачено ${tokens(totals.spent)}`, `${totals.pings}, ${tokens(totals.spent)} spent`) },
      { label: say('Возвраты в тёплый кэш', 'Returns to a warm cache'), value: say(`${totals.returns}, сбережено ${tokens(totals.saved)}`, `${totals.returns}, ${tokens(totals.saved)} saved`) },
      { label: say('Баланс', 'Balance'), value: tokens(totals.saved - totals.spent), tone: totals.saved >= totals.spent ? 'success' : 'warning' }
    ]} />
    <Text size="xs" muted>{say('В токенах с учётом цены чтения и записи. Это оценка мода.', "In tokens, weighted by the price of reading and writing. The mod's estimate.")}</Text>
  </Stack>
}

function LookTab({ seen, view }: { seen: WarmerView; view: ChatView }) {
  const isBusy = read(busy)
  const { prefs } = view
  const setPref = (change: Record<string, string | boolean | string[]>) => send(seen.selected, { kind: 'prefs', change })
  return <Stack gap="md">
    <Text size="sm" muted>{say('Общий вид для Орки, терминала и приложения Claude.', 'One look for Orca, the terminal and the Claude app.')}</Text>
    {prefs.lang && <Select label={say('Язык', 'Language')} value={prefs.lang} disabled={isBusy} onChange={lang => setPref({ lang })}
      options={[{ value: 'auto', label: say('Как в системе', 'Same as system') }, { value: 'ru', label: 'Русский' }, { value: 'en', label: 'English' }]} />}
    <Select label={say('Шкала', 'Scale')} value={prefs.design} options={designs()} disabled={isBusy} onChange={design => setPref({ design })} />
    <Select label={say('Цвета', 'Colours')} value={prefs.palette} options={palettes()} disabled={isBusy} onChange={palette => setPref({ palette })} />
    <Heading level={3}>{say('Что писать в строке', 'What the line says')}</Heading>
    <Checkbox label={say('Время до остывания', 'Time left')} checked={prefs.time} disabled={isBusy} onChange={time => setPref({ time })} />
    <Checkbox label={say('Режим и пояснения', 'Mode and details')} checked={prefs.details} disabled={isBusy} onChange={details => setPref({ details })} />
    {shareNames().map(share => <Checkbox key={share.id} label={say(`Проценты: ${share.name.toLowerCase()}`, `Percent: ${share.name.toLowerCase()}`)} checked={prefs.shares.includes(share.id)} disabled={isBusy}
      onChange={isOn => setPref({ shares: isOn ? [...prefs.shares, share.id] : prefs.shares.filter(id => id !== share.id) })} />)}
    <Separator />
    <MarkSwitch isOn={seen.mark} />
  </Stack>
}

function MarkSwitch({ isOn }: { isOn: boolean }) {
  return <Stack gap="xs">
    <Switch label={say('Метка у проекта в списке слева', 'Mark on the project in the sidebar')} checked={isOn} disabled={read(busy)} onChange={next => change(() => plugin.request('warmer.mark', { on: next }))} />
    <Text size="xs" muted>{say('🟢 греет, 🟡 не греет, но кэш ещё жив, ⚪ остыл. Рядом время, когда кэш остынет. Метка меняет название рабочей области, поэтому видна и под чатом, и в телефоне.', '🟢 warming, 🟡 not warming but the cache is still alive, ⚪ cold. Next to it, when the cache expires. The mark is part of the workspace name, so it shows under the chat and on the phone too.')}</Text>
  </Stack>
}

const LATEST = 'latest'

export default function Panel() {
  const seen = read(state)
  const error = read(failure)
  return <Stack gap="md">
    <Row justify="between" align="center">
      <Heading level={1}>{say('Пифагор Кэш', 'Pifagor Cache')}</Heading>
      <IconButton size="sm" variant="ghost" icon="refresh" label={say('Обновить', 'Refresh')} disabled={read(busy)} onPress={() => { isOrderFailure = false; void refresh() }} />
    </Row>
    {error && <Callout title={say('Не получилось', 'That did not work')} tone="danger" icon="error">{error}</Callout>}
    {!seen && !error && <Spinner label={say('Загрузка', 'Loading')} />}
    {seen && seen.chats.length > 1 && <Select label={say('Чат', 'Chat')} value={seen.isPinned ? seen.selected : LATEST} disabled={read(busy)}
      options={[{ value: LATEST, label: say(`Последний активный: ${seen.chats.find(item => item.chatId === seen.selected)?.label ?? ''}`, `Latest active: ${seen.chats.find(item => item.chatId === seen.selected)?.label ?? ''}`) }, ...seen.chats.map(item => ({ value: item.chatId, label: item.label }))]}
      onChange={value => change(() => plugin.request('warmer.pick', { chatId: value === LATEST ? '' : value }))} />}
    {seen && !seen.view && <Stack gap="md">
      <EmptyState title={seen.drawn.link === 'asleep' ? say('Чат спит', 'The chat is asleep') : say('Прогрев не виден', 'Keep-warm is not visible')} description={seen.drawn.until ? `${say('Кэш остынет в', 'The cache expires at')} ${seen.drawn.until}. ${seen.problem}` : seen.problem} icon="activity" />
      {seen.mark && <MarkSwitch isOn />}
    </Stack>}
    {seen?.view && <Stack gap="md">
      <Now seen={seen} view={seen.view} />
      {read(busy) && <Spinner label={say('Чат применяет настройку, до 3 секунд', 'The chat is applying it, up to 3 seconds')} />}
      <Tabs label={say('Настройки', 'Settings')} value={read(tab)} onChange={value => set(tab, value)}>
        <Tab value="chat" label={say('Этот чат', 'This chat')}><ChatTab seen={seen} view={seen.view} /></Tab>
        <Tab value="all" label={say('Все чаты', 'All chats')}><AllTab seen={seen} view={seen.view} /></Tab>
        <Tab value="look" label={say('Вид', 'Look')}><LookTab seen={seen} view={seen.view} /></Tab>
      </Tabs>
    </Stack>}
  </Stack>
}
