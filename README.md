# Pifagor Cache for Orca

English | [Русский](README.ru.md)

A plugin for [Orca](https://github.com/stablyai/orca) that shows how long the prompt cache of your Claude chat has left, and lets you control the warming. It is the remote control for the Claude Code mod [Pifagor Cache Warmer](https://github.com/turvodnik/pifagor-cache-warmer): the mod keeps the cache warm, the plugin shows it in Orca and changes the settings. The plugin itself sends nothing to Claude and uses none of your limit.

![The panel in Orca, here in Russian](docs/shots/panel.png)

## Why

On a subscription the cache of a conversation lasts an hour. If you come back later, your next message writes the whole conversation again, which costs about twenty times more than reading it from the cache. The mod sends a tiny ping before the hour is up. Inside an Orca chat Claude Code runs without a screen, so the mod has nowhere to draw its line and settings. This plugin draws them. [More about the cache and the numbers](https://github.com/turvodnik/pifagor-cache-warmer#why)

## What you see

- **The line at the bottom left**: a scale, "warming" or "not warming", the time left, the mode and the last request in percent. It is green while the chat is kept warm.
- **The gear next to it** opens a panel with three tabs: This chat, All chats, Look.
- **The mark in the project name**, for example `🟢 Demo · until 14:35`. 🟢 is warming, 🟡 is not warming but the cache is still alive, ⚪ is cold. You see it in the sidebar, under the chat's input and on the phone. The Look tab switches it off.

The mark changes the name of the workspace, because Orca gives plugins no other place in the sidebar. A name you typed yourself is kept. If Orca named the workspace after its branch, it goes on doing so once the mark is gone.

When a project has several chats, the line shows the latest active one and starts with its short name. You can pin another chat in the panel. Claude in an Orca terminal shows up the same way as a chat.

## Install

You need:

- Orca on macOS, tested on 1.4.327;
- the mod Pifagor Cache Warmer 1.8.0 or later.

First the mod:

```sh
claude plugin marketplace add https://github.com/turvodnik/pifagor-cache-warmer
claude plugin install pifagor-cache-warmer@pifagor-cache-warmer
```

Then the plugin. In Orca open **Settings → Plugins → Add plugin → From a Git URL…** and paste:

```
https://github.com/turvodnik/pifagor-cache-orca
```

Orca shows the version and the access the plugin asks for. The mod starts together with a chat, so open a new one, or type `/reload-plugins` in an old one.

## Keep Orca from interrupting

The mod lives inside the chat. Orca stops a chat after 30 idle minutes, while the ping goes out at about minute 52. The line then says "chat asleep". Change two things in Orca's chat settings:

- set "Stop idle agents after" to "Never";
- turn "Compact idle Claude chats" off, or Orca will compact a large idle chat and there will be nothing left to warm.

Claude in a terminal has a setting of its own, "Agent hibernation". If it is on, the terminal goes to sleep too.

## Where it works

| Where | Works |
| --- | --- |
| Orca on macOS, chats and terminals | yes |
| Orca on the phone | the mark in the project name is visible. To control the mod, type `/keepwarm`, `/keepwarm 3h` or `/keepwarm off` in the chat. Not tested on a live phone yet |
| Claude desktop app and an ordinary terminal | you do not need this plugin, the [mod](https://github.com/turvodnik/pifagor-cache-warmer) draws everything itself |
| Chats on remote machines | no |
| Orca on Windows and Linux | no: the plugin calls Orca by its macOS path |

## Language

The plugin speaks Russian and English, the same language as the mod: Russian if your system is in Russian, English otherwise. You can change it on the Look tab, and both switch at once. The name in Orca's plugin list is always in English, because Orca does not translate it.

## What it reads and changes

- It reads and writes one file, the mod's storage in `~/.claude/plugins/store/`: the state of your chats in, your commands out.
- It asks Orca for the list of workspaces and chats, and renames a workspace to show the mark. When you disable or remove the plugin, it gives the names back.
- It runs Orca's own command line, and once, if the mod has not said its language yet, `/usr/bin/defaults read -g AppleLanguages`.
- It opens no network connection and does not read your conversations.

## Limits

- Orca does not tell plugins which tab is open, so "this chat" is the latest active or the pinned one.
- Only the usual Claude Code folder `~/.claude` is supported. Orca does not pass `CLAUDE_CONFIG_DIR` on to plugins.
- The name with the mark is updated every half a minute, and while an agent is working only when the sign changes.
- Orca names a new workspace by its first message. The plugin puts no mark on it before that.
- Finding a workspace by name (`name:Demo` in Orca's commands) does not work while the mark is on. Use the path.
- Orca gives a plugin two seconds to give the names back. If very many projects wear the mark, switch it off on the Look tab first.

## Development

```sh
npm test
node scripts/package.mjs --dry-run
```

The build takes files from the current commit and stops if the working copy differs. [How it works](SPEC.md) and [how to test it in a separate profile](docs/acceptance.md), both in Russian.

## License

[MIT](LICENSE). A community plugin, not made by Orca or Anthropic.
