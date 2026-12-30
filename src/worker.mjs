import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { langNow, langOfMod, say, speak, systemLang } from './lang.mjs'
import { readStore, sendOrder, storeFolder } from './store.mjs'
import { chatsOf, describe, LINK_TEXT, isWarming, linkOf, markOf, pickChat, unmarked, VIEW_PREFIX } from './view.mjs'

const ORCA = '/Applications/Orca.app/Contents/Resources/bin/orca'
const ID = 'pf-orca-cache-warmer'
const CHECK_MS = 3_000
const MARK_MS = 30_000
// The list of chats is asked for after an event, and now and then for what no event told.
const CHATS_MS = 30_000
const CHATS_REST_MS = 2_000
// After a gap this long the computer was asleep. The mod renews its word once a minute, so names wait for it.
const GAP_MS = 30_000
const WAKE_MS = 70_000
const LEAVE_MS = 500
const ANSWER_MS = 8_000
const ANSWER_CHECK_MS = 200
const KINDS = ['mode', 'hours', 'own', 'prefs', 'apply']

const problem = (code, message) => Object.assign(new Error(message), { code })
const run = promisify(execFile)

async function orcaCli(...args) {
  const { stdout } = await run(ORCA, [...args, '--environment', 'local'], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, env: {
    HOME: process.env.HOME, PATH: '/usr/bin:/bin',
    ...(process.env.ORCA_USER_DATA_PATH && { ORCA_USER_DATA_PATH: process.env.ORCA_USER_DATA_PATH })
  } })
  return stdout
}

// `agents.list` tells a plugin that a chat exists but not which one; the command line gives its number.
async function listChats() {
  const { ok, result } = JSON.parse(await orcaCli('agent', 'list', '--json'))
  if (!ok || !Array.isArray(result?.agents)) throw problem('action_failed', say('Орка не отдала список чатов.', 'Orca did not give the list of chats.'))
  return result.agents
}

const selector = id => (/^(identity|folder):/.test(id) ? id : 'id:' + id)

// Names go through the command line: it alone gives a name back to Orca, and it still answers while the plugin is being disabled.
export const createWorkspaceCli = (call = orcaCli) => ({
  // Null when the workspace is gone; any other failure says nothing about it.
  async show(id) {
    try {
      return JSON.parse(await call('worktree', 'show', '--worktree', selector(id), '--json')).result.worktree
    } catch (error) {
      if (String(error.stdout).includes('"selector_not_found"')) return null
      throw error
    }
  },
  // An empty name makes Orca name the workspace itself again.
  rename: (id, name) => call('worktree', 'set', '--worktree', selector(id), '--display-name=' + name, '--json')
})

// Orca names the plugin after the repository owner, or `local` for a folder.
async function openPanel() {
  try {
    const stdout = await orcaCli('plugin', 'list')
    const key = stdout.split(/\s+/).find(word => word.endsWith('.' + ID)) ?? 'local.' + ID
    await orcaCli('plugin', 'open', key, '--panel', 'warmer')
  } catch {
    throw problem('action_failed', say('Не удалось открыть панель «Пифагор Кэш».', 'Could not open the Pifagor Cache panel.'))
  }
}

export function startWorker(orca, { now = Date.now, startTimer = setInterval, stopTimer = clearInterval, folder = storeFolder(), showPanel = openPanel, askChats = listChats, cli = createWorkspaceCli(), answerMs = ANSWER_MS, askLang = systemLang } = {}) {
  let active = true
  let lastBar = ''
  let lastPanel = ''
  let queue = Promise.resolve()
  let markedAt = -Infinity
  let marked = null
  let checkedAt = null
  let quietUntil = 0
  let chats = null
  let chatsAt = -Infinity
  let chatsFailed = 0
  let areChatsOld = true
  let system = null
  const rawIds = new Map()
  const shown = new Map()
  const failing = new Set()
  const subscriptions = []

  // Only the first failure in a row is worth a line in the log.
  function note(what, error) {
    if (error && !failing.has(what)) orca.log(`${what}: ${typeof error.code === 'string' ? error.code : error.message}`)
    if (error) failing.add(what)
    else failing.delete(what)
  }

  // On a failure the last known list stays; null only until the first success.
  async function refreshChats() {
    const wait = chatsFailed ? Math.min(CHATS_MS, CHATS_REST_MS * 2 ** chatsFailed) : areChatsOld ? CHATS_REST_MS : CHATS_MS
    if (now() - chatsAt < wait) return
    chatsAt = now()
    areChatsOld = false
    try {
      chats = await askChats()
      chatsFailed = 0
      note(say('Список чатов не получен', 'No list of chats'))
    } catch (error) {
      chatsFailed += 1
      note(say('Список чатов не получен', 'No list of chats'), error)
    }
  }

  // Plugins get a Git workspace's identity, while the list of chats names it by project and path.
  async function listWorkspaces() {
    const list = await orca.host.call('workspace.list')
    for (const { id, projectId, path } of list.workspaces) rawIds.set(id, id.startsWith('identity:') ? `${projectId}::${path}` : id)
    return list
  }

  // `agents.list` names a chat's Claude session too, so with the list at hand only its terminals are news.
  const rowsOf = (workspaceId, agents, store) => chatsOf(rawIds.get(workspaceId) ?? workspaceId, chats ?? [], chats ? agents.filter(agent => agent.terminalId) : agents, store)

  // The mod's language; the computer's while the mod has said nothing. A store that cannot be read right now changes nothing.
  async function speakAs(store, broken) {
    if (broken && system) return
    speak(langOfMod(store) ?? (system ??= await askLang()))
  }

  async function look() {
    const context = await orca.host.call('workspace.readContext')
    const workspaceId = context?.workspaceId ?? null
    if (workspaceId?.startsWith('identity:') && !rawIds.has(workspaceId)) await listWorkspaces()
    const { agents } = workspaceId ? await orca.host.call('agents.list') : { agents: [] }
    await refreshChats()
    const picks = (await orca.storage.get('picks')) ?? {}
    let store = null
    let broken = false
    try { store = readStore(folder) } catch { broken = true }
    await speakAs(store, broken)
    const rows = rowsOf(workspaceId, agents, store)
    const { selected, chats: choices, isPinned } = pickChat(rows, picks[workspaceId], shown.get(workspaceId), now())
    shown.set(workspaceId, selected?.chatId)
    return { workspaceId, label: context?.displayName ?? '', rows, selected, choices, isPinned, broken, store }
  }

  const isMarkOn = async () => (await orca.storage.get('mark')) !== false

  async function panelView(seen) {
    const { selected, choices, label, workspaceId } = seen
    const drawn = describe(selected?.view, now(), choices.length > 1 ? selected?.title : '')
    const problemText = !workspaceId ? say('Выберите проект или чат в Орке.', 'Pick a project or a chat in Orca.')
      : seen.broken ? say('Файл мода сейчас не читается. Если это не пройдёт за минуту, обновите мод и плагин.', "The mod's file cannot be read right now. If this lasts longer than a minute, update the mod and the plugin.")
        : !selected && !chats ? say('Орка пока не отдала список чатов. Подождите несколько секунд.', 'Orca has not given the list of chats yet. Wait a few seconds.')
          : !selected ? say('В этой рабочей области нет чата Claude.', 'There is no Claude chat in this workspace.')
            : drawn.link === 'ok' ? '' : LINK_TEXT[drawn.link]
    const view = drawn.link === 'ok' ? { ...selected.view, isGuarded: isWarming(selected.view, now()) } : null
    return { lang: langNow(), label, chats: choices, selected: selected?.chatId ?? '', isPinned: seen.isPinned, isTerminal: selected?.isTerminal === true, problem: problemText, drawn, view, mark: await isMarkOn() }
  }

  const selectedTitle = view => (view.chats.length > 1 ? say('«@». ', '"@". ').replace('@', () => view.chats.find(chat => chat.chatId === view.selected)?.label.slice(0, 40)) : '')

  async function check() {
    if (!active) return
    // Before anything that may fail: without it a disabled plugin does not know which names to give back.
    marked ??= (await orca.storage.get('marked')) ?? {}
    if (checkedAt !== null && now() - checkedAt > GAP_MS) quietUntil = now() + WAKE_MS
    checkedAt = now()
    const seen = await look()
    const view = await panelView(seen)
    const bar = seen.selected
      ? { text: view.drawn.text, tone: view.drawn.tone, tooltip: `${selectedTitle(view)}${view.drawn.tooltip}`.slice(0, 256) }
      : { text: say('Кэш', 'Cache'), tone: 'neutral', tooltip: view.problem.slice(0, 256) }
    const shownBar = JSON.stringify(bar)
    if (shownBar !== lastBar) {
      await orca.host.call('statusBar.update', { id: 'warmer', ...bar })
      lastBar = shownBar
    }
    // The panel is told only that something changed; it asks for the rest itself.
    const { at, ...state } = view.view ?? {}
    const shownPanel = JSON.stringify({ ...view, view: state })
    if (shownPanel !== lastPanel) {
      lastPanel = shownPanel
      orca.panels.post('warmer.changed', {})
    }
    const canMark = view.mark ? chats && !seen.broken && now() >= quietUntil : true
    if (canMark && now() - markedAt >= MARK_MS) await markAll(seen.store, view.mark)
  }

  // One check at a time: events and the timer can ask together.
  function enqueue(work) {
    const result = queue.then(work)
    queue = result.catch(() => {})
    return result
  }
  const checkAll = () => { areChatsOld = true; void checkSoon() }
  const checkSoon = () => enqueue(check).then(() => note(say('Проверка не удалась', 'Check failed')), error => note(say('Проверка не удалась', 'Check failed'), error))

  // The mark is a part of the workspace's name, the only thing in the sidebar a plugin may change.
  async function markAll(store, isOn) {
    markedAt = now()
    if (!isOn && !Object.keys(marked).length) return
    let failure
    const { workspaces, truncated } = await listWorkspaces()
    const listed = new Set(workspaces.map(({ id }) => id))
    for (const workspace of workspaces) {
      if (!active) return
      try {
        let mark = null
        if (isOn) {
          const { agents } = await orca.host.call('agents.list', { workspaceId: workspace.id })
          mark = markOf(rowsOf(workspace.id, agents, store).map(row => row.view), now())
        }
        await setMark(workspace, mark, listed)
      } catch (error) { failure ??= error }
    }
    // A workspace missing from the list is deleted or only hidden, so its name is looked at before it is forgotten.
    for (const id of truncated ? [] : Object.keys(marked).filter(id => !listed.has(id))) {
      if (!active) return
      try { await clearMark(id) } catch (error) { failure ??= error }
    }
    note(say('Метка не обновлена', 'Mark not updated'), failure)
  }

  async function saveMark(id, entry) {
    const { [id]: _, ...rest } = marked
    marked = entry ? { ...rest, [id]: entry } : rest
    await orca.storage.set('marked', marked)
  }

  /**
   * The mark a name wears now with the name under it, or undefined when it wears none of ours. A name
   * the person has typed under the mark is theirs, whoever chose the one before it.
   */
  function wornBy(id, name) {
    const worn = (marked[id]?.worn ?? []).map(mark => ({ ...mark, bare: unmarked(name, mark) })).filter(mark => mark.bare !== null)
    const same = worn.find(mark => mark.bare === mark.plain)
    return same ? { ...same, isAuto: marked[id].isAuto } : worn[0]
  }

  async function giveBack(id) {
    const found = await cli.show(id)
    const worn = found && wornBy(id, found.displayName)
    if (worn) await cli.rename(id, worn.isAuto ? '' : worn.bare)
  }

  async function clearMark(id) {
    await giveBack(id)
    await saveMark(id)
  }

  async function setMark({ id, name: listedName, branch, project }, mark, listed) {
    const raw = rawIds.get(id)
    if (!listed.has(raw) && marked[raw] && !marked[id]) {
      // A folder that became a Git repository has a new number, and Orca keeps its name as if typed by hand.
      // With the old number still listed these are two workspaces: one project on two hosts.
      const { [raw]: entry, ...rest } = marked
      marked = rest
      await saveMark(id, { ...entry, isAuto: false })
    }
    if (!mark) {
      if (marked[id]) await clearMark(id)
      return
    }
    const plainOf = worn => (worn.isAuto && branch) || worn.bare
    const before = wornBy(id, listedName)
    if (before && mark.head + plainOf(before) + mark.tail === listedName) return
    if (before?.head === mark.head && chats.some(chat => chat.worktreeId === raw && chat.state === 'working')) return
    // The list is as old as this pass; a name given since then must not be lost.
    const found = await cli.show(id)
    if (!found) return
    const name = found.displayName
    const worn = wornBy(id, name)
    // Orca is about to name it by its first message; our name would stop that.
    if (!worn && found.pendingFirstAgentMessageRename && !found.firstAgentMessageRenameError) return
    // A folder project has no such field: there the project's name is the automatic one.
    const isAuto = worn ? worn.isAuto === true : found.displayNameMode ? found.displayNameMode === 'automatic' : name === project
    const plain = plainOf({ isAuto, bare: worn?.bare ?? name })
    // Written down first: whether or not the rename goes through, one of these two is on the name.
    await saveMark(id, { isAuto, worn: [...(worn ? [{ head: worn.head, tail: worn.tail, plain: worn.plain }] : []), { ...mark, plain }] })
    await cli.rename(id, mark.head + plain + mark.tail)
  }

  // Orca refuses a plugin that is being disabled everything but the command line, and gives it two seconds.
  async function leaveNames() {
    await Promise.all(Object.keys(marked ?? {}).map(id => giveBack(id).catch(error => note(say('Название не возвращено', 'Name not given back'), error))))
  }

  const current = async () => panelView(await look())
  const handle = (name, work) => subscriptions.push(orca.panels.handle('warmer.' + name, work))

  handle('view', current)
  handle('pick', input => enqueue(async () => {
    const { workspaceId, choices } = await look()
    const { [workspaceId]: _, ...picks } = (await orca.storage.get('picks')) ?? {}
    if (input?.chatId && !choices.some(chat => chat.chatId === input.chatId)) throw problem('conflict', say('Этого чата здесь уже нет.', 'That chat is no longer here.'))
    // Without a chat the plugin follows the latest one again.
    shown.delete(workspaceId)
    await orca.storage.set('picks', input?.chatId ? { ...picks, [workspaceId]: input.chatId } : picks)
    return current()
  }))
  handle('mark', input => enqueue(async () => {
    await orca.storage.set('mark', input?.on === true)
    markedAt = -Infinity
    await check()
    return current()
  }))
  handle('order', async input => {
    const { chatId, order } = input ?? {}
    if (!KINDS.includes(order?.kind)) throw problem('invalid_params', say('Неизвестная команда.', 'Unknown request.'))
    // The order goes to the chat the panel shows, even when another one has become the latest since.
    const target = (await look()).rows.find(row => row.chatId === chatId)
    if (!target) throw problem('conflict', say('Открыт уже другой проект. Проверьте настройки и повторите.', 'Another project is open now. Check the settings and try again.'))
    const link = linkOf(target.view, now())
    if (link !== 'ok') throw problem('unavailable', LINK_TEXT[link])
    const { sessionId } = target
    const id = await sendOrder(folder, sessionId, order, now)
    const until = Date.now() + answerMs
    while (active && Date.now() < until) {
      await new Promise(done => setTimeout(done, ANSWER_CHECK_MS))
      let view = null
      try { view = readStore(folder)?.[VIEW_PREFIX + sessionId] } catch { /* Read again. */ }
      if (view?.failed?.id === id) throw problem('action_failed', view.failed.text)
      if (view?.done >= id) {
        void checkSoon()
        return current()
      }
    }
    throw problem('timeout', say('Чат не подтвердил изменение. Он мог уснуть или закрыться.', 'The chat did not confirm the change. It may be asleep or closed.'))
  })
  subscriptions.push(orca.commands.register('warmer.open', async () => { await showPanel() }))
  subscriptions.push(orca.events.on('workspace.changed', checkAll))
  subscriptions.push(orca.events.on('agent.status.changed', checkAll))
  const timer = startTimer(() => void checkSoon(), CHECK_MS)
  void checkSoon()

  return async () => {
    active = false
    stopTimer(timer)
    for (const subscription of subscriptions) subscription.dispose()
    // A slow request must not use up the time left for the names.
    await Promise.race([queue, new Promise(done => setTimeout(done, LEAVE_MS))])
    await leaveNames()
  }
}

let stop
export default function activate(orca) { stop ??= startWorker(orca) }
export async function deactivate() {
  await stop?.()
  stop = undefined
}
