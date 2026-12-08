# AI Terminal Sessions

[![VS Code Marketplace](https://img.shields.io/badge/VS_Code_Marketplace-install-0098FF?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=visul.terminal-sessions)
[![Open VSX](https://img.shields.io/open-vsx/v/visul/terminal-sessions?label=Open%20VSX&color=c160ef)](https://open-vsx.org/extension/visul/terminal-sessions)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Persistent terminals for your AI coding agents in VS Code and Cursor.
Quit the editor, reload the window, let it crash: **Claude Code,
Codex, Antigravity, Grok and OpenCode** keep working inside tmux. The
sidebar shows which of them is working, which one is waiting for you,
and what each one said last.

![The editor with the Terminal Sessions sidebar: one Claude session running the tests, one waiting for an answer, and the terminal tab list with four agents and three servers grouped by separators](media/screenshots/sidebar.png)

- **Sessions that outlive the editor.** Each session runs in tmux.
  Reopen the workspace and each tab comes back where it was.
- **Know which agent needs you.** The sidebar row says working,
  waiting for you, done or failed. The terminal tab spins while the
  agent works and gets a mark when it is your turn.
- **Every past conversation, searchable.** Find a conversation from
  any of the five agents, rename it and resume it. Read Claude
  conversations as a document.
- **Organized your way.** Folders, favorites, notes, tags and
  separators for long tab lists.

Runs on macOS, Linux, WSL and Remote-SSH. Native Windows is not
supported, because tmux does not run there.

**Install:** [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=visul.terminal-sessions)
for VS Code, or [Open VSX](https://open-vsx.org/extension/visul/terminal-sessions)
for Cursor, Windsurf and VSCodium. Both carry the same version.

## Contents

- [Quick start](#quick-start)
- [Supported agents](#supported-agents)
- [Keep terminals running](#keep-terminals-running)
- [See which agent needs you](#see-which-agent-needs-you)
- [Find and resume conversations](#find-and-resume-conversations)
- [Organize sessions](#organize-sessions)
- [Clickable terminal output](#clickable-terminal-output)
- [Troubleshooting](#troubleshooting)
- [Commands and settings](#commands-and-settings)
- [How it works](#how-it-works)

## Quick start

1. **Install tmux** on the machine where your workspace runs:
   `brew install tmux` (macOS), `sudo apt install tmux`
   (Debian, Ubuntu) or `sudo dnf install tmux` (Fedora, RHEL).
2. **Install the extension.** Search `Terminal Sessions` in the
   Extensions panel, or run one of these:
   ```bash
   code --install-extension visul.terminal-sessions      # VS Code
   cursor --install-extension visul.terminal-sessions    # Cursor
   ```
3. **Open the view.** **Terminal Sessions** sits in the Explorer
   sidebar. It is empty until your first session. Click
   **Open a Persistent Terminal** there, or the `+` in its toolbar.
4. **Start your agent** in that terminal, as you always do.
5. **Turn on live agent state and notifications.** At first start a
   message offers the agent hooks: **Install**, **Not now** or
   **Don't ask again**. Later, run **Terminal Sessions: Install AI
   Agent Hooks (Claude / Codex / Antigravity)** from the Command
   Palette. It covers OpenCode too. See
   [what it writes](#what-the-extension-writes).

![The empty Terminal Sessions view before the first session, with Open a Persistent Terminal and Make + Open Persistent Sessions buttons](media/screenshots/empty-view.png)

![The terminal + dropdown with Persistent Session (Default) and the three Session Separator entries](media/screenshots/new-terminal-menu.png)

**Make every `+` persistent.** The terminal panel's `+ ∨` dropdown
always lists **Persistent Session**. To make the `+` itself open one,
click **Make + Open Persistent Sessions** in the empty view (if you
already have sessions, a one-time message offers the same). It needs
tmux. After that, every `+` opens a tmux-wrapped terminal.
**Terminal Sessions: Restore Previous Default Terminal** puts your old
default back. Run it before you uninstall if you had a custom profile.
Disabling or uninstalling the extension makes `+` open a plain shell
again, though the `defaultProfile` line stays in settings.json until
you remove it.

**Move the view.** Drag it, or right-click its header and pick
**Move View**, to its own Activity Bar icon, the panel or the
secondary sidebar. VS Code remembers where you put it.

### Requirements

- **VS Code 1.98 or newer**, or a Cursor or Windsurf build on that
  base. The terminal tab marks need it.
- **tmux** on your `PATH`, on the machine where the workspace runs.
- **Optional:** `python3`, so the hooks pass each event in full, and
  the `sqlite3` command, for OpenCode history and Antigravity titles.
- **Claude Code 2.1.110 or newer** for clean Claude rendering in tmux.
  Earlier versions had a bug that wiped scrollback.
- **Optional helpers for notifications:** `terminal-notifier` on macOS,
  `libnotify` on Linux. See [Notification setup](#notification-setup).

### Remote-SSH and WSL

The extension runs where the workspace runs: on the remote host over
SSH, inside WSL in a WSL window. Install tmux there, then install the
extension in that remote window. Notifications come up as messages
in your local editor, with no setup on the remote and no sound.

For WSL: open a WSL window on a folder in WSL, run
`sudo apt install tmux` in WSL, install the extension, reload.

### Other ways to install

From a VSIX file:

```bash
cursor --install-extension terminal-sessions-<ver>.vsix --force
```

Or in the editor: Extensions panel, `⋯` menu,
**Install from VSIX...**.
Over Remote-SSH the editor uploads and installs it on the remote.

From source, for contributors (Node.js 20 or newer):

```bash
npm install
npm run compile     # then press F5 for an Extension Development Host
npm run package     # builds terminal-sessions-<ver>.vsix
```

### What the extension writes

- **`~/.terminal-sessions/`**: the session index (`index.json`), the
  managed tmux config (`tmux.conf`), your notes (`notes.json`), the
  search index and the agent event log.
- **Agent hooks**, only after **Install AI Agent Hooks**: one entry
  per agent event in `~/.claude/settings.json` (Claude),
  `~/.codex/hooks.json` (Codex) and
  `~/.gemini/antigravity-cli/settings.json` (Antigravity). For
  Antigravity it also sets the status line; your old one is kept and
  comes back when you uninstall. Each file is copied to `.bak` first.
  For OpenCode it writes two plugin files under `~/.config/opencode/`,
  one for OpenCode 1.x and one for 2.x. Your model and MCP settings
  are not changed. **Uninstall AI Agent Hooks** removes them.
- **Only when you click it:** the default terminal profile
  (**Make + Open Persistent Sessions**), `${progress}` in the tab
  description ([tab marks](#terminal-tab-marks)), `cleanupPeriodDays`
  in `~/.claude/settings.json`
  ([Keep Claude transcripts](#keep-claude-transcripts)), the Claude
  setting that turns titles off (**Turn On Titles**, see
  [Follow Conversation Title](#follow-conversation-title)) and one line
  in your shell rc file (**Fix Claude Code Rendering in Shell**).
- **Your `~/.tmux.conf` is never edited.** The managed config loads it
  first, then applies its own settings. Your theme stays; the prefix
  (`Ctrl+A`), mouse and status bar are the extension's.

[Back to contents](#contents)

## Supported agents

| Agent | Setup for live state | Resume command | Fork | Auto-approve flag |
|---|---|---|---|---|
| **Claude Code** | hooks | `claude --resume <id>` | yes | `--dangerously-skip-permissions` |
| **Codex** | hooks | `codex resume <id>` | no | `--yolo` |
| **Antigravity** (`agy`) | hooks, status line | `agy --conversation <id>` | no | `--dangerously-skip-permissions` |
| **Grok** (xAI) | nothing to install | `grok -r <id>` | no | `--always-approve` |
| **OpenCode** | plugin | `opencode -s <id>` | yes | `--auto` |

All five get the same sidebar state, context use, conversation
history, search by title, notifications and resume on restart. A
Claude row shows only the state, `working 12s`. Other agents add
their name: `Codex · working 12s`. Antigravity 1.5 runs no hooks:
its working and idle state comes from the status line the extension
sets, and its row shows no current tool.

- **Detection.** Claude is always tracked. Codex, Antigravity, Grok
  and OpenCode turn on when their CLI is on your `PATH`
  (OpenCode also from `~/.opencode/bin/opencode`). To choose yourself,
  set `terminalSessions.enabledAgents`, for example
  `["claude", "codex"]`. A list replaces detection, Claude included.
- **Cost per model:** Claude and Codex from built-in rate cards,
  OpenCode as it reports it. Grok and Antigravity show no cost.
- **Subagent rows:** Claude and OpenCode.
- **Claude only:** search inside conversations (what you wrote and
  what the agent answered), **View Conversation**, and the cleanup of
  empty conversations.
- **Grok needs no hooks.** The extension finds live Grok sessions in
  `~/.grok/active_sessions.json` and reads their transcript. Nothing
  is written into your projects.
- **OpenCode gets a plugin.** OpenCode has no shell hooks, so the
  extension installs a small plugin that runs inside `opencode`. It
  reports prompts, tools, questions waiting on you, finished turns,
  and the model, tokens, cost and context as OpenCode computes them.
  Restart running `opencode` instances after installing it.
  Conversations from before the plugin still resume, without cost
  history. Sessions started outside tmux are not tracked.
- **Resume picks the right command** for the agent the session ran,
  in the folder the conversation started in. It keeps the launch
  flags: model, auto-approve, `--add-dir`, No MCP or No Skills.

[Back to contents](#contents)

## Keep terminals running

![Claude works in a persistent session, the editor quits, and after reopening the tab is back and the agent has finished](media/screenshots/survives-quit.gif)

Every terminal you open here is a tmux session on a tmux server that
runs outside the editor. Close a tab and the session keeps running in
the background. Reopen the workspace and it comes back.

| Event | tmux session | Shell | Agent | Conversation |
|---|---|---|---|---|
| Close a tab | kept | kept | kept | kept |
| Reload the window | kept | kept | kept | kept |
| Quit the editor | kept | kept | kept | kept |
| Restart Session | new | new | resumed | kept |
| Kill Session | ended | ended | ended | kept, restorable |
| Kill & Delete Data | ended | ended | ended | **deleted** |
| Machine reboot | ended | ended | ended | kept, offered back |

### Coming back to a workspace

- **Restore offer.** When sessions of this workspace still run in
  tmux with no tab, a message says *Found N persistent sessions from
  last time in "<workspace>"*: **Resume All**, **Pick...** or
  **Ignore**. `terminalSessions.autoRestore` sets it to `auto` (no
  question), `ask` (default) or `off`. Sessions not attached for
  longer than `autoRestoreMaxAgeHours` (default 72) are left out.
- **Re-attach All Terminals**, the `↻` in the view toolbar,
  reconnects every session tab in panel order. That includes the
  orange, disconnected tabs you get after an editor restart. The
  agents carry on: only the tab's connection is new.
- **Restart All Sessions**, in the `⋯` menu and the palette, gives
  every session tab a fresh shell, in panel order, and each agent
  resumes its conversation. Stopped sessions are skipped, duplicate
  tabs closed and separators recreated.
- **After a reboot**, when none of the workspace's sessions still
  runs in tmux, the message is *Found N sessions from before
  restart*: **Recreate & Attach**, **Pick...** or **Ignore**.
  Recreate starts the sessions again and resumes each conversation
  it can find. Sessions you skip stay as stopped rows, and **Start**
  resumes one later. **Recreate Sessions from Index (after reboot)**
  shows the message again. With `autoRestore: auto` it recreates
  without asking.
- **Clicking a session** that already has a tab focuses that tab
  instead of opening a second one. Clicking a stopped row starts it.

### Stop, Start, Restart, Kill

Hover a row for its buttons:

| Button | What it does |
|---|---|
| ☆ Favorite | Pins the session in **Favorite Sessions** |
| ▷ Start | Stopped session: starts it, resumes its conversation |
| ⏸ Stop | Running session: ends the processes, keeps row and history |
| ↻ Restart | Running session: fresh shell, same name; the agent resumes |
| 🗑 Kill | Ends it; the row moves to **Killed Sessions** |
| ↺ Restore | Killed row: brings the session back |
| 🔒 Locked | Shown instead of Kill; Kill is refused until you unlock |

- **Restart** keeps the name, icon, colour and folder. If an agent was
  running, it resumes the same conversation in the new shell.
- **Kill and Restart ask first.** Stop asks only while an agent is
  working.
- **Kill is reversible.** The row goes to **Killed Sessions**;
  hover it for ↺ or right-click, **Restore Session**. The session
  starts at once under a new tab number, outside its old group. The
  palette has the same command, for when a workspace's last session
  was killed. The 50 most recent kills are kept
  (`terminalSessions.killedLimit`). A session with no name and no
  conversation is not kept: Kill deletes it for good.
- **Kill & Delete Data...** ends the session and deletes its
  conversations from disk, for every agent: transcripts, Claude side
  folders, todos and scratchpads. OpenCode keeps its own copy in its
  database, so its conversation stays listed there. The confirmation
  names the count, the files and the size. Conversations another
  session still uses are kept. It skips **Killed Sessions**: this one
  cannot be undone.
- **Lock (Protect from Kill)** on the right-click menu. Kill, Kill &
  Delete Data, **Kill All Sessions for This Workspace** and
  **Kill All Stale Sessions** all refuse a locked session. The padlock
  on the row is only a sign; unlock from the right-click menu with
  **Unlock (Allow Kill)**. Restart and Stop still work.
- **Kill All Stale Sessions** (palette) kills, in every workspace, the
  sessions with no tab that are older than
  `terminalSessions.pruneAfterDays` (default 14, `0` turns it off).
  They go to **Killed Sessions**. Nothing is pruned on its own.

[Back to contents](#contents)

## See which agent needs you

Live state needs the agent hooks (Claude, Codex, Antigravity), the
OpenCode plugin, or nothing for Grok. See
[Supported agents](#supported-agents).

### The sidebar

![Sidebar rows: a session running Bash, a stopped one, one with no terminal attached, idle, waiting input, a plain shell and one working](media/screenshots/sidebar-states.png)

Sessions are grouped by workspace. Each row tells you what its agent
is doing:

| Row shows | Meaning |
|---|---|
| spinner, `working 1m` | The agent is working; time spent on this turn |
| tool icon, `Bash 8s` | Running a tool; `🤖 2 running` counts live subagents |
| ⚠ `waiting input` | Blocked on you: a permission or a question |
| filled ✓ `done 3m` | Finished while you were elsewhere |
| filled ✓, no status | A plain shell, no agent running in it |
| ✗ `tests failed 2m` | Finished badly; the tooltip quotes the decisive line |
| ⏳ `rate limited` | Stopped by a usage limit |
| ? `asked you` | The agent ended its turn with a question |
| ✓ `idle 3m` | Done, and you have seen it |
| hollow ○ `idle 2h` | Running in tmux, no terminal attached to it |
| ■ `stopped` | Process gone; the row and its history stay |
| `🚨` | Started in auto-approve (YOLO) mode |
| `🔕` / `🔔` | Notifications muted / Alert When Done is on |
| `✎` before the name | The session has a note |

- **Expand a running session** to see the last thing you said, the
  last reply, the current tool with its input, `model · cost · turns`
  and context use. Only busy or waiting sessions open on their own.
  **Disable Details Under Sessions** in the `⋯` menu hides them;
  `terminalSessions.claudeSidebarDetails` also offers `always` and
  `collapsed`.
- **Context use** shows as `31% ctx` on the details row and in the
  tooltip. Past `terminalSessions.contextWarnPct` (default 0.8) it
  turns into `⚠ 87% ctx`. Claude's limit is 1M or 200k by model;
  Grok's is estimated the same way; the others report their own.
- **Cost** is the API-equivalent price of the turns: built-in rate
  cards for Claude and Codex (no live prices), and OpenCode's own
  figure. The tooltip breaks it down per model.
- **The workspace badge** counts sessions: `12⏸` stopped, `1⇄`
  running with no terminal attached, `5▶` attached in some window.
- **The view's icon** shows a count: sessions waiting for you, else
  unread results, else sessions working.
- **Hover a row** for the tmux name, start folder, times, and while
  an agent runs, the conversation ID, model, cost, context and tokens.
- **Focusing a terminal** selects its row
  (`terminalSessions.revealActiveSession`).
- A conversation belongs to one session at a time. Resume it in
  another tab and the live state moves there.

**Unread results.** A turn that ends while you are on another tab
keeps its verdict on the row (done, failed, rate limited, asked you)
until you focus that terminal. It survives a window reload. The
verdict comes from the transcript (test failures, `npm ERR!`,
TypeScript errors), not from a model. Declining a permission is your
choice, not a failure. The row icon is green for done, red for failed
or rate limited, amber for a question. **Mark as Seen** on the
right-click menu clears it; **Mark All Sessions as Seen** clears them
all. On a waiting row, Mark as Seen shows `dismissed` until the agent
moves again. `terminalSessions.unreadBadges` turns verdicts off.

Local slash commands such as `/clear` or `/model` settle at once,
with no done mark. A manual `/compact` is real work and ends with a
done mark like any turn.

### Terminal tab marks

![Terminal tab list: AGENTS and SERVERS band separators with a blank row between them, a working tab with a spinner and a magenta name, and a waiting tab with ⊗ and a green name](media/screenshots/tab-list.png)

The state also shows on VS Code's own terminal tabs, so you can tell
what happened without opening the sidebar:

| Tab shows | Meaning |
|---|---|
| spinner, name in magenta | The agent is working |
| ⊗, name in green | Your turn: finished, waiting for you, or failed |
| grey name with `⏸` | A stopped session whose tab you kept |
| nothing | Nothing new |

- The tab does not tell finished from blocked from failed, and shows
  no age. Hover the name, or look at the sidebar. A session blocked
  on a prompt keeps its mark until you answer.
- **When the mark leaves.** By default, every finish gets the mark,
  even one you watched, and it leaves on your next visit to that
  terminal. The view's `⋯` menu, **Tab Marks: When Green Clears...**,
  switches to a timer: 15, 30, 45, 60 or 90 minutes after the finish,
  or a custom number. Under a timer a visit does not clear it.
  **Mark as Seen** clears it either way.
- Only the name's text is coloured. Your own icon and colour stay.
- **Turn it on or off** from the `⋯` menu (**Enable** / **Disable
  Agent State on Terminal Tabs**), or with
  `terminalSessions.tabStateText`.

For the marks to show, `terminal.integrated.tabs.description` must
contain `${progress}`, and tmux must pass the agent's escape
sequences through (the managed config does). The extension offers to
put `${progress}` in front on first start. Without it the names stay
uncoloured too. The tab list must also be visible: VS Code hides it
while only one terminal is open.

**A text mark with the age.** Add `${sequence}` after `${progress}`
in that setting for a second mark: 🔵 working and 🟢 `2m` your turn
by default. `terminalSessions.tabStateStyle` switches it to `dark`
(⚫), `glyphs` (`⟳ ✓ ⚠ ✗`) or `words` (`running`, `done 2m`,
`needs you 12m`, `failed 3m`). VS Code shows this text only on tabs
that a window reload restored.

Some limits come from VS Code. A yellow name with `⚠` is VS Code's
own "relaunch needed" warning; **Re-attach All Terminals** clears it
without stopping anything. After **Restart Extensions**, tabs that
were already open stay uncoloured until the next window reload. No
tab is coloured until every open tab has been drawn in the tab list
once, and a terminal in the editor area at startup holds the colours
back for the tabs already open.

Only the main agent counts. A subagent finishing does not turn the
tab green. When the main agent stops but background agents still run,
the tab stays in the working colour until they finish.

### Notifications

![A macOS notification from a session: Claude needs approval, with a Show button](media/screenshots/notification.png)

There are two notifications, for every agent: **done** when a turn
ends and **needs you** when an agent blocks on a permission or a
question. The title is the session name and the subtitle
`🤖 ✓ Claude done` or `🤖 ⚠ Claude needs approval`. A needs-you
notification also says what is asked, for example `permission: Bash`
or the agent's own question.

- **Short turns stay quiet.** Done is skipped for turns shorter than
  `terminalSessions.claudeStopMinDurationSeconds` (default 15,
  `0` for every turn), while background agents still run, and within
  5 seconds of the last one in the same workspace.
- **Mute everything** with the bell in the view toolbar. Unmuting
  brings back the mix you had.
- **Mute one session**: right-click, **Mute Notifications**. The row
  shows `🔕`.
- **Alert When Done** for the one task you are waiting on: a longer
  sound and a dialog that stays until you click it. The row shows
  `🔔`. Pick the sound by ear with **Alert When Done Sound...** in the
  `⋯` menu (`terminalSessions.notificationSoundAlert`). A session
  is either muted or on Alert When Done, never both.
- **Where Notifications Appear...** in the `⋯` menu
  (`terminalSessions.nativeNotifications`): `auto` (native when the
  editor is in the background, in-editor toast when it is in front),
  `always`, `both` or `never`.
- **Waiting as a dialog.** `terminalSessions.waitingAlertStyle:
  "alert"` turns needs-you into a dialog that stays, with a
  **Show terminal** button.
- **One banner per session.** A new event replaces the session's
  banner, and the banner goes away once you look at that session
  (`terminalSessions.notificationGrouping`).
- **Click to jump.** On macOS with `terminal-notifier`, clicking a
  banner opens that session's terminal and selects its row.
- **Remote windows.** Over Remote-SSH or WSL, notifications come up
  as toasts or dialogs in your local editor, without sound.
  **Show terminal** still focuses the right tab.
- **Sounds.** Done plays `Glass`, needs-you plays `Sosumi` on macOS
  (`notificationSound`, `notificationSoundWaiting`). Linux uses the
  desktop's sound theme.

#### Notification setup

Notifications work without extra tools. These make them better:

| Platform | Install | Without it | With it |
|---|---|---|---|
| macOS | `brew install terminal-notifier` | A click opens Script Editor; banners stack | A click opens the session; one banner per session |
| Linux | `libnotify-bin` (apt) or `libnotify` (dnf) | In-editor toasts only | Desktop notifications |
| Linux | `zenity` | The `alert` style falls back to a sticky banner | A real dialog with **Show terminal** |
| Linux | `gdbus`, `canberra-gtk-play` | Banners expire on their own; toasts are silent | Seen banners are withdrawn; toasts play a sound |

**Banners that stay on screen (macOS).** macOS decides between
auto-dismissing banners and sticky alerts:

1. Turn on `terminalSessions.brandedNotifier` and allow the one-time
   macOS prompt. It builds a small notifier with the extension's icon
   from your `terminal-notifier` (needs the Xcode command line tools).
2. Open **System Settings**, **Notifications**, **Terminal Sessions**.
3. Change **Notification style** from **Banners** to **Alerts**.

Without `brandedNotifier` there is no entry to change. Without
`terminal-notifier`, notifications file under **Script Editor**.

Two more knobs: `bannerTimeoutSeconds` withdraws a banner N seconds
after it appears, and `toastAutoDismissSeconds` (default 8) fades a
needs-you toast that a native banner already covered (only under
`both`).
**Test Native Notification** in the palette checks your setup.

### Subagents

![An expanded session with its Agents folder, three subagents running, the first one shown](media/screenshots/agents.png)

A Claude or OpenCode session that spawns subagents gets an
`🤖 Agents (N running · M idle · K done)` folder. Each subagent row
shows its state, the model it runs on (`opus-4.7`, `sonnet-5`), the
current tool and its last message. A finished one reads `6m · 3h ago`:
how long it ran, and when. Agent-team teammates go **idle** between
turns instead of done.

- The session's own row counts them: `🤖 2 running`.
- Right-click a subagent, **Open Subagent Transcript**.
- `terminalSessions.showCompletedSubagents` (default on) keeps
  finished ones listed.
- Background agents (`run_in_background`) are tracked too.

### Auto-approve (YOLO)

Right-click a session, **Switch to YOLO Mode (auto-approve)**, to
relaunch its agent with the auto-approve flag and the same
conversation. **Switch to Normal Mode (ask before acting)** goes back.
Each agent's flag is in [Supported agents](#supported-agents). The
row shows `🚨` while it is on.

- Switching to YOLO asks first
  (`terminalSessions.confirmYoloSwitch`). Switching back asks only
  while the agent works.
- Select several rows and each session asks for itself.
- A stopped YOLO session starts again in YOLO when you click it.

[Back to contents](#contents)

## Find and resume conversations

### Search and resume

![The Search & Resume picker searching inside conversations, with a match in one of your messages](media/screenshots/search-resume.png)

The clock in the view toolbar, **Search & Resume Conversations
(titles, your messages, the agent's answers)...**, lists past
conversations of every agent you use, plus stopped and killed
sessions. Newest first, up to 500. It starts with this workspace.

- **Type to filter** by title, session name and folder. A
  conversation with no title shows its first prompt.
- **Search inside conversations** (the speech-bubble button) also
  matches, in Claude conversations, what you wrote and a moment later
  what Claude answered. Answers need a word of 3 or more letters and
  stop at 100 matches. Each
  row says where it matched: `you: "..."` or `agent: "..."`.
- **Filters** narrow by agent and time. `@claude`, `@codex`, `@agy`,
  `@grok` or `@opencode` in the query picks one agent for this
  search. Runs started by tools (`claude -p`, `codex exec`), and
  Antigravity runs that none of your sessions started, are hidden
  unless you ask for them.
- **Three title bar buttons:** where to search (this workspace or all
  projects), search inside conversations, and Filters. An empty
  result offers *Search all projects, all agents, any time*.
- **Enter resumes.** A running conversation comes to the front. When
  there is more than one place to resume it, it asks which. The book
  button reads it, the pencil renames it.

More ways in:

- **Resume Conversation by ID...** takes a conversation id.
- **Resume links** in terminal output, such as
  `cursor://visul.terminal-sessions/resume?agent=claude&id=<id>`, are
  clickable. In an untrusted workspace, resuming by id or link is
  turned off.
- **Resume Other Session... (Claude / Codex / Antigravity)** on a row
  picks an earlier conversation from that session's own history.
- **Copy Last Conversation ID** and **Copy Last Conversation Path** on
  a row or tab put the id or the `.jsonl` path on the clipboard.

### Read a conversation

![View Conversation: a Claude transcript rendered as a document with your turns and the answers](media/screenshots/view-conversation.png)

**View Conversation** (right-click a row or tab) opens a Claude
transcript as a readable document: your turns and Claude's, with
thinking and tool calls folded, up to the last 400 records. It reads
the transcript file, so it works on stopped sessions too. Other
agents' transcripts are not shown.

### Fork a conversation

Right-click a Claude or OpenCode session, **Fork Conversation (new
parallel branch)**. A new session continues the same conversation on
its own branch, with its own id, so the two never share a transcript.
Name the branch, or keep the default, `{origin} · fork 2` for the
first fork.

- The origin and its forks gather under one header,
  `{origin} · N forks`; the count includes the origin. Dragging the
  header moves the whole set.
- **Unlink from Branch Set** makes a fork a normal session again.
- Codex, Antigravity and Grok have no fork, so the command is hidden
  on their sessions.

### Rename a session

**Rename...** on the row, or VS Code's own **Rename...** on the tab,
renames both together. Then it asks whether the current conversation
gets the name too:

```
Also rename the current Claude conversation to "api"?
                                            [Yes]  [No]
```

- **Yes** names the conversation in the resume lists and the viewer.
  For Claude it is written the way `/rename` writes it, so
  `claude --resume` shows it.
- Claude shows the new name from your next prompt.
- A name given inside Claude with `/rename` is never replaced without
  asking: **Replace** or **Keep**. For other agents, their own
  `/rename` name wins without a question.
- `terminalSessions.renameConversation`: `ask` (default), `always`,
  or `never` (only the row and the tab).

Rename from the sidebar while an agent is working in that window.
VS Code redraws the tab list on every state change and can throw
away a name you are typing on the tab.

### Follow Conversation Title

![Sidebar rows and terminal tabs named after the conversations running in them](media/screenshots/conversation-titles.png)

Each running session you have not named takes the title of the
conversation in it: the title the agent generated, or one set with
`/rename`. All five agents; subagents are not followed. It is on by
default; **Disable Follow Conversation Title** in the `⋯` menu turns
it off. If you used the extension before 0.45.0, it stays off until
you choose in a message at startup.

- The row takes the new title a few seconds after it settles. The
  session's own name stays in the tooltip, and the alphabetical sort
  keeps using it.
- VS Code can rename only the active tab. So a tab takes its title
  when you switch to it, when Re-attach or Restart All recreates it,
  or on macOS after a minute with no input while the window is in the
  background.
- A session you named keeps its name. **Follow Conversation Title
  Again** on its row, or clearing the name, follows the title again.
- A conversation with no title shows its first prompt. If
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` stops Claude from making
  titles, a message offers **Turn On Titles** or **Show the Setting**
  (when it is set in a settings file), **Copy Fix Instructions** (when
  it comes from your environment), or **Use First Prompt Instead**.
- The tmux session is never renamed. **Disable** gives each tab its
  own name back.
- A stopped session keeps the last title it showed. A `/clear` drops
  it until the new conversation gets its own.
- **Rename Fork Group...** names a fork group yourself.

### Keep Claude transcripts

Claude Code deletes transcripts after 30 days unless you change
`cleanupPeriodDays`. Resume, search and the viewer need those files.
A notice at the top of the sidebar warns when your setting is unset
or under 90 days, or higher but with chats about to expire, and
counts them. A click opens a dialog; **Keep Transcripts (3650 days)**
writes `"cleanupPeriodDays": 3650` into `~/.claude/settings.json`,
leaving the rest of the file as it was. The `✕` hides the notice for
30 days. `terminalSessions.transcriptExpiryWarnDays` (default 20) sets
how far ahead it counts.

**Clean Up Empty / Invalid Sessions...** in the `⋯` menu asks for the
scope, then finds empty Claude conversations and invalid ones (API key
or login errors). A dialog shows the counts. Zero-byte files are
deleted; the rest move to `~/.claude/projects/.bak`. Other agents'
transcripts are never touched.

[Back to contents](#contents)

## Organize sessions

### Sidebar layout

![A workspace with the Notes, Tags, Open Sessions and Recent Sessions folders, and a custom Background jobs folder](media/screenshots/sidebar-folders.png)

Under each workspace, pinned folders come first. Most hide while
empty (Recent stays), and most can be turned off in the `⋯` menu,
from their own right-click menu, or with their `show...Folder`
setting. Tags cannot be turned off.

| Folder | What it holds |
|---|---|
| **Notes** | Sessions with a note, last edited first |
| **Favorite Sessions** | Sessions you starred with ☆ |
| **Tags** | Your tags, each with its sessions and separators |
| **Active Sessions** | Sessions with a tab open in this window, in tab order |
| **Background Sessions** | Running in tmux with no tab here; click to reattach |
| **Recent Sessions** | Running first by last activity, then stopped ones (up to `activityLimit`, 50) |
| **Killed Sessions** | Killed rows; right-click, **Restore Session** |
| **Sessions** | Every folder and session of the workspace |

When both Active and Background have sessions, they nest under
**Open Sessions**. Rows in pinned folders are shortcuts: every action
works on them. `terminalSessions.showSessionsFolder: false` puts your
folders directly under the workspace.

- **Folders.** **New Group...**, **Move to Group...** or drag rows in.
  Nest groups under a **master group** (**New Master Group...**).
  Rename, recolour or delete a group from its right-click menu.
  Deleting a group moves its sessions to the top level.
- **Icon and colour per session**: **Change Icon...** and
  **Change Color...** change the row at once, and the tab the next
  time it is attached or created.
- **Sort.** **Change Sidebar Sort** in the `⋯` menu:
  `created` (default), `mru` (recently used), `alphabetical` or
  `custom`, plus **Reset custom order**. Dragging a row switches to
  custom (`terminalSessions.sidebarSortMode`).
- **Filter.** The search button in the toolbar, **Filter This List**,
  filters the tree as you type: name, folder, group, workspace,
  conversation title, note text, `#tag` and tmux name. Every word
  must match. Click the `Filter:` row to clear it. When this window
  shows only its workspace, a row offers *N more matches in other
  workspaces*; click it to include them in this search.
- **Running or stopped.** The funnel button, **Change Sidebar
  Filter**, shows all, only running or only stopped sessions
  (`terminalSessions.sidebarFilterMode`).
- **Only this workspace.** With several windows open,
  **Show Only This Workspace** in the `⋯` menu makes each window list
  only its own folders, plus sessions of other projects attached in
  its tabs. **Show All Workspaces** brings everything back. Attach and
  Search & Resume still cover every project
  (`terminalSessions.sidebarWorkspaceScope`).
- **Several at once.** Cmd/Ctrl-click or Shift-click rows, then
  right-click: Stop, Start, Restart, Kill, Kill & Delete Data, Move to
  Group, Icon, Colour, Mute, Lock, Favorite and the YOLO switch apply
  to all of them. Destructive ones confirm once; the YOLO switch asks
  per session. Locked rows are always kept.
- **Open a folder in a session.** Right-click a folder in the
  Explorer, **Open in Integrated Terminal - Persistent**.
  **Open Claude - Persistent** starts `claude` there too, with a
  submenu: **Default**, **No MCP & No Skills**, **No MCP** or
  **No Skills**.
- **Status bar.** A terminal icon and `ts: 2▶ 4⇄` count attached and
  detached sessions in every workspace; click it to attach.

### Notes

![The Terminal Session Note editor under the session tree, with a note on the dev server session](media/screenshots/note.png)

One free-form note per session, in the **Terminal Session Note**
editor. It lives under the session tree in the Explorer and as a tab
in the bottom panel; both show the same note.

- It follows the terminal you are in. Clicking a row in **Notes** pins
  that note instead, so you can read a stopped session's note without
  starting it.
- A session with a note shows `✎` before its name.
- Delete from the editor header or the Notes row, after a
  confirmation that shows the text. Emptying a note deletes it.
  Killing a session deletes its note.
- Notes are stored in `~/.terminal-sessions/notes.json`, apart from
  the session index. A rename keeps the note.

### Tags

![The Tags folder with one tag holding two separators and three sessions](media/screenshots/tags.png)

A tag names a set of sessions you start and stop together, for
example the sessions of one piece of work. A session can carry
several tags.

- **Tag sessions.** Select rows or tabs, right-click, **Tag…**.
  Check existing tags or type a new name.
- **Or save what is open.** **Save Open Tabs as Tag…** (the `+` on
  the Tags folder, or the `⋯` menu) puts every session tab in a tag,
  separators included, in tab order.
- **Start All in Tag** (▶ on the tag) starts the stopped sessions and
  opens tabs for the running ones, in the tag's order, each separator
  above its section. It asks first above three sessions.
- **Stop All in Tag** (■) stops the running ones. It asks first above
  three. Once no member has a tab, it closes the separator tabs this
  window opened for the tag.
- Drag rows inside a tag to reorder. Drop a session on a tag to add
  it. **Add Separator to Tag…** adds a section.
- Type `#research` in the filter to list one tag's sessions.
- Tags are shared by every workspace. Deleting a tag leaves its
  sessions alone; removing a tag's last session deletes the tag. A
  killed session is back in its tags after Restore.

### Separators in the tab list

![The separator look picker: lines, dots, bands, blocks and a blank row](media/screenshots/separator-look.png)

A long tab list reads better in sections. Pick
**─ Session Separator** from the terminal `+ ∨` dropdown, or
**Add Session Separator** from a tab's right-click menu. Type a name
(or none for a plain line; names are upper-cased), pick the look, and
drag the tab where the section starts. From the `+ ∨` dropdown, Esc
still adds a plain line (close the tab to drop it); from the tab menu,
Esc cancels.

- **Looks:** heavy, double or thin line, dots, band, solid block,
  light shade, or a blank row. Then the name's position and a length
  of 20, 30 or 42 characters.
- **─ Session Separator (Last Used)** asks only for the name.
  **─ Session Separator (Blank)** adds a blank row with no questions.
- Clicking a separator sends you back to the tab you were on.
- It is a real tab with an idle shell (about 2 MB, no tmux), so it
  keeps its place across a window reload.
- **Re-attach All** and **Restart All** recreate separators with the
  sessions, in order. After a reboot they may need a drag.
- Separators never show in the sidebar. They need a POSIX shell
  (macOS, Linux, WSL, Remote-SSH).

### Keep the tab of a stopped session

Normally **Stop** closes the session's tab. Right-click the tab,
**Keep Tab When Stopped** (on a row: **Toggle Keep Tab When
Stopped**), and Stop leaves the tab in place, its name greyed with
`⏸` in front. **Stop Session, Keep Tab** does it once.

- The stopped tab costs about 1 MB and no CPU.
- **Start**, from the tab, the row or a click on the row, brings the
  session back in that same tab.
- **Close Tab When Stopped** turns it off.

### Right-click menus

**On a session row**, top to bottom:

- **Note:** Terminal Sessions: Session Note.
- **Lifecycle:** Stop Session (keep in sidebar),
  Restart Session (kill + fresh shell), Switch to YOLO Mode
  (auto-approve) / Switch to Normal Mode (ask before acting),
  Lock (Protect from Kill) / Unlock (Allow Kill), Toggle Keep Tab When
  Stopped, Kill Session, Kill & Delete Data...
- **Organize:** Mark as Seen, Add to / Remove from Favorites,
  Move to Group..., Tag…, Rename...,
  Follow Conversation Title Again, Change Icon..., Change Color...,
  Mute / Unmute Notifications, Alert When Done / Stop Alert When Done,
  Terminal Sessions: Alert When Done Sound...
- **Open:** Start Session, Open in Editor Area (the tab next to your
  files), Fork Conversation (new parallel branch), Unlink from
  Branch Set, Resume Other Session... (Claude / Codex / Antigravity),
  Reveal Session Folder in Explorer / in Finder, View Conversation.
- **Copy:** Copy Last Conversation ID, Copy Last Conversation Path.

Kill and Kill & Delete Data are hidden on a locked session. Mute,
Alert When Done, Open in Editor Area and Fork are hidden on a stopped
one.

**On a terminal tab**: Add/Remove Favorite, Tag…, the YOLO switch,
Mute, Alert When Done, Mark as Seen, Fork, View Conversation, the Copy
entries, Start, Stop, Restart, Lock, Kill, plus Reveal in Terminal
Sessions View, Stop Session, Keep Tab, Keep / Close Tab When Stopped,
and **Add Session Separator** (also **(Last Used)**). Select several
tabs and Start, Stop, Restart, Kill, Lock, Mute, Alert When Done, Mark
as Seen, Favorite, Keep Tab and the YOLO switch apply to all of them.

**Inside the terminal**: Add/Remove Favorite, Reveal in Terminal
Sessions View, **Reveal in Finder** or **Reveal in Explorer** for a
path you selected, Reveal Session Folder, View Conversation and the
Copy entries.

[Back to contents](#contents)

## Clickable terminal output

Three link detectors on top of VS Code's own. They read the text as
drawn, so they work the same inside tmux.

- **Paths with spaces.** VS Code's detector stops at the first space.
  These paths become Cmd/Ctrl-clickable, checked on disk first, so
  there are no false links. Relative paths resolve against the
  workspace folders. Two spaces in a row end a path. `:line:col`
  opens at that position; folders reveal in the Explorer. A fragment
  alone on its line that ends in a file extension gets a "find file
  ending in..." search. Setting: `terminalSessions.pathLinks`.
- **Web addresses without `https://`.** `github.com/owner/repo` and
  the like become clickable. A list of known domain endings keeps
  file names such as `notes.md` out; endings that are also common
  file types (`.net`, `.ai`, `.app`, `.co`, `.me`, `.info`, `.pl`,
  `.in`) need a path after them. Setting: `terminalSessions.webLinks`.
- **Resume links** (`.../resume?agent=...&id=...`) are always
  clickable; see [Search and resume](#search-and-resume).

A path wrapped by the terminal cannot be checked, so ask your agent
to print long paths alone on their own line.

[Back to contents](#contents)

## Troubleshooting

### Claude Code looks scrambled in tmux

Claude Code's renderer redraws whole frames, which tmux records as
scrambled scrollback and duplicate prompts. The managed tmux config
sets `CLAUDE_CODE_NO_FLICKER=1` for every session, so Claude draws in
its own screen like `vim` and owns the mouse: drag-select, copy on
release, clicks and wheel scroll.

- It is on everywhere by default (`terminalSessions.claudeNoFlicker:
  auto`). `off` uses the classic renderer: the whole conversation is
  in tmux scrollback, but the wheel scrolls tmux, not Claude, and
  heavy redraws flicker a little.
- Changing it rewrites `tmux.conf`, replacing your edits there (a
  backup is kept), and reloads it. Restart the Claude session to
  apply.
- A shell started before the change does not get the variable:
  **Restart Session (kill + fresh shell)**.
- Outside tmux, **Fix Claude Code Rendering in Shell** adds the
  variable to your shell rc file.

### Drag-select or clicks dead inside Claude

The wheel scrolls Claude, but dragging selects nothing and buttons
ignore clicks. Almost always, `CLAUDE_CODE_DISABLE_MOUSE_CLICKS=1` is
still set somewhere: your `~/.zshrc` or `~/.bashrc`, the tmux server,
or the `env` block in `~/.claude/settings.json`. The extension checks
at startup and offers to fix it. **Fix Claude Code Mouse
(drag-select)** checks on demand. Then **Restart Session (kill + fresh
shell)** on running Claude sessions.

### Copy and paste

- **Shell output** (git, build logs): drag-select as usual.
  Double-click copies a word, triple-click a line. Copies go through
  `pbcopy`, `wl-copy`, `xclip` or `xsel`; with none installed, through
  the terminal (OSC 52). Right-click is left to the editor.
- **The Claude conversation:** drag-select the visible text, or press
  `Ctrl+O` then `[` inside Claude to put the conversation into tmux
  scrollback, then select. `Ctrl+O` then `/` searches inside Claude.
- **Cmd+F** and tmux search see only the scrollback, not the live
  Claude view.
- **Over Remote-SSH**, tmux copies reach your local clipboard with
  accents intact: drag in a shell, double or triple click, and the
  copy-mode keys. No setup on the remote.

### The managed tmux config

The extension writes `~/.terminal-sessions/tmux.conf`. It loads your
`~/.tmux.conf` first, then sets its own: prefix `Ctrl+A`, mouse on,
50,000 lines of scrollback, true colour, the system clipboard,
synchronized output, passthrough for agent escape sequences, modern
key encoding, and no status bar.

Sessions run on your default tmux server. If the extension starts
that server, the config applies to every session on it. If a server
already runs, the file is ignored until you choose **Reload tmux
config**.

When an update changes it, a message offers to regenerate it; the old
file is backed up next to it. **Open tmux.conf** edits it,
**Reload tmux config** applies it to running sessions.

| Key | Action |
|---|---|
| `Ctrl+A q` | Menu: copy mode, paste, splits, zoom, rename, kill, respawn, reload |
| `Ctrl+A Ctrl+A` | Sends a literal `Ctrl+A` |
| Mouse drag | Copies and leaves copy mode (inside Claude, Claude handles it) |
| Double / triple click | Copies a word / a line |
| Mouse wheel | Scrolls 1 line per tick |
| `q`, `Esc`, `Enter`, a click, or the wheel back at the bottom | Leaves copy mode |

### Recovering without the extension

Everything is plain tmux. Sessions are named
`ts-<8-character workspace hash>-<tab number>`, so two projects or two
git worktrees never collide. The hash comes from the first workspace
folder; `terminalSessions.sessionPrefix` changes the `ts`.
`~/.terminal-sessions/index.json` maps the hashes to folders.

```bash
tmux ls                          # list sessions
tmux attach -t =ts-a3f2c71d-1    # attach from any terminal
tmux kill-session -t =ts-...     # kill one if the extension cannot
```

The `=` asks for that exact name: without it, `ts-a3f2c71d-1` would
also match `ts-a3f2c71d-10`.

### Windows

tmux does not run on native Windows. Open the folder in **WSL** or
over **Remote-SSH** and install the extension there; see
[Remote-SSH and WSL](#remote-ssh-and-wsl). On native Windows the
view says so and the extension leaves `+` alone.

### Report a problem

Open an issue on
[GitHub](https://github.com/dontpayfull/ai-terminal-sessions/issues).

[Back to contents](#contents)

## Commands and settings

### Commands

In the Command Palette, under `Terminal Sessions:` unless noted.
Session actions are on the row and tab menus, described above.

<details>
<summary>Show the commands</summary>

| Command | What it does |
|---|---|
| New Persistent Terminal | Opens a tmux-wrapped terminal for this workspace |
| Attach to Session... | Picks any session, in any workspace |
| Resume All For Workspace | Opens a tab for every detached session here |
| Restart All Sessions | Fresh shell for every session tab; agents resume |
| Search & Resume Conversations (titles, your messages, the agent's answers)... | Searches every past conversation and resumes one (no prefix) |
| Resume Conversation by ID... | Resumes a conversation from its id (no prefix) |
| Filter This List (type to narrow the sessions below)... | Filters the tree as you type |
| Search Sessions (Name, Folder, Group)... | The same match as a quick pick |
| Install AI Agent Hooks (Claude / Codex / Antigravity) | Writes the hooks and the OpenCode plugin |
| Uninstall AI Agent Hooks | Removes them |
| Set as Default Terminal Profile | Makes `+` open persistent sessions |
| Restore Previous Default Terminal | Gives `+` its old default back |
| Where Notifications Appear... | Native, toast, both or never |
| Toggle All Notifications (Global) | The bell in the view toolbar |
| Test Native Notification | Sends a sample notification |
| Mark All Sessions as Seen | Clears every verdict and tab mark |
| Toggle YOLO Mode | Turns auto-approve on or off for a session |
| Kill All Sessions for This Workspace | Kills this project's sessions |
| Kill All Stale Sessions | Kills tabless sessions older than `pruneAfterDays`, every workspace |
| Recreate Sessions from Index (after reboot) | Shows the after-reboot offer again |
| Change Sidebar Sort / Change Sidebar Filter | Sort order; all, running or stopped |
| Keep Claude Transcripts (Stop 30-Day Deletion)... | Sets `cleanupPeriodDays` to 3650 |
| Open tmux.conf / Reload tmux config | Edits or applies the managed config |
| Fix Claude Code Rendering in Shell | Adds `CLAUDE_CODE_NO_FLICKER=1` to your rc file |
| Fix Claude Code Mouse (drag-select) | Removes `CLAUDE_CODE_DISABLE_MOUSE_CLICKS` |

</details>

### Settings

All start with `terminalSessions.`.

<details>
<summary>Show the settings, by topic</summary>


#### Sessions and restore

| Setting | Default | What it does |
|---|---|---|
| `tmuxPath` | `""` | Path to tmux; empty looks in common places and `PATH` |
| `sessionPrefix` | `"ts"` | Prefix of tmux session names |
| `enabledAgents` | `[]` | Agents to track; empty detects them |
| `autoRestore` | `"ask"` | On open: `auto`, `ask` or `off` |
| `autoRestoreMaxAgeHours` | `72` | Skip older sessions when restoring |
| `pruneAfterDays` | `14` | Age for **Kill All Stale Sessions** (`0` = off) |
| `killedLimit` | `50` | Killed sessions kept for Restore |

#### Sidebar

| Setting | Default | What it does |
|---|---|---|
| `sidebarSortMode` | `"created"` | `custom`, `mru`, `created`, `alphabetical` |
| `sidebarFilterMode` | `"all"` | `all`, `running` or `stopped` |
| `sidebarWorkspaceScope` | `"all"` | `all`, or `current` for this window's folders |
| `showSessionsFolder` | `true` | Gather folders under one **Sessions** folder |
| `showNotesFolder` | `true` | Show **Notes** |
| `showFavoritesFolder` | `true` | Show **Favorite Sessions** |
| `showOpenFolder` | `true` | Show **Active Sessions** |
| `showBackgroundFolder` | `true` | Show **Background Sessions** |
| `showActivityFolder` | `true` | Show **Recent Sessions** |
| `showKilledFolder` | `true` | Show **Killed Sessions** |
| `activityLimit` | `50` | Sessions listed in Recent |
| `revealActiveSession` | `true` | Focusing a terminal selects its row |
| `claudeSidebarDetails` | `"auto"` | Detail rows: `auto`, `always`, `collapsed`, `off` |
| `contextWarnPct` | `0.8` | Context share that adds the `⚠` |
| `showCompletedSubagents` | `true` | Keep finished subagents listed |
| `unreadBadges` | `true` | Keep a turn's verdict until you look |
| `transcriptExpiryWarnDays` | `20` | Warn before Claude deletes transcripts |

#### Tabs and names

| Setting | Default | What it does |
|---|---|---|
| `tabStateText` | `"on"` | Agent state on terminal tabs |
| `tabStateStyle` | `"blue"` | Text mark with `${sequence}`: `blue`, `dark`, `glyphs`, `words` |
| `tabStateClear` | `"seen"` | Green leaves on your next visit, or `timer` |
| `tabStateClearMinutes` | `30` | Minutes under `timer` (1 to 1440) |
| `followConversationTitle` | `true` | Name sessions after their conversation |
| `renameConversation` | `"ask"` | Rename also names the conversation: `ask`, `always`, `never` |
| `confirmYoloSwitch` | `true` | Ask before switching to YOLO |

#### Notification settings

| Setting | Default | What it does |
|---|---|---|
| `notifyOnClaudeStop` | `true` | Done notification, every agent |
| `notifyOnClaudeWaiting` | `true` | Needs-you notification, every agent |
| `nativeNotifications` | `"auto"` | `auto`, `always`, `both`, `never` |
| `waitingAlertStyle` | `"banner"` | `banner`, or `alert` for a dialog that stays |
| `claudeStopMinDurationSeconds` | `15` | Skip done for shorter turns |
| `notificationSound` | `"Glass"` | macOS sound for done |
| `notificationSoundWaiting` | `"Sosumi"` | macOS sound for needs-you |
| `notificationSoundAlert` | `"Crystals"` | Sound for Alert When Done |
| `notificationGrouping` | `true` | One banner per session |
| `bannerTimeoutSeconds` | `0` | Withdraw banners after N seconds (`0` = off) |
| `brandedNotifier` | `false` | macOS: post with the extension's own icon and entry |
| `notificationSenderIcon` | `false` | Older icon option, `terminal-notifier` 2.x only |
| `toastSound` | `true` | Play the sound for in-editor toasts too |
| `toastAutoDismissSeconds` | `8` | Under `both`, fade a needs-you toast (`0` = sticky) |

#### Terminal and tmux

| Setting | Default | What it does |
|---|---|---|
| `claudeNoFlicker` | `"auto"` | `CLAUDE_CODE_NO_FLICKER`: `auto` and `on` set it, `off` does not |
| `pathLinks` | `true` | Clickable paths with spaces |
| `webLinks` | `true` | Clickable web addresses without `https://` |

</details>

[Back to contents](#contents)

## How it works

VS Code's own persistent terminals survive a window reload, not a
full quit: the shells die with the editor. This extension puts each
terminal in a tmux session whose server runs apart from the editor.

1. **tmux keeps the processes.** Each terminal runs
   `tmux new-session -A` on a named session: it attaches when the
   session exists and creates it otherwise. The editor can go away;
   the shells and everything they started stay with the tmux server.
2. **A managed tmux config** tunes tmux for the editor's terminal
   (see [The managed tmux config](#the-managed-tmux-config)).
3. **Agent state comes from hooks and transcripts.** The hooks (or
   the OpenCode plugin) send each agent's events, tagged with its
   tmux session, to `~/.terminal-sessions/agent-events.log`. The
   extension also reads each agent's transcript for the model,
   tokens, context and cost. The sidebar merges both.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

Copyright © 2026 [DontPayFull](https://www.dontpayfull.com) and contributors.
Released under the [MIT License](LICENSE).

---

<p align="center">
Made with ❤️ by the <a href="https://www.dontpayfull.com">DontPayFull</a> team<br>
<sub>Coupons &amp; discount codes for 20,000+ stores</sub><br>
<sub><a href="https://www.dontpayfull.com/labs/terminal-sessions/">Terminal Sessions on DontPayFull Labs</a></sub>
</p>
