import * as vscode from 'vscode';
import type { SessionInfo } from '../types';
import { belongsToWindow, parseSessionName } from '../workspace-id';

/** What the sidebar shows under `sidebarWorkspaceScope: current`. */
export interface WorkspaceScope {
  /** Sessions the tree lists. */
  shown: SessionInfo[];
  /** Sessions of other windows' workspaces, left out. */
  hidden: SessionInfo[];
  /** Foreign workspaces listed only for the sessions attached in this window:
   *  workspace hash → those session names. Their other sessions stay hidden. */
  attachedOnly: Map<string, Set<string>>;
}

/**
 * Split sessions into this window's and everyone else's. A workspace is this
 * window's when it is one of the open folders (see belongsToWindow); all its
 * sessions show. A session of another workspace shows only when one of this
 * window's terminal tabs is verifiably attached to it (`attached`, see
 * AttachedTabs), and then alone: attaching one session must not bring that
 * project's whole list back.
 */
export function scopeSessions(
  sessions: readonly SessionInfo[],
  folders: readonly string[],
  attached: ReadonlySet<string>,
): WorkspaceScope {
  const own = new Map<string, boolean>();
  const isOwn = (s: SessionInfo): boolean => {
    let v = own.get(s.workspaceHash);
    if (v === undefined) {
      v = belongsToWindow(s, folders);
      own.set(s.workspaceHash, v);
    }
    return v;
  };
  const shown: SessionInfo[] = [];
  const hidden: SessionInfo[] = [];
  const attachedOnly = new Map<string, Set<string>>();
  for (const s of sessions) {
    if (isOwn(s)) { shown.push(s); continue; }
    if (attached.has(s.name)) {
      shown.push(s);
      let names = attachedOnly.get(s.workspaceHash);
      if (!names) { names = new Set(); attachedOnly.set(s.workspaceHash, names); }
      names.add(s.name);
      continue;
    }
    hidden.push(s);
  }
  return { shown, hidden, attachedOnly };
}

/**
 * The same rule as scopeSessions for one tmux session name, without the
 * enriched session list (the view badge counts tracker snapshots by name).
 * `pathOf` gives a workspace hash's recorded path.
 */
export function nameInScope(
  name: string,
  prefix: string,
  folders: readonly string[],
  attached: ReadonlySet<string>,
  pathOf: (hash: string) => string,
): boolean {
  if (attached.has(name)) return true;
  const p = parseSessionName(name, prefix);
  if (!p) return false;
  return belongsToWindow({ workspaceHash: p.hash, workspacePath: pathOf(p.hash) }, folders);
}

/** A failed or negative process lookup is retried after this long, not on
 *  every refresh. Short, like the Open folder's lookup: right after a reload
 *  the tmux client can appear a moment after the tab, and a miss here hides
 *  the attached session. */
const MISS_RETRY_MS = 15_000;

/**
 * The tmux sessions this window's terminal tabs are attached to, verified:
 * from the tab's own shell args or, for reload-restored tabs, from its tmux
 * client process. Never from the tab label: two projects can share a label and
 * a tab id, and the workspace scope must not pick the wrong one.
 */
export class AttachedTabs {
  private cache = new WeakMap<vscode.Terminal, { name?: string; at: number }>();

  constructor(
    private readonly fromArgs: (t: vscode.Terminal) => string | undefined,
    private readonly fromProcess: (t: vscode.Terminal) => Promise<string | undefined>,
  ) {}

  /** What is known now, without spawning anything: shell args plus earlier
   *  process lookups. For callers that cannot wait (the view badge). */
  known(): Set<string> {
    const out = new Set<string>();
    for (const t of vscode.window.terminals) {
      if (t.exitStatus) continue;
      const n = this.fromArgs(t) ?? this.cache.get(t)?.name;
      if (n) out.add(n);
    }
    return out;
  }

  /** Every live tab, running the process lookup where it is due. */
  async resolve(): Promise<Set<string>> {
    const out = new Set<string>();
    for (const t of vscode.window.terminals) {
      if (t.exitStatus) continue;
      let n = this.fromArgs(t);
      if (!n) {
        const hit = this.cache.get(t);
        if (hit && (hit.name !== undefined || Date.now() - hit.at < MISS_RETRY_MS)) n = hit.name;
        else {
          // eslint-disable-next-line no-await-in-loop
          try { n = await this.fromProcess(t); } catch { n = undefined; }
          this.cache.set(t, { name: n, at: Date.now() });
        }
      }
      if (n) out.add(n);
    }
    return out;
  }
}
