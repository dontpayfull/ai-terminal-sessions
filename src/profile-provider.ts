import * as vscode from 'vscode';
import { execFileSync } from 'child_process';
import { PROFILE_ID, getConfig } from './config';
import * as tmux from './tmux';
import { currentWorkspace, sessionName, parseSessionName, windowFolderPaths, belongsToWindow } from './workspace-id';
import { SessionIndex } from './session-manager';
import { SessionLabel } from './types';
import { isNativeWindows } from './default-profile';
import { runTabWalk } from './tab-order';

function iconFromMeta(meta: SessionLabel | undefined): vscode.ThemeIcon {
  const id = meta?.icon || 'terminal-bash';
  const color = meta?.color ? new vscode.ThemeColor(meta.color) : undefined;
  return new vscode.ThemeIcon(id, color);
}

function colorFromMeta(meta: SessionLabel | undefined): vscode.ThemeColor | undefined {
  return meta?.color ? new vscode.ThemeColor(meta.color) : undefined;
}

function displayName(label: string | undefined, folder: string, tabId: number): string {
  const tabPart = `#${tabId}`;
  const trimmed = (label || '').trim();
  if (trimmed.length > 0) return `${trimmed} ${tabPart}`;
  return `${folder}${tabPart}`;
}

export function registerPersistentProfile(index: SessionIndex): vscode.Disposable {
  setTerminalLookupIndex(index);
  return vscode.window.registerTerminalProfileProvider(PROFILE_ID, {
    async provideTerminalProfile() {
      const cfg = getConfig();
      const tmuxPath = await tmux.detectTmuxPath(cfg.tmuxPath);
      if (!tmuxPath) {
        if (isNativeWindows()) {
          await vscode.window.showErrorMessage(
            'Persistent sessions need tmux, which does not run on Windows. Open the '
            + 'folder in WSL or over Remote-SSH, or pick another profile from the + menu.',
          );
          throw new Error('tmux unavailable on Windows');
        }
        // Homebrew is a macOS answer; on Linux the package manager varies, so
        // the instructions page is the honest suggestion there.
        const brew = process.platform === 'darwin' ? ['Install via Homebrew'] : [];
        const choice = await vscode.window.showErrorMessage(
          'tmux is not installed. Terminal Sessions needs tmux to provide persistent terminals.',
          ...brew, 'Install Instructions', 'Dismiss',
        );
        if (choice === 'Install via Homebrew') {
          const term = vscode.window.createTerminal('install tmux');
          term.show();
          term.sendText('brew install tmux');
        } else if (choice === 'Install Instructions') {
          vscode.env.openExternal(vscode.Uri.parse('https://github.com/tmux/tmux/wiki/Installing'));
        }
        throw new Error('tmux missing');
      }

      const ws = currentWorkspace();
      if (!ws) {
        const name = `${cfg.sessionPrefix}-adhoc-${Date.now().toString(36).slice(-6)}`;
        return new vscode.TerminalProfile({
          name: `adhoc-${name.slice(-6)}`,
          shellPath: tmuxPath,
          shellArgs: tmux.buildAttachOrCreateArgs(name, process.env.HOME || '/'),
        });
      }

      index.recordWorkspace(ws.hash, ws.path, ws.label);
      const tabId = await nextSafeTabId(index, tmuxPath, cfg.sessionPrefix, ws.hash);
      const name = sessionName(cfg.sessionPrefix, ws.hash, tabId);
      index.recordSession(ws.hash, name);
      const meta = index.getSessionMeta(ws.hash, name);
      const termName = displayName(meta?.label, ws.label, tabId);

      return new vscode.TerminalProfile({
        name: termName,
        shellPath: tmuxPath,
        shellArgs: tmux.buildAttachOrCreateArgs(name, ws.path),
        iconPath: iconFromMeta(meta),
        color: colorFromMeta(meta),
      });
    },
  });
}

/**
 * Next tab id that won't collide with a LIVE tmux session, even when the index is
 * stale or empty (e.g. after a corrupt-index reset while tmux sessions are still
 * alive). getNextTabId alone reads only the index; a reused id fed to
 * `new-session -A -s` would silently attach a second client to the existing
 * session (both panes mirror each other) instead of creating a fresh one.
 */
export async function nextSafeTabId(
  index: SessionIndex,
  tmuxPath: string,
  prefix: string,
  hash: string,
): Promise<number> {
  let tabId = index.getNextTabId(hash, prefix);
  try {
    const rows = await tmux.listSessions(tmuxPath, prefix);
    let maxLive = 0;
    for (const r of rows) {
      const p = parseSessionName(r.name, prefix);
      if (p && p.hash === hash && p.tabId > maxLive) maxLive = p.tabId;
    }
    if (maxLive + 1 > tabId) tabId = maxLive + 1;
  } catch { /* tmux not listing — fall back to the index id */ }
  return tabId;
}

export function sessionNameForTerminal(t: vscode.Terminal): string | undefined {
  const opts = t.creationOptions;
  if (!opts || typeof opts !== 'object' || 'pty' in opts) return undefined;
  const shellArgs = (opts as vscode.TerminalOptions).shellArgs;
  if (!shellArgs) return undefined;
  const args = Array.isArray(shellArgs) ? shellArgs : [shellArgs];
  const sIdx = args.indexOf('-s');
  const tIdx = args.indexOf('-t');
  const nameIdx = sIdx >= 0 ? sIdx + 1 : (tIdx >= 0 ? tIdx + 1 : -1);
  if (nameIdx < 0 || nameIdx >= args.length) return undefined;
  // `-t =name` is tmux's exact-match form (buildAttachArgs) — strip the marker.
  return args[nameIdx].replace(/^=/, '');
}

/**
 * Locate the VS Code terminal currently bound to a tmux session.
 * Two-stage match:
 *  1. shellArgs contain the tmux name after `-s` / `-t` (primary, exact)
 *  2. terminal name ends with `#<tabId>` (fallback for terminals VS Code
 *     restored across window reloads where creationOptions are trimmed)
 * Within each stage, prefer a live terminal over an exited one so we
 * never reattach to a "process exited" ghost when a working tab exists.
 *
 * Tab ids repeat across workspaces (every project has a `#1`), so stage 2
 * takes a tab only when the index names this session as its one owner
 * (resolveSessionNameForTerminal): a tab is never handed to two sessions.
 */
export function findTerminalForSession(name: string): vscode.Terminal | undefined {
  const byArgs: vscode.Terminal[] = [];
  for (const t of vscode.window.terminals) {
    if (sessionNameForTerminal(t) === name) byArgs.push(t);
  }
  const live = byArgs.find(t => !t.exitStatus);
  if (live) return live;
  if (byArgs.length > 0) return byArgs[0];

  const m = /-(\d+)$/.exec(name);
  if (!m) return undefined;
  const suffix = '#' + m[1];
  const byName: vscode.Terminal[] = [];
  for (const t of vscode.window.terminals) {
    if (!t.name || !t.name.endsWith(suffix)) continue;
    if (sessionNameForTerminal(t) !== undefined) continue;
    if (lookupIndex && resolveSessionNameForTerminal(t, lookupIndex, getConfig().sessionPrefix) !== name) continue;
    byName.push(t);
  }
  return byName.find(t => !t.exitStatus) ?? byName[0];
}

/** A tab's name without the parked mark (the extension's, not part of the
 *  label). */
function unparkedName(t: vscode.Terminal): string {
  const name = t.name || '';
  return (name.startsWith(PARKED_PREFIX.trim()) ? name.slice(PARKED_PREFIX.trim().length) : name).trim();
}

/** A tab's name without the parked mark and its `#<id>`. */
function tabLabelPart(t: vscode.Terminal): string {
  return unparkedName(t).replace(/#\d+\s*$/, '').trim();
}

/** The index findTerminalForSession uses to tell same-`#<id>` tabs of
 *  different workspaces apart. Set at activation. */
let lookupIndex: SessionIndex | undefined;
export function setTerminalLookupIndex(index: SessionIndex | undefined): void {
  lookupIndex = index;
}

/**
 * Resolve the tmux session name for a terminal, robust to window reloads.
 * VS Code trims `creationOptions` on restored terminals, so the primary
 * shellArgs-based lookup (`sessionNameForTerminal`) returns undefined for the
 * ⚠ "disconnected" tabs left after a reload. Fall back to the tab label, which
 * still ends with `#<tabId>`, and find the matching session in the index.
 */
export function resolveSessionNameForTerminal(
  t: vscode.Terminal,
  index: SessionIndex,
  prefix: string,
): string | undefined {
  const direct = sessionNameForTerminal(t);
  if (direct) return direct;

  const m = /#(\d+)\s*$/.exec(t.name || '');
  if (!m) return undefined;
  const tabId = parseInt(m[1], 10);

  // tabId is unique per workspace but not globally: every project has a #1.
  const matches: { name: string; hash: string }[] = [];
  for (const [hash, ws] of Object.entries(index.getAllWorkspaces())) {
    for (const sName of Object.keys(ws.sessions || {})) {
      const parsed = parseSessionName(sName, prefix);
      if (parsed && parsed.tabId === tabId) matches.push({ name: sName, hash: parsed.hash || hash });
    }
  }
  if (matches.length === 0) return undefined;
  // Several fit: the one whose workspace is open in this window, if exactly
  // one is; else nobody (a guess would attach, close or rename another
  // project's tab).
  const folders = windowFolderPaths();
  const pick = (fits: typeof matches): string | undefined => {
    if (fits.length === 1) return fits[0].name;
    const here = fits.filter(c => belongsToWindow(
      { workspaceHash: c.hash, workspacePath: index.getWorkspace(c.hash)?.path ?? '' }, folders));
    return here.length === 1 ? here[0].name : undefined;
  };
  // 1. The tab name recorded for the session, as given or followed (Follow
  //    Conversation Title names a tab after its conversation, not its project).
  const full = (t.name || '').trim();
  const bare = unparkedName(t);
  const byRecorded = matches.filter(c => {
    const meta = index.getSessionMeta(c.hash, c.name);
    return [meta?.tabName, meta?.followedTabName].some(n => !!n && (n.trim() === full || n.trim() === bare));
  });
  if (byRecorded.length > 0) return pick(byRecorded);
  // 2. The label part, which displayName() renders: the session's custom
  //    label, or (when unlabeled) its workspace's.
  const labelPart = tabLabelPart(t);
  if (labelPart) {
    const byLabel = matches.filter(c => {
      const label = index.getSessionMeta(c.hash, c.name)?.label?.trim();
      return label ? label === labelPart : index.getWorkspace(c.hash)?.label === labelPart;
    });
    if (byLabel.length > 0) return pick(byLabel);
  }
  // 3. Nothing in the name says whose it is (a title not recorded yet).
  return pick(matches);
}

/**
 * The open tab attached to `name`, identified only by evidence that cannot
 * point at another workspace's session: this window's shell args, else the
 * tab's live tmux client. Never by the `#<id>` suffix of the tab name.
 */
export async function findVerifiedTabForSession(name: string): Promise<vscode.Terminal | undefined> {
  for (const t of vscode.window.terminals) {
    if (!t.exitStatus && sessionNameForTerminal(t) === name) return t;
  }
  return findLiveTerminalByProcess(name);
}

/**
 * Last-resort identity: read the terminal's live process. The tmux name we need
 * is right there in `tmux … attach-session -t <name>` even when (a) a reload
 * trimmed the shellArgs and (b) the user renamed the tab so it no longer carries
 * the `#<tabId>` we'd otherwise match on. Rename-proof and reload-proof.
 */
export async function tmuxNameFromTerminalProcess(t: vscode.Terminal): Promise<string | undefined> {
  let pid: number | undefined;
  try { pid = await t.processId; } catch { pid = undefined; }
  if (!pid) return undefined;
  try {
    const out = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
    });
    // Match BOTH resume forms the extension emits: attach-session -t <name> and
    // new-session -A -s <name> (the profile "+ New Persistent Terminal" path).
    // Matching only -t left every profile-created, renamed, reloaded terminal
    // unresolvable — the PID fallback would find nothing and the session looked
    // dead to Reveal / Open Folder.
    const m = /(?:new-session|attach-session)\b.*?\s-(?:t|s)\s+(\S+)/.exec(out)
      || /\s-[ts]\s+(\S+)/.exec(out);
    // Strip tmux's `=` exact-match marker (attach-session -t =name).
    return m ? m[1].replace(/^=/, '') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Among the live terminals whose shellArgs are gone (reload-restored), find the
 * one whose tmux client is attached to `name`. One `ps` per candidate, so only
 * called on the miss path of openTerminalForSession.
 */
async function findLiveTerminalByProcess(name: string): Promise<vscode.Terminal | undefined> {
  for (const t of vscode.window.terminals) {
    if (t.exitStatus) continue;
    if (sessionNameForTerminal(t) !== undefined) continue;
    const opts = t.creationOptions;
    if (opts && typeof opts === 'object' && 'pty' in opts) continue;
    if (await tmuxNameFromTerminalProcess(t) === name) return t;
  }
  return undefined;
}

/**
 * Resolve a terminal's tmux session name, robust to BOTH window reloads (trimmed
 * shellArgs) AND user-renamed tabs (no `#<tabId>` in the label). Tries the cheap
 * synchronous paths first (shellArgs, then tab label), then falls back to the
 * live process args via PID.
 */
export async function resolveTmuxNameForTerminalLive(
  t: vscode.Terminal,
  index: SessionIndex,
  prefix: string,
): Promise<string | undefined> {
  // The tab's own process first: a name can fit another project's session
  // (same title, same #<id>); the tmux client it runs cannot.
  const direct = sessionNameForTerminal(t);
  if (direct) return direct;
  const byProcess = await tmuxNameFromTerminalProcess(t);
  if (byProcess) return byProcess;
  return resolveSessionNameForTerminal(t, index, prefix);
}

/** In front of a parked session's tab name. */
export const PARKED_PREFIX = '\u23f8 ';

/** Follow Conversation Title: the title a session's tab opens with, if any
 *  (lives in title-follow.ts). */
let followedTitle: ((sessionName: string) => string | undefined) | undefined;
export function setFollowedTitleSource(fn: ((sessionName: string) => string | undefined) | undefined): void {
  followedTitle = fn;
}
export function followedTitleFor(sessionName: string): string | undefined {
  return followedTitle?.(sessionName);
}

/** Renames an open tab (lives in commands.ts, next to the rename tracker). */
let retitler: ((tab: vscode.Terminal, name: string) => Promise<void>) | undefined;
export function setTabRetitler(fn: (tab: vscode.Terminal, name: string) => Promise<void>): void {
  retitler = fn;
}

/** Drop the ⏸ from a tab whose session runs again. Awaited before the tab is
 *  shown: the rename briefly activates the tab and then gives the previously
 *  active one back, which must not be the last word. */
async function clearParkedTitle(tab: vscode.Terminal): Promise<void> {
  if (retitler && tab.name.startsWith(PARKED_PREFIX)) await retitler(tab, tab.name.slice(PARKED_PREFIX.length));
}

export async function openTerminalForSession(
  name: string,
  cwd?: string,
  index?: SessionIndex,
  forceNew = false,
  location?: vscode.TerminalLocation,
): Promise<vscode.Terminal | undefined> {
  // A parked session (Stop on a keep-tab session) still has its tab. Every
  // start path clears the stopped flag before it opens the terminal: bring the
  // session back to a shell in that same tab instead of opening a second one.
  // Still stopped means a plain attach, and a new tab says ⏸ too.
  let parkedTitle = false;
  if (index) {
    const cfg0 = getConfig();
    const parsed0 = parseSessionName(name, cfg0.sessionPrefix);
    const meta0 = parsed0 ? index.getSessionMeta(parsed0.hash, name) : undefined;
    if (parsed0 && meta0?.parked) {
      const tp = await tmux.detectTmuxPath(cfg0.tmuxPath);
      if (tp && await tmux.isParked(tp, name)) {
        if (meta0.stopped) parkedTitle = true;
        else {
          const at = cwd || meta0.folderPath || index.getWorkspace(parsed0.hash)?.path || process.env.HOME || '/';
          try {
            await tmux.unparkSession(tp, name, at);
          } catch (e) {
            // Still on its placeholder: keep it stopped so Start stays offered.
            index.setSessionStopped(parsed0.hash, name, true);
            throw e;
          }
          index.setSessionParked(parsed0.hash, name, false);
          // Reuse only the tab proven to be this session's. The `#<id>` name
          // match below could hand back another workspace's tab, and the
          // caller types a resume into whatever comes back. No proven tab
          // (closed, or in another window): a new one.
          const kept = await findVerifiedTabForSession(name);
          if (kept) {
            await clearParkedTitle(kept);
            kept.show();
            setTimeout(() => { try { kept.show(); } catch { /* disposed */ } }, 0);
            return kept;
          }
          forceNew = true;
        }
      } else {
        // The placeholder is gone (killed, reboot): the flag is stale.
        index.setSessionParked(parsed0.hash, name, false);
        // The kept tab can outlive it: restored after the tmux server died, it
        // ran its own `new-session -A` and made the session again, as a plain
        // shell. A start brings that tab up instead of opening a second one.
        // Only while a tmux client is attached: a session just made again by
        // a kill-and-recreate has none, and its old tab may still be closing.
        const attached = tp && !meta0.stopped
          && (await tmux.listSessions(tp, cfg0.sessionPrefix).catch(() => [])).some(r => r.name === name && r.attached);
        if (attached) {
          const kept = await findVerifiedTabForSession(name);
          if (kept) {
            await clearParkedTitle(kept);
            kept.show();
            setTimeout(() => { try { kept.show(); } catch { /* disposed */ } }, 0);
            return kept;
          }
        }
      }
    }
  }
  if (!forceNew) {
    const existing = findTerminalForSession(name);
    if (existing && !existing.exitStatus) {
      if (!parkedTitle) await clearParkedTitle(existing);
      existing.show();
      // Re-assert focus on the next tick: a sidebar TreeItem click (and the
      // refreshSidebar that follows) can leave keyboard focus on the tree, so
      // show() alone often isn't enough — you'd have to click the terminal to
      // type. Re-showing after the click settles puts the cursor in the terminal.
      setTimeout(() => { try { existing.show(); } catch { /* disposed */ } }, 0);
      // If this pane was left in copy-mode (scrolled up to read), exit it so the
      // terminal is ready to type the moment you switch to it — no extra click.
      void tmux.detectTmuxPath(getConfig().tmuxPath).then(tp => {
        if (tp) void tmux.exitCopyMode(tp, name);
      });
      return existing;
    }
    // A "process exited" ghost (yellow ⚠ in the picker) — dispose it so
    // the user doesn't end up with both the dead pane and a live one.
    if (existing) {
      try { existing.dispose(); } catch { /* already gone */ }
    }
    // Neither shellArgs nor the tab name identified a live tab. Before opening
    // a SECOND tmux client on this session (a duplicate tab that mirrors the
    // first keystroke for keystroke), ask the live processes: a reload-restored
    // tab has no shellArgs, and its name may have been changed by the user (or
    // reset to "tmux" by an empty title sequence), so both cheap stages miss it.
    const byPid = await findLiveTerminalByProcess(name);
    if (byPid) {
      if (!parkedTitle) await clearParkedTitle(byPid);
      byPid.show();
      setTimeout(() => { try { byPid.show(); } catch { /* disposed */ } }, 0);
      void tmux.detectTmuxPath(getConfig().tmuxPath).then(tp => {
        if (tp) void tmux.exitCopyMode(tp, name);
      });
      return byPid;
    }
  }

  const cfg = getConfig();
  const tmuxPath = await tmux.detectTmuxPath(cfg.tmuxPath);
  if (!tmuxPath) return undefined;

  let termName = name;
  let meta: SessionLabel | undefined;
  // Resolve the cwd VS Code should label the terminal with. Tmux remembers
  // its own working directory regardless of what we pass — but VS Code's
  // terminal panel groups tabs by this `cwd`, so passing the session's
  // original folder (the subfolder it was created in via right-click → New
  // Persistent in Folder) keeps reattached terminals visually grouped with
  // their originals instead of drifting to the workspace root and looking
  // like a duplicate.
  let resolvedCwd: string | undefined = cwd;
  if (index) {
    const parsed = parseSessionName(name, cfg.sessionPrefix);
    if (parsed) {
      meta = index.getSessionMeta(parsed.hash, name);
      const ws = index.getWorkspace(parsed.hash);
      const followed = followedTitle?.(name);
      termName = (parkedTitle ? PARKED_PREFIX : '') + displayName(followed ?? meta?.label, ws?.label || parsed.hash, parsed.tabId);
      // Remembered, so turning following off gives this tab its own name back.
      index.setSessionFollowedTabName(parsed.hash, name, followed ? termName : undefined);
      if (!resolvedCwd) resolvedCwd = meta?.folderPath || ws?.path;
    }
  }

  const terminal = vscode.window.createTerminal({
    name: termName,
    shellPath: tmuxPath,
    shellArgs: tmux.buildAttachArgs(name),
    cwd: resolvedCwd,
    iconPath: iconFromMeta(meta),
    color: colorFromMeta(meta),
    ...(location !== undefined ? { location } : {}),
  });
  terminal.show();
  void tmux.exitCopyMode(tmuxPath, name);
  return terminal;
}

/** Where an open tab sits. The API gives a terminal no location, and the user
 *  can move one either way: an editor tab carrying the tab's name is the only
 *  sign. Two tabs sharing a name, one in each place, cannot be told apart. */
function tabPlace(term: vscode.Terminal): 'editor' | 'panel' | 'unknown' {
  let inEditor = 0;
  for (const g of vscode.window.tabGroups.all) {
    for (const t of g.tabs) {
      if (t.input instanceof vscode.TabInputTerminal && t.label === term.name) inEditor++;
    }
  }
  if (inEditor === 0) return 'panel';
  const named = vscode.window.terminals.filter(t => t.name === term.name).length;
  return inEditor >= named ? 'editor' : 'unknown';
}

/** The editor area's active tab when it is a terminal: its group and label.
 *  The API hands out new tab objects as the tab model changes. */
function activeEditorTerminal(): { column: number; label: string } | undefined {
  const group = vscode.window.tabGroups.activeTabGroup;
  const tab = group?.activeTab;
  return tab?.input instanceof vscode.TabInputTerminal ? { column: group.viewColumn, label: tab.label } : undefined;
}

/** Opens the session in the editor area, next to the files. A new tab is made
 *  there; an open tab in the panel moves there. VS Code's move command moves
 *  the panel's active tab, so it runs only when this tab is surely in the
 *  panel and is the active one: run on a tab already in the editor, it would
 *  move some other terminal. In doubt, the tab is only shown. */
export function openSessionInEditor(
  name: string,
  index?: SessionIndex,
): Promise<vscode.Terminal | undefined> {
  // As a tab walk of its own, from the first show to the move: a second
  // Open in Editor Area, or a walk through the tabs, must not change the
  // active tab in between.
  return runTabWalk(async () => {
    const before = new Set(vscode.window.terminals);
    // Before the tab is first shown: showing a tab in the editor area makes
    // it the editor's active tab.
    const editorBefore = activeEditorTerminal();
    const term = await openTerminalForSession(name, undefined, index, false, vscode.TerminalLocation.Editor);
    // No tab, or a new one, made in the editor area.
    if (!term || !before.has(term)) return term;
    // Move only a tab proven to be this session's: one matched by its `#<id>`
    // name alone may be another workspace's session. Bounded: the proof can
    // wait on a terminal's process id, and the tab walks queue behind this.
    if (!term.name) return term;
    const proven = await Promise.race([
      findVerifiedTabForSession(name),
      new Promise<undefined>(r => setTimeout(() => r(undefined), 3000)),
    ]);
    if (proven !== term) return term;
    if (term.exitStatus || tabPlace(term) !== 'panel') return term;
    term.show();
    for (let i = 0; i < 20 && vscode.window.activeTerminal !== term; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(r => setTimeout(r, 50));
    }
    if (vscode.window.activeTerminal !== term) return term;
    // Let the editor's tab model catch up with the show. A tab in the panel
    // leaves the editor's active tab as it was; a tab that was in the editor
    // all along, its label out of step with its name, becomes that tab.
    await new Promise(r => setTimeout(r, 100));
    const editorNow = activeEditorTerminal();
    if (editorNow && (editorNow.column !== editorBefore?.column || editorNow.label !== editorBefore.label)) return term;
    if (editorNow?.label === term.name) return term;
    if (vscode.window.activeTerminal !== term || tabPlace(term) !== 'panel') return term;
    await vscode.commands.executeCommand('workbench.action.terminal.moveToEditor');
    return term;
  });
}

export function metaIconAndColor(meta: SessionLabel | undefined): {
  icon: vscode.ThemeIcon;
  color: vscode.ThemeColor | undefined;
} {
  return { icon: iconFromMeta(meta), color: colorFromMeta(meta) };
}
