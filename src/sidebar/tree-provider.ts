import * as vscode from 'vscode';
import { SessionIndex, enrichSessions, groupByWorkspace } from '../session-manager';
import * as tmux from '../tmux';
import { getConfig, setSortMode, VIEW_ID, SidebarSortMode, STOPPED_URI_SCHEME, BRANCH_URI_SCHEME, DETAIL_URI_SCHEME } from '../config';
import { WorkspaceTreeItem, GroupTreeItem, BranchClusterItem, SessionTreeItem, SubagentTreeItem, SubagentsFolderItem, FavoritesFolderItem, OpenFolderItem, ActiveFolderItem, BackgroundFolderItem, ActivityFolderItem, KilledFolderItem, KilledSessionItem, CleanupNoticeItem, FilterHeaderItem, NotesFolderItem, NoteTreeItem, NoteRow, SessionsFolderItem, buildClaudeDetails, DETAIL_URI, DETAIL_COLOR } from './items';
import { NoteStore } from '../notes';
import { shouldShowCleanupNotice, readClaudeCleanupDays, countExpiringTranscripts, ExpiryInfo } from '../notices';
import { sessionNameForTerminal, resolveTmuxNameForTerminalLive, tmuxNameFromTerminalProcess } from '../profile-provider';
import { windowFolderPaths, belongsToWindow } from '../workspace-id';
import { scopeSessions, nameInScope, AttachedTabs, WorkspaceScope } from './workspace-scope';
import { SessionInfo, KilledEntry } from '../types';
import { ClaudeTracker } from '../claude-tracker';
import { TagsFolderItem, TagTreeItem, TagSeparatorItem, TagView, tagMemberPrefix, tagOfMemberRow } from './tag-items';
import { tagEntries, toLayout, layoutKey, moveInLayout } from '../tags';

import { dropInsertIndex, uniqueDragEntries, withSetMates } from './drop-order';

/** The group a session is drawn in, undefined for the workspace root: a
 *  stale group, or a master (which holds only groups), counts as the root. */
function sessionContainer(s: { groupId?: string }, groups: Record<string, { kind?: string }>): string | undefined {
  const g = s.groupId ? groups[s.groupId] : undefined;
  return g && g.kind !== 'master' ? s.groupId : undefined;
}

const DRAG_MIME = 'application/vnd.code.tree.terminalsessions';


/** Follow Conversation Title: the title a session row shows (title-follow.ts). */
let sidebarTitle: ((sessionName: string) => string | undefined) | undefined;
export function setSidebarTitleSource(fn: ((sessionName: string) => string | undefined) | undefined): void {
  sidebarTitle = fn;
}

/** The title of the conversation a session last ran, whether or not Follow
 *  Conversation Title is on (fork-group headers use it). */
let conversationTitleOf: ((sessionName: string) => string | undefined) | undefined;
export function setConversationTitleSource(fn: ((sessionName: string) => string | undefined) | undefined): void {
  conversationTitleOf = fn;
}

/** Follow Conversation Title for killed rows: the title kept in the kill
 *  snapshot, else the conversation's title from the search index. */
let killedTitle: ((workspaceHash: string, entry: KilledEntry) => string | undefined) | undefined;
export function setKilledTitleSource(fn: ((workspaceHash: string, entry: KilledEntry) => string | undefined) | undefined): void {
  killedTitle = fn;
}

class StoppedSessionDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== STOPPED_URI_SCHEME) return undefined;
    return {
      color: new vscode.ThemeColor('disabledForeground'),
      tooltip: 'Stopped',
    };
  }
}

/** Greys the label of the rows under a session (agent details, subagents). */
class DetailDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== DETAIL_URI_SCHEME) return undefined;
    return { color: new vscode.ThemeColor('descriptionForeground') };
  }
}

/** Paints the ⑂ chip on fork branch-set members. Stateless: the chip color id
 *  and set name ride in the resourceUri query (built in items.ts), so no index
 *  lookup is needed. The chip appears/disappears purely by the row's resourceUri
 *  changing on tree refresh — same mechanism as the stopped decoration. */
class BranchSetDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== BRANCH_URI_SCHEME) return undefined;
    const params = new URLSearchParams(uri.query);
    const colorId = params.get('c') || undefined;
    const name = params.get('n') || 'branch';
    return {
      badge: '⑂',
      color: colorId ? new vscode.ThemeColor(colorId) : undefined,
      tooltip: `Branch: ${name}`,
    };
  }
}

/** Sessions Activity ordering: running first (most recently active on top),
 *  then stopped ones by stop recency. stoppedAt is stamped by Stop since
 *  0.20.29; older entries fall back to lastActiveAt, then createdAt. Pure. */
export function activityOrder(list: readonly SessionInfo[]): SessionInfo[] {
  const key = (s: SessionInfo): number =>
    (s.stopped ? (s.stoppedAt ?? s.lastActiveAt ?? s.createdAt) : (s.lastActiveAt ?? s.lastAttached)).getTime();
  const running = list.filter(s => !s.stopped).sort((a, b) => key(b) - key(a));
  const stopped = list.filter(s => s.stopped).sort((a, b) => key(b) - key(a));
  return [...running, ...stopped];
}

export function sortSessions(group: SessionInfo[], mode: SidebarSortMode): SessionInfo[] {
  const list = [...group];
  switch (mode) {
    case 'custom': {
      // Sessions with sortOrder defined go first (by order asc); rest fall back
      // to creation order (tabId asc) so newly-created sessions append.
      list.sort((a, b) => {
        const ao = a.sortOrder;
        const bo = b.sortOrder;
        if (ao !== undefined && bo !== undefined) return ao - bo;
        if (ao !== undefined) return -1;
        if (bo !== undefined) return 1;
        return a.tabId - b.tabId;
      });
      return list;
    }
    case 'mru': {
      // Most recently focused first. Falls back to lastAttached, then tabId.
      list.sort((a, b) => {
        const at = a.lastActiveAt?.getTime() ?? a.lastAttached.getTime();
        const bt = b.lastActiveAt?.getTime() ?? b.lastAttached.getTime();
        if (bt !== at) return bt - at;
        return a.tabId - b.tabId;
      });
      return list;
    }
    case 'alphabetical': {
      list.sort((a, b) => {
        const al = (a.label || `#${a.tabId}`).toLowerCase();
        const bl = (b.label || `#${b.tabId}`).toLowerCase();
        return al.localeCompare(bl);
      });
      return list;
    }
    case 'created':
    default:
      list.sort((a, b) => a.tabId - b.tabId);
      return list;
  }
}

class SessionsTreeProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>,
             vscode.TreeDragAndDropController<vscode.TreeItem> {
  private _onDidChange = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  readonly dragMimeTypes = [DRAG_MIME];
  readonly dropMimeTypes = [DRAG_MIME];

  // Track the last rendered items so treeView.reveal() can be fed the exact
  // element instance VS Code has in the tree (reveal requires identity
  // equality, not just a fresh item with the same contents).
  private lastWorkspaceItems = new Map<string, WorkspaceTreeItem>();
  private lastSessionItems = new Map<string, SessionTreeItem>();
  // Group/master items by `${workspaceHash}::${groupId}`, so getParent() can
  // return the actual container instances that sit between a session and its
  // workspace — the chain treeView.reveal() must expand.
  private lastGroupItems = new Map<string, GroupTreeItem>();
  // Fork-cluster items by `${workspaceHash}::${branchSetId}`, so getParent() can
  // return the exact virtual container reveal() must expand for a clustered row.
  private lastClusterItems = new Map<string, BranchClusterItem>();
  // User-driven expansion state, tracked via the tree view's expand/collapse
  // events, so the tab-focus highlight can tell whether a session is already
  // on-screen. Workspaces render Expanded by default (recorded here only when
  // the user folds one); groups/masters render Collapsed by default (recorded
  // only when the user opens one).
  private collapsedWorkspaceIds = new Set<string>();
  // Same for the "Sessions" folders (`sesf:<hash>`), default open.
  private collapsedSessionsFolderIds = new Set<string>();
  // Last rendered "Sessions" folder per workspace: the parent of every
  // top-level group and ungrouped row while it is shown.
  private lastSessionsFolders = new Map<string, SessionsFolderItem>();
  private expandedContainerIds = new Set<string>();
  // Fork clusters render Expanded by default (active parallel work), so — unlike
  // groups — we record only the ones the user has COLLAPSED, mirroring workspaces.
  private collapsedClusterIds = new Set<string>();

  // One enrichSessions() (a tmux subprocess) per refresh pass, shared across the
  // root + every expanded container's getChildren call. VS Code fans getChildren
  // out across all visible levels on a single refresh; without this each level
  // spawned its own `tmux list-sessions`. Bumped by refresh() so the next pass
  // re-enriches.
  private refreshGen = 0;
  private enrichGen = -1;
  private enrichPromise: Promise<SessionInfo[]> | undefined;

  constructor(
    private index: SessionIndex,
    private claude: ClaudeTracker,
    private notes: NoteStore,
  ) {}

  // Live text filter (the sidebar funnel button). While set, the root renders a
  // FLAT list of matching sessions across every workspace/group instead of the
  // grouped tree — collapsed groups can't hide a match that way. Raw form kept
  // for display, tokens pre-split for matching (every token must match).
  private textFilterRaw: string | undefined;
  private textFilterTokens: string[] = [];

  setTextFilter(q: string | undefined): void {
    const raw = q?.trim() || undefined;
    if (raw === this.textFilterRaw) return;
    this.textFilterRaw = raw;
    this.textFilterTokens = raw ? raw.toLowerCase().split(/\s+/) : [];
    // Widening to other workspaces lasts while the search is refined, and
    // ends with the filter.
    if (!raw) this.filterAllWorkspaces = false;
    this.refresh();
  }

  getTextFilter(): string | undefined { return this.textFilterRaw; }

  refresh(): void {
    this.refreshGen++;
    this._onDidChange.fire(undefined);
  }

  /** The live session list for the current refresh pass, computed once and reused
   *  across every getChildren level. Caches the promise (not the value) so
   *  concurrent child calls in the same pass don't each spawn tmux. */
  private sessionsForThisPass(tmuxPath: string, prefix: string): Promise<SessionInfo[]> {
    if (this.enrichGen !== this.refreshGen || !this.enrichPromise) {
      this.enrichGen = this.refreshGen;
      this.enrichPromise = enrichSessions(tmuxPath, prefix, this.index);
    }
    return this.enrichPromise;
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem { return el; }

  /** Required for treeView.reveal() to expand + scroll to nested items. Returns
   *  the FULL ancestor chain (session → group → master… → workspace), one hop
   *  per call, so VS Code knows every container it must expand. A session in a
   *  group returns that group; a group nested in a master returns the master;
   *  the top-most container returns the workspace. Falls back to the workspace
   *  when the session is ungrouped (or its group is stale), matching how the
   *  tree renders it. */
  getParent(el: vscode.TreeItem): vscode.TreeItem | undefined {
    if (el instanceof SessionTreeItem) {
      // A clustered session's immediate parent is its fork cluster (present only
      // when the cluster actually rendered, i.e. ≥2 members shared this container).
      const setId = el.session.branchSetId;
      if (setId) {
        const c = this.lastClusterItems.get(`${el.session.workspaceHash}::${setId}`);
        if (c) return c;
      }
      const gid = el.session.groupId;
      if (gid) {
        const g = this.lastGroupItems.get(`${el.session.workspaceHash}::${gid}`);
        if (g) return g;
      }
      return this.rootOf(el.session.workspaceHash);
    }
    if (el instanceof BranchClusterItem) {
      // The cluster sits in the container its members share (a group) or at root.
      if (el.groupId) {
        const g = this.lastGroupItems.get(`${el.workspaceHash}::${el.groupId}`);
        if (g) return g;
      }
      return this.rootOf(el.workspaceHash);
    }
    if (el instanceof GroupTreeItem) {
      const parentId = this.index.getGroups(el.workspaceHash)[el.groupId]?.parentGroupId;
      if (parentId) {
        const pg = this.lastGroupItems.get(`${el.workspaceHash}::${parentId}`);
        if (pg) return pg;
      }
      return this.rootOf(el.workspaceHash);
    }
    if (el instanceof NoteTreeItem) {
      return this.lastNotesFolders.get(el.workspaceHash)
        ?? this.lastWorkspaceItems.get(el.workspaceHash);
    }
    if (el instanceof ActiveFolderItem || el instanceof BackgroundFolderItem) {
      return this.lastOpenParents.get(el.workspaceHash) ?? this.lastWorkspaceItems.get(el.workspaceHash);
    }
    if (el instanceof TagTreeItem) {
      return this.lastTagFolders.get(el.workspaceHash) ?? this.lastWorkspaceItems.get(el.workspaceHash);
    }
    if (el instanceof OpenFolderItem || el instanceof FavoritesFolderItem || el instanceof TagsFolderItem
      || el instanceof ActivityFolderItem || el instanceof KilledFolderItem
      || el instanceof NotesFolderItem || el instanceof SessionsFolderItem) {
      return this.lastWorkspaceItems.get(el.workspaceHash);
    }
    return undefined;
  }

  /** The container of a workspace's top-level groups and ungrouped rows: its
   *  "Sessions" folder when shown, else the workspace row itself. */
  private rootOf(hash: string): vscode.TreeItem | undefined {
    return this.lastSessionsFolders.get(hash) ?? this.lastWorkspaceItems.get(hash);
  }

  getLastSessionItem(name: string): SessionTreeItem | undefined {
    return this.lastSessionItems.get(name);
  }

  /** Record a container's open/closed state from the tree view's
   *  expand/collapse events (see registerSidebar). */
  noteExpanded(el: vscode.TreeItem, expanded: boolean): void {
    const id = el.id;
    if (!id) return;
    if (el instanceof WorkspaceTreeItem) {
      if (expanded) this.collapsedWorkspaceIds.delete(id);
      else this.collapsedWorkspaceIds.add(id);
    } else if (el instanceof SessionsFolderItem) {
      if (expanded) this.collapsedSessionsFolderIds.delete(id);
      else this.collapsedSessionsFolderIds.add(id);
    } else if (el instanceof GroupTreeItem) {
      if (expanded) this.expandedContainerIds.add(id);
      else this.expandedContainerIds.delete(id);
    } else if (el instanceof BranchClusterItem) {
      // Default-expanded, so we record the inverse: only clusters the user closed.
      if (expanded) this.collapsedClusterIds.delete(id);
      else this.collapsedClusterIds.add(id);
    }
  }

  /** True when every ancestor container of the session is currently open, so
   *  its row is already on-screen and needs no scroll/expand to be seen. Used
   *  by the tab-focus highlight, which must never expand a hidden branch. */
  isSessionVisible(session: SessionInfo): boolean {
    if (this.collapsedWorkspaceIds.has(`ws:${session.workspaceHash}`)) return false;
    if (this.lastSessionsFolders.has(session.workspaceHash)
      && this.collapsedSessionsFolderIds.has(`sesf:${session.workspaceHash}`)) return false;
    // A session in a collapsed fork cluster is off-screen even if its group chain
    // is open. (When no cluster rendered, the id simply isn't in the set.)
    if (session.branchSetId
      && this.collapsedClusterIds.has(`clu:${session.workspaceHash}:${session.branchSetId}`)) return false;
    const groups = this.index.getGroups(session.workspaceHash);
    let gid = session.groupId;
    let guard = 0;
    while (gid && guard++ < 100) {
      const g = groups[gid];
      if (!g) break; // stale groupId → session renders ungrouped under the workspace
      if (!this.expandedContainerIds.has(`grp:${session.workspaceHash}:${gid}`)) return false;
      gid = g.parentGroupId;
    }
    return true;
  }

  /**
   * Render the children of a container (workspace root when parentGroupId is
   * undefined, otherwise a master group). Produces, in the user's sort order:
   *   - child masters and normal groups whose parentGroupId === parentGroupId
   *   - (root only) ungrouped sessions
   * Masters never list sessions directly. Under an active running/stopped
   * filter, groups/masters with no visible sessions anywhere beneath them are
   * hidden so the tree doesn't show empty folders.
   */
  /** Build a session row, caching it for reveal(). `inCluster` suppresses the ⑂
   *  chip on rows rendered inside a fork cluster (the header carries it). */
  private makeSessionItem(
    s: SessionInfo,
    cfg: ReturnType<typeof getConfig>,
    inCluster = false,
    cache = true,
  ): SessionTreeItem {
    const item = new SessionTreeItem(
      s, this.claude.getSnapshot(s.name), cfg.claudeSidebarDetails, cfg.contextWarnPct, inCluster,
      this.notes.has(s.workspaceHash, s.name),
      sidebarTitle?.(s.name),
    );
    // Mirror rows (Sessions Activity) skip the cache: reveal/getParent must
    // keep resolving to the canonical row inside its group.
    if (cache) this.lastSessionItems.set(s.name, item);
    return item;
  }

  /** The pinned virtual folders at the top of a workspace: Favorites (starred
   *  sessions), Open (terminal tabs in this window), Sessions Activity (flat
   *  recency list) and Sessions Killed (graveyard). Each is gated by its
   *  setting; all but Activity also hide while empty. */
  /** Terminal → tmux-name results from the PID walk, keyed by terminal object
   *  (a reattach disposes the old terminal, so entries die with their tab).
   *  Successes are permanent for that object; misses are retried at most every
   *  15s — the sidebar refreshes often and a `ps` walk per ghost tab per
   *  refresh would add up, but a tmux client can also appear a moment after a
   *  reload while the pty host reconnects. */
  private openNameCache = new WeakMap<vscode.Terminal, { name?: string; at: number }>();
  private attachedTabs = new AttachedTabs(sessionNameForTerminal, tmuxNameFromTerminalProcess);
  // Foreign workspaces of the last root pass listed only for their attached
  // sessions (undefined = scope off, everything listed).
  private attachedOnly: WorkspaceScope['attachedOnly'] | undefined;
  // The live text filter also searches workspaces the scope hides (window-local,
  // cleared with the filter).
  private filterAllWorkspaces = false;

  /** A workspace's sessions as the tree lists them: a foreign workspace shown
   *  only for its attached sessions keeps just those. */
  private scopedTo(sessions: SessionInfo[], hash: string): SessionInfo[] {
    const ws = sessions.filter(s => s.workspaceHash === hash);
    const only = this.attachedOnly?.get(hash);
    return only ? ws.filter(s => only.has(s.name)) : ws;
  }

  /** For the view badge: does this tmux session count in this window? Same
   *  rule as the root; undefined when the scope is off. Synchronous and
   *  independent of the tree, which may be hidden and never rendered. */
  badgeScope(): ((name: string) => boolean) | undefined {
    const cfg = getConfig();
    if (!scopeIsActive(cfg)) return undefined;
    const folders = windowFolderPaths();
    const attached = this.attachedTabs.known();
    const pathOf = (hash: string): string => this.index.getWorkspace(hash)?.path ?? '';
    return (name: string): boolean => nameInScope(name, cfg.sessionPrefix, folders, attached, pathOf);
  }

  includeOtherWorkspacesInFilter(): void {
    if (this.filterAllWorkspaces || this.textFilterTokens.length === 0) return;
    this.filterAllWorkspaces = true;
    this.refresh();
  }

  filterSearchesAllWorkspaces(): boolean { return this.filterAllWorkspaces; }

  /** Run the tab lookups the badge cannot wait for (the tree may be hidden
   *  and never render). True when the attached set changed. */
  async refreshAttachedTabs(): Promise<boolean> {
    const before = this.attachedTabs.known();
    const after = await this.attachedTabs.resolve();
    return before.size !== after.size || [...after].some(n => !before.has(n));
  }
  // Last rendered "Open Sessions" parent per workspace, so getParent() can hand
  // reveal() the wrapper the Active/Background folders nest under (when both
  // rendered); absent → those folders sit at the workspace root.
  private lastOpenParents = new Map<string, OpenFolderItem>();
  // Same purpose for the Notes folder: getParent() must hand reveal() the exact
  // container instance a note row lives in.
  private lastNotesFolders = new Map<string, NotesFolderItem>();
  // Same for the Tags folder, the parent of every tag row.
  private lastTagFolders = new Map<string, TagsFolderItem>();

  /** Every tag with a member in this workspace, by name, with this
   *  workspace's members only: a tag's name is shared, its row acts here. */
  private tagViews(hash: string, wsSessions: SessionInfo[]): TagView[] {
    const views: TagView[] = [];
    for (const [id, def] of Object.entries(this.index.getTags())) {
      const members = wsSessions.filter(s => this.index.getSessionMeta(s.workspaceHash, s.name)?.tags?.includes(id));
      if (members.length === 0) continue;
      views.push({ id, name: def.name, entries: tagEntries(def.layout, members) });
    }
    return views.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async resolveOpenName(t: vscode.Terminal): Promise<string | undefined> {
    const hit = this.openNameCache.get(t);
    if (hit && (hit.name !== undefined || Date.now() - hit.at < 15_000)) return hit.name;
    const cfg = getConfig();
    let name: string | undefined;
    try { name = await resolveTmuxNameForTerminalLive(t, this.index, cfg.sessionPrefix); }
    catch { name = undefined; }
    this.openNameCache.set(t, { name, at: Date.now() });
    return name;
  }

  private async specialFolders(
    hash: string,
    allWsSessions: SessionInfo[],
    cfg: ReturnType<typeof getConfig>,
  ): Promise<vscode.TreeItem[]> {
    const out: vscode.TreeItem[] = [];
    // Notes sits above everything else: it's the only folder that is empty
    // (and therefore absent) unless the user deliberately wrote something, so
    // when it IS there it's the row you were looking for.
    if (cfg.showNotesFolder) {
      const byName = new Map(allWsSessions.map(s => [s.name, s]));
      const rows: NoteRow[] = [];
      for (const name of this.notes.namesWithNotes(hash)) {
        const session = byName.get(name);
        const note = this.notes.get(hash, name);
        // A note whose session is gone (killed, or from another machine's index)
        // has no row to render; deleteNote/removeSession clear those normally.
        if (!session || !note) continue;
        rows.push({ session, text: note.text, updatedAt: note.updatedAt });
      }
      this.lastNotesFolders.delete(hash);
      if (rows.length > 0) {
        const folder = new NotesFolderItem(hash, rows);
        this.lastNotesFolders.set(hash, folder);
        out.push(folder);
      }
    }
    if (cfg.showFavoritesFolder) {
      const favs = activityOrder(allWsSessions.filter(s => s.favorite));
      if (favs.length > 0) out.push(new FavoritesFolderItem(hash, favs));
    }
    this.lastTagFolders.delete(hash);
    const tags = this.tagViews(hash, allWsSessions);
    if (tags.length > 0) {
      const folder = new TagsFolderItem(hash, tags);
      this.lastTagFolders.set(hash, folder);
      out.push(folder);
    }
    if (cfg.showOpenFolder || cfg.showBackgroundFolder) {
      // Sessions with a terminal tab open in THIS window, in panel order.
      const pos = new Map<string, number>();
      for (const t of vscode.window.terminals) {
        if (t.exitStatus) continue;
        // Cheap sync mapping first (shellArgs of tabs we created). Tabs
        // restored by a window reload lose their creationOptions, so they
        // fall back to the PID walk (tmux client is still alive under the
        // pty host) — cached per terminal object, see resolveOpenName.
        // eslint-disable-next-line no-await-in-loop
        const n = sessionNameForTerminal(t) ?? await this.resolveOpenName(t);
        if (n && !pos.has(n)) pos.set(n, pos.size);
      }
      // The tab-label lookup above can pick the wrong project for a restored
      // tab; the verified attachments (what the workspace scope trusts) count
      // as open too.
      for (const n of this.attachedTabs.known()) if (!pos.has(n)) pos.set(n, pos.size);
      // A parked tab (stopped, tab kept) is open but not running.
      const open = allWsSessions
        .filter(s => pos.has(s.name) && !s.stopped)
        .sort((a, b) => (pos.get(a.name)! - pos.get(b.name)!));
      const active = cfg.showOpenFolder && open.length > 0 ? new ActiveFolderItem(hash, open) : undefined;
      // Running (tmux alive, not Stopped) but no tab here: closed from the
      // panel while the agent keeps going. Most recently active on top.
      const bg = cfg.showBackgroundFolder
        ? activityOrder(allWsSessions.filter(s => !s.stopped && !pos.has(s.name)))
        : [];
      const background = bg.length > 0 ? new BackgroundFolderItem(hash, bg) : undefined;
      // Both present → nest under "Open Sessions"; just one → it sits at the root.
      this.lastOpenParents.delete(hash);
      if (active && background) {
        const parent = new OpenFolderItem(hash, active, background);
        this.lastOpenParents.set(hash, parent);
        out.push(parent);
      } else if (active) out.push(active);
      else if (background) out.push(background);
    }
    if (cfg.showActivityFolder) {
      const list = activityOrder(allWsSessions).slice(0, Math.max(1, cfg.activityLimit));
      out.push(new ActivityFolderItem(hash, list));
    }
    // The graveyard comes from the index, not the session list: a foreign
    // workspace listed only for its attached sessions keeps it hidden.
    if (cfg.showKilledFolder && !this.attachedOnly?.has(hash)) {
      const entries = this.index.getKilled(hash).slice(0, Math.max(1, cfg.killedLimit));
      if (entries.length > 0) out.push(new KilledFolderItem(hash, entries));
    }
    return out;
  }

  /** Fold branch-set members within one container's ordered rows into fork
   *  clusters. A set with ≥2 members present here collapses to a single
   *  BranchClusterItem at its first member's position; the rest are absorbed.
   *  Sets with <2 members here (lone/filtered) fall through as plain rows (which
   *  keep their ⑂ chip). Container rows (no `session`) pass through untouched. */
  private foldRows(
    hash: string,
    rows: Array<{ session?: SessionInfo; build: () => vscode.TreeItem }>,
    _cfg: ReturnType<typeof getConfig>,
  ): vscode.TreeItem[] {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const id = r.session?.branchSetId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const out: vscode.TreeItem[] = [];
    const emitted = new Set<string>();
    for (const r of rows) {
      const id = r.session?.branchSetId;
      if (id && (counts.get(id) ?? 0) >= 2) {
        if (emitted.has(id)) continue; // absorbed into the cluster emitted below
        emitted.add(id);
        const members = rows
          .map(x => x.session)
          .filter((s): s is SessionInfo => !!s && s.branchSetId === id);
        out.push(this.buildCluster(hash, id, members));
      } else {
        out.push(r.build());
      }
    }
    return out;
  }

  private buildCluster(hash: string, setId: string, members: SessionInfo[]): BranchClusterItem {
    const first = members[0];
    const set = this.index.getBranchSet(hash, setId);
    let baseLabel = set?.customName
      || first.branchBaseLabel
      || first.branchName?.replace(/\s*⑂\s*$/, '')
      || 'fork';
    // An origin that never had a name of its own (workspace or folder name,
    // `#N`) says nothing: show the origin conversation's title instead.
    if (!set?.customName) {
      const wsLabel = this.index.getWorkspace(hash)?.label;
      const isDefault = baseLabel === wsLabel || /^#\d+$/.test(baseLabel)
        || members.some(m => m.folderPath?.split('/').pop() === baseLabel);
      if (isDefault) {
        const origin = members.reduce((a, b) => (b.createdAt.getTime() < a.createdAt.getTime() ? b : a));
        const title = sidebarTitle?.(origin.name) ?? conversationTitleOf?.(origin.name);
        if (title) baseLabel = title;
      }
    }
    const item = new BranchClusterItem(hash, setId, members, baseLabel, first.branchColorId, first.groupId);
    this.lastClusterItems.set(`${hash}::${setId}`, item);
    return item;
  }

  private renderContainer(
    hash: string,
    parentGroupId: string | undefined,
    allWsSessions: SessionInfo[],
    cfg: ReturnType<typeof getConfig>,
  ): vscode.TreeItem[] {
    const groups = this.index.getGroups(hash);
    const wantStopped = cfg.sidebarFilterMode === 'stopped';
    const wantRunning = cfg.sidebarFilterMode === 'running';
    const passFilter = (s: SessionInfo): boolean =>
      wantStopped ? !!s.stopped : wantRunning ? !s.stopped : true;

    // All filtered sessions beneath a group/master (recursive through masters).
    const sessionsUnder = (gid: string): SessionInfo[] => {
      const g = groups[gid];
      if (!g) return [];
      if (g.kind === 'master') {
        const out: SessionInfo[] = [];
        for (const [cid, cg] of Object.entries(groups)) {
          if (cg.parentGroupId === gid) out.push(...sessionsUnder(cid));
        }
        return out;
      }
      return allWsSessions.filter(s => s.groupId === gid).filter(passFilter);
    };

    interface ContainerRow { sortOrder: number; name: string; build: () => vscode.TreeItem }
    const containerRows: ContainerRow[] = [];
    for (const [gid, g] of Object.entries(groups)) {
      if ((g.parentGroupId ?? undefined) !== parentGroupId) continue;
      const isMaster = g.kind === 'master';
      const visibleSessions = sessionsUnder(gid);
      // A foreign workspace listed only for its attached sessions shows no
      // group those sessions are not in.
      if ((cfg.sidebarFilterMode !== 'all' || this.attachedOnly?.has(hash)) && visibleSessions.length === 0) continue;
      const childCount = isMaster
        ? Object.values(groups).filter(cg => cg.parentGroupId === gid).length
        : 0;
      containerRows.push({
        sortOrder: g.sortOrder ?? Number.MAX_SAFE_INTEGER,
        name: g.name.toLowerCase(),
        build: () => {
          const item = new GroupTreeItem(
            hash,
            gid,
            g.name,
            isMaster ? 'master' : 'group',
            isMaster ? visibleSessions : sortSessions(visibleSessions, cfg.sidebarSortMode),
            childCount,
            g.color,
          );
          // Cache so getParent() can hand reveal() this exact container.
          this.lastGroupItems.set(`${hash}::${gid}`, item);
          return item;
        },
      });
    }

    // Ungrouped sessions live only at the workspace root, never inside a master.
    // A groupId pointing at a MASTER is treated as orphaned too: masters list only
    // child groups (sessionsUnder recurses into groups, never sessions), so such a
    // session would otherwise render nowhere and vanish from the sidebar. Falling
    // it back to root keeps it reachable even if a stale index already has one.
    const groupIds = new Set(Object.keys(groups));
    const ungrouped = parentGroupId === undefined
      ? allWsSessions.filter(s =>
          (!s.groupId || !groupIds.has(s.groupId) || groups[s.groupId]?.kind === 'master')
          && passFilter(s))
      : [];

    if (cfg.sidebarSortMode === 'custom') {
      // Containers and root sessions interleave by their shared sortOrder. Fork
      // clusters fold in via foldRows at their first member's position; container
      // rows carry no `session` and pass through untouched.
      interface Row { sortOrder: number; secondaryKey: number | string; session?: SessionInfo; build: () => vscode.TreeItem }
      const rows: Row[] = [
        ...containerRows.map(r => ({ sortOrder: r.sortOrder, secondaryKey: r.name, build: r.build })),
        ...ungrouped.map(s => ({
          sortOrder: s.sortOrder ?? Number.MAX_SAFE_INTEGER,
          secondaryKey: s.tabId,
          session: s,
          build: () => this.makeSessionItem(s, cfg),
        })),
      ];
      rows.sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        if (typeof a.secondaryKey === 'number' && typeof b.secondaryKey === 'number') {
          return a.secondaryKey - b.secondaryKey;
        }
        return String(a.secondaryKey).localeCompare(String(b.secondaryKey));
      });
      return this.foldRows(hash, rows, cfg);
    }

    // Non-custom modes: containers first (by sortOrder then name), then
    // ungrouped sessions ordered by the active mode (MRU / alphabetical / …),
    // with fork clusters folded in among the sessions.
    containerRows.sort((a, b) =>
      a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name));
    const sortedUngrouped = sortSessions(ungrouped, cfg.sidebarSortMode);
    return [
      ...containerRows.map(r => r.build()),
      ...this.foldRows(hash, sortedUngrouped.map(s => ({ session: s, build: () => this.makeSessionItem(s, cfg) })), cfg),
    ];
  }

  async getChildren(el?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    const cfg = getConfig();
    // Pick up notes another VS Code window wrote (one statSync). Cheap enough
    // to do on every pass, and it keeps the ✎ markers honest across windows.
    if (!el) this.notes.reloadIfChanged();
    // Only the container levels (root, workspace, group) need the live session
    // list; session-detail and subagent rows below don't. Skipping the tmux
    // subprocess + enrichment for those leaf branches is what stops an expanded
    // detail/subagent row from spawning `tmux list-sessions` on every refresh.
    const needsSessions = el === undefined
      || el instanceof WorkspaceTreeItem
      || el instanceof SessionsFolderItem
      || el instanceof GroupTreeItem;
    let sessions: SessionInfo[] = [];
    if (needsSessions) {
      const tmuxPath = await tmux.detectTmuxPath(cfg.tmuxPath);
      if (!tmuxPath) {
        const item = new vscode.TreeItem('tmux not installed — run: brew install tmux',
          vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon('alert');
        return [item];
      }
      sessions = await this.sessionsForThisPass(tmuxPath, cfg.sessionPrefix);
    }
    // Gate for the viewsWelcome in package.json. VS Code also treats a tree
    // that is still loading, or whose provider threw, as empty, and would show
    // the first-run buttons over a sidebar that has sessions; this key is only
    // true after a pass that really found none.
    if (!el) {
      void vscode.commands.executeCommand('setContext', 'terminalSessions.noSessions', sessions.length === 0);
    }
    // Workspace scope "current": the root lists only this window's workspaces,
    // plus the single sessions of other projects attached in this window's
    // tabs (see scopeSessions). The split is kept for the deeper levels, which
    // re-read the full list (scopedTo), and for the view badge. No folder open
    // → no "this workspace" to scope to, so everything stays listed.
    const allSessions = sessions;
    let hiddenByScope: SessionInfo[] = [];
    if (!el) {
      if (scopeIsActive(cfg)) {
        const scope = scopeSessions(sessions, windowFolderPaths(), await this.attachedTabs.resolve());
        this.attachedOnly = scope.attachedOnly;
        hiddenByScope = scope.hidden;
        sessions = scope.shown;
      } else {
        this.attachedOnly = undefined;
      }
      // This window's workspace is empty while others have sessions: the
      // scoped welcome (package.json viewsWelcome) offers a first session,
      // Attach, and the way back to every workspace.
      void vscode.commands.executeCommand('setContext', 'terminalSessions.scopeEmpty',
        allSessions.length > 0 && sessions.length === 0);
    }
    const passState = (s: SessionInfo): boolean => (cfg.sidebarFilterMode === 'running' ? !s.stopped
      : cfg.sidebarFilterMode === 'stopped' ? !!s.stopped : true);
    const filtered = sessions.filter(passState);

    if (!el) {
      // Active text filter → flat result list instead of the grouped tree.
      // Mirror rows with full actions (same pattern as the pinned folders);
      // uncached + `flt:` id prefix so reveal/getParent keep resolving to the
      // canonical grouped rows once the filter clears.
      if (this.textFilterTokens.length > 0) {
        this.lastWorkspaceItems.clear();
        this.lastSessionsFolders.clear();
        this.lastSessionItems.clear();
        this.lastGroupItems.clear();
        this.lastClusterItems.clear();
        const groupNameOf = (s: SessionInfo): string | undefined => s.groupId
          ? this.index.getWorkspace(s.workspaceHash)?.groups?.[s.groupId]?.name
          : undefined;
        const matchesFilter = (s: SessionInfo): boolean => {
          const hay = [s.label, sidebarTitle?.(s.name), s.name, s.folderPath, s.workspacePath, s.workspaceLabel,
            groupNameOf(s), this.notes.get(s.workspaceHash, s.name)?.text, ...(s.tags ?? []).map(t => `#${t}`)]
            .filter(Boolean).join(' ').toLowerCase();
          return this.textFilterTokens.every(t => hay.includes(t));
        };
        // "Search other workspaces too" (the footer row below) widens only
        // this search, in this window; the scope setting is untouched.
        const pool = this.filterAllWorkspaces ? allSessions.filter(passState) : filtered;
        const matches = pool.filter(matchesFilter);
        const out: vscode.TreeItem[] = [new FilterHeaderItem(this.textFilterRaw!, matches.length)];
        // Flat rows lose their workspace node, and every project has a "#1":
        // name the project when a result is not this window's own one.
        const folders = windowFolderPaths();
        const ownOnly = folders.length > 0 && new Set(matches.map(s => s.workspaceHash)).size <= 1
          && matches.every(s => belongsToWindow(s, folders));
        const nameProjects = !ownOnly && matches.length > 0;
        for (const s of sortSessions(matches, cfg.sidebarSortMode)) {
          const item = this.makeSessionItem(s, cfg, false, false);
          item.id = `flt:${item.id}`;
          if (nameProjects) {
            const rest = typeof item.description === 'string' && item.description ? ` · ${item.description}` : '';
            item.description = `${s.workspaceLabel}${rest}`;
          }
          out.push(item);
        }
        if (!this.filterAllWorkspaces) {
          const elsewhere = hiddenByScope.filter(passState).filter(matchesFilter).length;
          if (elsewhere > 0) {
            const item = new vscode.TreeItem(
              `${elsewhere} more ${elsewhere === 1 ? 'match' : 'matches'} in other workspaces`,
              vscode.TreeItemCollapsibleState.None);
            item.description = 'click to include';
            item.tooltip = 'Include the other workspaces in this search only. The sidebar still shows only this workspace.';
            item.iconPath = new vscode.ThemeIcon('search-expand-results');
            item.command = { command: 'terminalSessions.filterIncludeOtherWorkspaces', title: 'Include Other Workspaces' };
            out.push(item);
          }
        }
        return out;
      }
      if (filtered.length === 0) {
        this.lastWorkspaceItems.clear();
        this.lastSessionsFolders.clear();
        this.lastSessionItems.clear();
        this.lastGroupItems.clear();
        this.lastClusterItems.clear();
        if (sessions.length > 0) {
          // Filter-induced empty state — distinguish from truly-empty
          const label = cfg.sidebarFilterMode === 'stopped'
            ? 'No stopped sessions.'
            : 'No running sessions.';
          const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
          item.description = `${sessions.length} hidden by filter`;
          item.iconPath = new vscode.ThemeIcon('filter');
          return [item];
        }
        // Nothing at all, or nothing in this workspace under the scope: an
        // empty result lets the matching viewsWelcome in package.json render
        // (first-session buttons; the scoped one adds Attach and Show All
        // Workspaces). A placeholder row here would hide it.
        return [];
      }
      const grouped = groupByWorkspace(filtered);
      const allByWorkspace = groupByWorkspace(sessions);
      const out: vscode.TreeItem[] = [];
      // Transcript-cleanup warning, above everything: Claude's 30-day default
      // silently destroys old conversations. When actual transcripts sit inside
      // the warn window the row says how many and how soon — that fires even for
      // a "safe" (≥ 90 days) setting, because the loss is concrete. The expiry
      // sweep is cached 6h; warnDays 0 disables it.
      const warnDays = cfg.transcriptExpiryWarnDays;
      const expiring: ExpiryInfo = warnDays > 0
        ? countExpiringTranscripts(warnDays)
        : { count: 0, soonestDays: 0 };
      if (shouldShowCleanupNotice(expiring.count > 0)) {
        out.push(new CleanupNoticeItem(readClaudeCleanupDays(), expiring, warnDays));
      }
      this.lastWorkspaceItems.clear();
      this.lastSessionsFolders.clear();
      // Groups AND sessions are rebuilt lazily on expand; drop stale entries so
      // getParent()/reveal() never get a container or session item from before a
      // move (a session cached at root would fail reveal after it moves into a
      // collapsed group — exactly the case reveal exists for).
      this.lastGroupItems.clear();
      this.lastSessionItems.clear();
      this.lastClusterItems.clear();
      for (const [hash, group] of grouped) {
        const ordered = sortSessions(group, cfg.sidebarSortMode);
        const wsPath = ordered[0].workspacePath;
        const wsItem = new WorkspaceTreeItem(
          ordered[0].workspaceLabel,
          hash,
          ordered,
          wsPath,
          allByWorkspace.get(hash) ?? ordered,
        );
        if (this.attachedOnly?.has(hash)) {
          const counts = typeof wsItem.description === 'string' && wsItem.description ? `${wsItem.description} · ` : '';
          wsItem.description = `${counts}attached here`;
          if (wsItem.tooltip instanceof vscode.MarkdownString) {
            wsItem.tooltip.appendMarkdown('\n\nAnother project: listed only for the sessions attached in this window\'s terminal tabs.');
          }
        }
        this.lastWorkspaceItems.set(hash, wsItem);
        out.push(wsItem);
      }
      return out;
    }
    if (el instanceof WorkspaceTreeItem) {
      // Root container: top-level masters + top-level normal groups + ungrouped
      // sessions, all sharing one sortOrder pool (interleaved via drag-drop).
      const allWsSessions = this.scopedTo(sessions, el.workspaceHash);
      const pinned = await this.specialFolders(el.workspaceHash, allWsSessions, cfg);
      this.lastSessionsFolders.delete(el.workspaceHash);
      // Decided without rendering the rows: renderContainer caches every row it
      // builds for reveal(), and rows built here but never shown (the folder is
      // collapsed) would be orphans reveal() cannot reach.
      const visible = cfg.sidebarFilterMode === 'stopped' ? allWsSessions.filter(s => s.stopped)
        : cfg.sidebarFilterMode === 'running' ? allWsSessions.filter(s => !s.stopped)
          : allWsSessions;
      const hasGroups = cfg.sidebarFilterMode === 'all' && Object.keys(this.index.getGroups(el.workspaceHash)).length > 0;
      if (!cfg.showSessionsFolder || (visible.length === 0 && !hasGroups)) {
        return [...pinned, ...this.renderContainer(el.workspaceHash, undefined, allWsSessions, cfg)];
      }
      const folder = new SessionsFolderItem(el.workspaceHash, allWsSessions);
      this.lastSessionsFolders.set(el.workspaceHash, folder);
      return [...pinned, folder];
    }
    if (el instanceof SessionsFolderItem) {
      const allWsSessions = this.scopedTo(sessions, el.workspaceHash);
      return this.renderContainer(el.workspaceHash, undefined, allWsSessions, cfg);
    }
    if (el instanceof NotesFolderItem) {
      return el.entries.map(r => new NoteTreeItem(el.workspaceHash, r));
    }
    if (el instanceof FavoritesFolderItem) {
      // Mirror rows, same rules as the Activity folder below: full actions,
      // uncached, distinct id prefix so the tree never sees a duplicate id.
      return el.sessions.map(s => {
        const item = this.makeSessionItem(s, cfg, false, false);
        item.id = `fav:${item.id}`;
        return item;
      });
    }
    if (el instanceof TagsFolderItem) return el.tags.map(t => new TagTreeItem(el.workspaceHash, t));
    if (el instanceof TagTreeItem) {
      // Mirror rows (full actions, uncached, own id prefix) and the separators,
      // in tag order.
      return el.tag.entries.map(e => {
        if ('separator' in e) return new TagSeparatorItem(el.workspaceHash, el.tag.id, e.separator, e.id);
        const item = this.makeSessionItem(e.session, cfg, false, false);
        item.id = `${tagMemberPrefix(el.tag.id)}${item.id}`;
        return item;
      });
    }
    if (el instanceof OpenFolderItem) return [el.active, el.background];
    if (el instanceof ActiveFolderItem) {
      return el.sessions.map(s => {
        const item = this.makeSessionItem(s, cfg, false, false);
        item.id = `open:${item.id}`;
        return item;
      });
    }
    if (el instanceof BackgroundFolderItem) {
      return el.sessions.map(s => {
        const item = this.makeSessionItem(s, cfg, false, false);
        item.id = `bg:${item.id}`;
        return item;
      });
    }
    if (el instanceof ActivityFolderItem) {
      // Flat recency list. Rows are ordinary SessionTreeItems so every action
      // works, but they are NOT cached in lastSessionItems (the canonical row
      // in its group below owns reveal/getParent) and carry a distinct id so
      // the tree never sees the same id twice.
      return el.sessions.map(s => {
        const item = this.makeSessionItem(s, cfg, false, false);
        item.id = `act:${item.id}`;
        return item;
      });
    }
    if (el instanceof KilledFolderItem) {
      return el.entries.map(e => new KilledSessionItem(el.workspaceHash, e, killedTitle?.(el.workspaceHash, e)));
    }
    if (el instanceof GroupTreeItem) {
      const allWsSessions = this.scopedTo(sessions, el.workspaceHash);
      if (el.kind === 'master') {
        // Master container: its child masters + child normal groups. No
        // sessions appear directly under a master.
        return this.renderContainer(el.workspaceHash, el.groupId, allWsSessions, cfg);
      }
      // Normal group: its sessions (in current sort order) with fork clusters
      // folded in, exactly like the root's ungrouped list.
      return this.foldRows(
        el.workspaceHash,
        el.sessions.map(s => ({ session: s, build: () => this.makeSessionItem(s, cfg) })),
        cfg,
      );
    }
    if (el instanceof BranchClusterItem) {
      // Fork cluster: its member sessions, chip suppressed (header carries ⑂).
      // Members were captured when the cluster was built this pass — no tmux
      // enrichment needed, same as a normal group renders its captured sessions.
      return el.members.map(s => this.makeSessionItem(s, cfg, true));
    }
    if (el instanceof SessionTreeItem) {
      const snap = el.claude;
      if (!snap) return [];
      const children: vscode.TreeItem[] = buildClaudeDetails(snap, cfg.contextWarnPct);
      // Wrap subagents under a single collapsible folder so sessions with
      // many spawned agents stay tidy. Folder is rendered only when at least
      // one subagent survives the `showCompletedSubagents` filter.
      const subs = snap.subagents || [];
      const showCompleted = cfg.showCompletedSubagents;
      const top = subs.filter((s) =>
        !s.parentId && (showCompleted || s.state !== 'done'),
      );
      if (top.length > 0) {
        children.push(new SubagentsFolderItem(
          el.session,
          snap.transcriptPath,
          top,
          subs,
        ));
      }
      return children;
    }
    if (el instanceof SubagentsFolderItem) {
      const cfgNow = getConfig();
      const showCompleted = cfgNow.showCompletedSubagents;
      return el.topLevelSubagents.map((s) => {
        const nested = el.allSubagents.filter(
          (x) => x.parentId === s.id && (showCompleted || x.state !== 'done'),
        );
        return new SubagentTreeItem(el.parentSession, el.transcriptPath, s, nested);
      });
    }
    if (el instanceof SubagentTreeItem) {
      const out: vscode.TreeItem[] = [];
      // Nested subagents first, then the current tool row, then last message.
      const showCompleted = cfg.showCompletedSubagents;
      const nested = el.nestedChildren.filter((s) => showCompleted || s.state !== 'done');
      // To build recursive tree, we also need this subagent's grandchildren
      // accessible via its own snapshot.subagents lookup. We re-resolve via
      // the parent session's Claude snapshot.
      const sessionSnap = this.claude.getSnapshot(el.parentSession.name);
      const allSubs = sessionSnap?.subagents || [];
      for (const s of nested) {
        const grandchildren = allSubs.filter((x) => x.parentId === s.id && (showCompleted || x.state !== 'done'));
        out.push(new SubagentTreeItem(el.parentSession, el.transcriptPath, s, grandchildren));
      }
      if (el.subagent.currentTool) {
        const preview = el.subagent.currentToolInput ? ` "${el.subagent.currentToolInput}"` : '';
        const item = new vscode.TreeItem(
          `${el.subagent.currentTool}${preview}`,
          vscode.TreeItemCollapsibleState.None,
        );
        item.iconPath = new vscode.ThemeIcon('tools', DETAIL_COLOR);
        item.resourceUri = DETAIL_URI;
        item.contextValue = 'subagentDetail';
        out.push(item);
      }
      if (el.subagent.lastMessage) {
        const item = new vscode.TreeItem(
          `"${el.subagent.lastMessage}"`,
          vscode.TreeItemCollapsibleState.None,
        );
        item.iconPath = new vscode.ThemeIcon('hubot', DETAIL_COLOR);
        item.resourceUri = DETAIL_URI;
        item.contextValue = 'subagentDetail';
        out.push(item);
      }
      return out;
    }
    return [];
  }

  async handleDrag(
    source: readonly vscode.TreeItem[],
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    interface DragSession { kind: 'session'; hash: string; name: string }
    interface DragGroup { kind: 'group'; hash: string; groupId: string }
    interface DragTagSeparator { kind: 'tagSep'; hash: string; tagId: string; sepId: string }
    type Payload = DragSession | DragGroup | DragTagSeparator;
    const payload: Payload[] = [];
    for (const i of source) {
      if (i instanceof TagSeparatorItem) {
        payload.push({ kind: 'tagSep', hash: i.workspaceHash, tagId: i.tagId, sepId: i.sepId });
      } else if (i instanceof SessionTreeItem) {
        payload.push({ kind: 'session', hash: i.session.workspaceHash, name: i.session.name });
      } else if (i instanceof GroupTreeItem) {
        payload.push({ kind: 'group', hash: i.workspaceHash, groupId: i.groupId });
      } else if (i instanceof BranchClusterItem) {
        // A fork cluster moves as all its forks, in their order.
        for (const m of this.clusterSessions(i)) payload.push({ kind: 'session', hash: m.workspaceHash, name: m.name });
      }
    }
    if (payload.length === 0) return;
    dataTransfer.set(DRAG_MIME, new vscode.DataTransferItem(uniqueDragEntries(payload)));
  }

  /** A cluster's forks in its container: the shown ones in their order, then
   *  any a running/stopped filter hides, so a drag never splits the set. */
  private clusterSessions(c: BranchClusterItem): SessionInfo[] {
    const all = this.lastWorkspaceItems.get(c.workspaceHash)?.allSessions;
    if (!all || c.members.length === 0) return c.members;
    const groups = this.index.getGroups(c.workspaceHash);
    const home = sessionContainer(c.members[0], groups);
    const shown = new Set(c.members.map(m => m.name));
    const hidden = all.filter(s => s.branchSetId === c.branchSetId && !shown.has(s.name) && sessionContainer(s, groups) === home);
    if (hidden.length === 0) return c.members;
    // Hidden ones take their saved place among the shown ones.
    const key = (s: SessionInfo): number => s.sortOrder ?? Number.MAX_SAFE_INTEGER;
    return [...c.members, ...hidden].sort((a, b) => key(a) - key(b));
  }

  /**
   * Drop semantics:
   *   - Session dropped on a GroupTreeItem → moved INTO that group (appended).
   *   - Session dropped on a SessionTreeItem inside a group → moved into that
   *     group AND reordered relative to the target session.
   *   - Session dropped on a root-level SessionTreeItem → cleared groupId,
   *     reordered at root relative to the target.
   *   - Session dropped on a WorkspaceTreeItem → moved to root, appended.
   *   - Group dropped on another GroupTreeItem → reordered at root (groups
   *     always live at root; cross-parent moves don't apply to groups).
   *   - Group dropped on a root-level SessionTreeItem → reordered at root
   *     relative to the target session.
   *   - Cross-workspace drops are refused (groups/sessions are workspace-scoped).
   */
  async handleDrop(
    target: vscode.TreeItem | undefined,
    dataTransfer: vscode.DataTransfer,
  ): Promise<void> {
    const item = dataTransfer.get(DRAG_MIME);
    if (!item) return;
    interface DragSession { kind: 'session'; hash: string; name: string }
    interface DragGroup { kind: 'group'; hash: string; groupId: string }
    interface DragTagSeparator { kind: 'tagSep'; hash: string; tagId: string; sepId: string }
    type Payload = DragSession | DragGroup | DragTagSeparator;
    if (!Array.isArray(item.value)) return;
    const raw = uniqueDragEntries(item.value as Payload[]);
    if (raw.length === 0) return;
    // Inside a tag: add and reorder in the tag's own order, nothing else moves.
    const tagTarget = target instanceof TagTreeItem ? { tagId: target.tag.id, key: undefined }
      : target instanceof TagSeparatorItem ? { tagId: target.tagId, key: `p:${target.sepId}` }
        : target instanceof SessionTreeItem && tagOfMemberRow(target.id)
          ? { tagId: tagOfMemberRow(target.id)!, key: `s:${target.session.name}` }
          : undefined;
    if (tagTarget) {
      await this.dropOnTag(tagTarget.tagId, tagTarget.key, raw as unknown as Array<{ kind: string; hash: string; name?: string; tagId?: string; sepId?: string }>);
      return;
    }
    if (!raw.some(r => r.kind === 'session' || r.kind === 'group')) return;
    // The "Sessions" folder holds the workspace root: a drop on it is a drop there.
    if (target instanceof SessionsFolderItem) target = this.lastWorkspaceItems.get(target.workspaceHash);
    // A fork cluster is a drop on its first fork: same container, same place.
    const clusterHead = target instanceof BranchClusterItem ? target.members[0] : undefined;

    const targetHash = target instanceof SessionTreeItem
      ? target.session.workspaceHash
      : target instanceof GroupTreeItem
        ? target.workspaceHash
        : target instanceof WorkspaceTreeItem
          ? target.workspaceHash
          : target instanceof BranchClusterItem
            ? target.workspaceHash
            : undefined;
    if (!targetHash) return;
    if (raw.some(r => r.hash !== targetHash)) {
      vscode.window.showInformationMessage(
        'Terminal Sessions: cross-workspace drag-drop is not supported.',
      );
      return;
    }

    const cfg = getConfig();
    const tmuxPath = await tmux.detectTmuxPath(cfg.tmuxPath);
    if (!tmuxPath) return;

    const sessions = raw.filter((r): r is DragSession => r.kind === 'session');
    const groups = raw.filter((r): r is DragGroup => r.kind === 'group');
    const draggingGroups = groups.length > 0;
    const indexGroups = this.index.getGroups(targetHash);
    const targetGroupMeta = target instanceof GroupTreeItem ? indexGroups[target.groupId] : undefined;

    // ── Resolve where the dragged items land ──────────────────────────────
    // `reorderContainer` = the container whose child list we reorder within
    //   (undefined = workspace root; a master id = that master's interior;
    //    a normal-group id = its session list).
    // `sessionDestGroupId` = the normal group (or root) dragged sessions join.
    // `groupDestParent`    = the master (or root) dragged groups/masters join.
    let sessionDestGroupId: string | undefined;
    let groupDestParent: string | undefined;
    let rejectSessions = false;

    if (target instanceof GroupTreeItem) {
      if (targetGroupMeta?.kind === 'master') {
        // Drop INTO the master: groups become its children; sessions can't.
        groupDestParent = target.groupId;
        rejectSessions = true;
      } else {
        // Drop on a normal group: sessions go INSIDE it; groups become its
        // siblings (same parent as the target group).
        sessionDestGroupId = target.groupId;
        groupDestParent = targetGroupMeta?.parentGroupId;
      }
    } else if (target instanceof SessionTreeItem || clusterHead) {
      const sGid = target instanceof SessionTreeItem ? target.session.groupId : clusterHead!.groupId;
      const sParent = sGid ? indexGroups[sGid]?.parentGroupId : undefined;
      sessionDestGroupId = sGid;          // join the target session's group (or root)
      groupDestParent = sGid ? sParent : undefined; // groups become siblings of that group
    } else {
      // WorkspaceTreeItem or empty space → root
      sessionDestGroupId = undefined;
      groupDestParent = undefined;
    }

    // Rows already in the destination container: only their old place says
    // whether the drag went up or down (sort numbers from another container
    // mean nothing here).
    const stayed = new Set<string>([
      ...sessions
        .filter(s => sessionContainer(this.index.getSessionMeta(targetHash, s.name) ?? {}, indexGroups) === sessionDestGroupId)
        .map(s => `s:${s.name}`),
      ...groups
        .filter(g => (indexGroups[g.groupId]?.parentGroupId ?? undefined) === groupDestParent)
        .map(g => `g:${g.groupId}`),
    ]);

    // ── Apply parent/group changes ────────────────────────────────────────
    if (draggingGroups) {
      // Masters hold only groups; re-parent each dragged group/master.
      // setGroupParent rejects cycles + non-master parents, returning false.
      let anyRejected = false;
      for (const g of groups) {
        const ok = this.index.setGroupParent(targetHash, g.groupId, groupDestParent);
        if (!ok && groupDestParent !== undefined) anyRejected = true;
      }
      if (anyRejected) {
        vscode.window.showInformationMessage(
          'Terminal Sessions: can\'t move a master group inside itself or its own descendant.',
        );
      }
    } else {
      if (rejectSessions) {
        vscode.window.showInformationMessage(
          'Terminal Sessions: master groups hold only groups, not sessions. Drop the session on a normal group or the workspace root.',
        );
        return;
      }
      for (const s of sessions) {
        this.index.setSessionGroup(targetHash, s.name, sessionDestGroupId);
      }
    }

    // ── Reorder within the destination container ──────────────────────────
    const reorderContainer = draggingGroups ? groupDestParent : sessionDestGroupId;
    const all = await enrichSessions(tmuxPath, cfg.sessionPrefix, this.index);
    const wsSessions = all.filter(s => s.workspaceHash === targetHash);
    const freshGroups = this.index.getGroups(targetHash);

    interface Child {
      key: string;
      isGroup: boolean;
      sortOrder: number;
      session?: SessionInfo;
      groupId?: string;
    }
    // The reorder container can be: root (undefined), a master (child
    // groups/masters), or a normal group (its sessions).
    const buildChildList = (containerId: string | undefined): Child[] => {
      const list: Child[] = [];
      const containerKind = containerId ? freshGroups[containerId]?.kind : undefined;
      if (containerId !== undefined && containerKind !== 'master') {
        // Normal group container → its sessions.
        for (const s of wsSessions) {
          if (s.groupId !== containerId) continue;
          list.push({ key: `s:${s.name}`, isGroup: false, sortOrder: s.sortOrder ?? Number.MAX_SAFE_INTEGER, session: s });
        }
      } else {
        // Root or master container → child groups/masters.
        for (const [gid, g] of Object.entries(freshGroups)) {
          if ((g.parentGroupId ?? undefined) !== containerId) continue;
          list.push({ key: `g:${gid}`, isGroup: true, sortOrder: g.sortOrder ?? Number.MAX_SAFE_INTEGER, groupId: gid });
        }
        // Root also holds ungrouped sessions.
        if (containerId === undefined) {
          for (const s of wsSessions) {
            if (sessionContainer(s, freshGroups) !== undefined) continue;
            list.push({ key: `s:${s.name}`, isGroup: false, sortOrder: s.sortOrder ?? Number.MAX_SAFE_INTEGER, session: s });
          }
        }
      }
      list.sort((a, b) => a.sortOrder - b.sortOrder);
      return list;
    };

    const destChildren = buildChildList(reorderContainer);
    const targetSetId = target instanceof BranchClusterItem ? target.branchSetId
      : target instanceof SessionTreeItem ? target.session.branchSetId : undefined;
    const rawKeys = raw.flatMap(r => (r.kind === 'session' ? [`s:${r.name}`] : r.kind === 'group' ? [`g:${r.groupId}`] : []));
    // Forks of a dragged set already here move along, so the set stays in one
    // piece (the sidebar folds it into one row at its first fork).
    const draggedOrder = withSetMates(
      destChildren.map(c => ({ key: c.key, setId: c.session?.branchSetId })),
      rawKeys, targetSetId,
    );
    const draggedKeys = new Set<string>(draggedOrder);
    for (const k of draggedOrder) if (!rawKeys.includes(k)) stayed.add(k);

    const draggedChildren = destChildren.filter(c => draggedKeys.has(c.key));
    const rest = destChildren.filter(c => !draggedKeys.has(c.key));

    let insertIdx: number;
    let targetKey: string | undefined;
    if (target instanceof SessionTreeItem) targetKey = `s:${target.session.name}`;
    else if (target instanceof GroupTreeItem) targetKey = `g:${target.groupId}`;
    else if (clusterHead) targetKey = `s:${clusterHead.name}`;
    insertIdx = dropInsertIndex(
      destChildren.map(c => ({ key: c.key, setId: c.session?.branchSetId })),
      draggedKeys, targetKey, targetSetId, stayed,
    );

    // The dragged children in pick order (set mates next to their set), so a
    // multi-select drag keeps the user's order.
    const draggedInOrder: Child[] = draggedOrder.flatMap(k => {
      const c = draggedChildren.find(x => x.key === k);
      return c ? [c] : [];
    });
    const reordered = [...rest.slice(0, insertIdx), ...draggedInOrder, ...rest.slice(insertIdx)];

    // Persist new sortOrder: integers 0..N-1 within the destination container.
    reordered.forEach((c, i) => {
      if (c.isGroup && c.groupId) {
        this.index.setGroupSortOrder(targetHash, c.groupId, i);
      } else if (c.session) {
        this.index.setSessionSortOrder(targetHash, c.session.name, i);
      }
    });

    if (cfg.sidebarSortMode !== 'custom') {
      await setSortMode('custom');
      vscode.window.setStatusBarMessage(
        'Terminal Sessions: switched sort mode to Custom',
        2500,
      );
    }
    this.refresh();
  }

  /** A drop inside a tag: dragged sessions join it, dragged separators of
   *  this tag move; all land at the target row (after it when dragging
   *  down, as in the groups above), or at the end on the tag row itself. */
  private async dropOnTag(
    tagId: string,
    targetKey: string | undefined,
    raw: Array<{ kind: string; hash: string; name?: string; tagId?: string; sepId?: string }>,
  ): Promise<void> {
    const cfg = getConfig();
    const tmuxPath = await tmux.detectTmuxPath(cfg.tmuxPath);
    if (!tmuxPath || !this.index.getTags()[tagId]) return;
    const added = raw.filter(r => r.kind === 'session' && r.name).map(r => ({ hash: r.hash, name: r.name! }));
    if (added.length > 0) this.index.setSessionsTagged(added, tagId, true);
    const all = await enrichSessions(tmuxPath, cfg.sessionPrefix, this.index);
    // Read the tag after the awaits: another window may have changed it.
    const def = this.index.getTags()[tagId];
    if (!def) return;
    const members: Array<{ name: string }> = [
      ...all.filter(s => this.index.getSessionMeta(s.workspaceHash, s.name)?.tags?.includes(tagId)),
      ...this.index.killedTagMembers(tagId).map(name => ({ name })),
    ];
    const full = toLayout(tagEntries(def.layout, members));
    const keys = raw.flatMap(r => (r.kind === 'session' && r.name ? [`s:${r.name}`]
      : r.kind === 'tagSep' && r.tagId === tagId && r.sepId ? [`p:${r.sepId}`] : []));
    if (keys.length === 0) return;
    let before = targetKey;
    const tIdx = targetKey ? full.findIndex(it => layoutKey(it) === targetKey) : -1;
    const firstMoved = full.findIndex(it => keys.includes(layoutKey(it)));
    if (tIdx >= 0 && firstMoved >= 0 && firstMoved < tIdx) {
      // Dragging down: land after the target, i.e. before the next slot that stays.
      before = full.slice(tIdx + 1).map(layoutKey).find(k => !keys.includes(k));
    }
    this.index.setTagLayout(tagId, moveInLayout(full, keys, before));
    this.refresh();
  }
}

let provider: SessionsTreeProvider | undefined;

export function registerSidebar(
  ctx: vscode.ExtensionContext,
  index: SessionIndex,
  claude: ClaudeTracker,
  notes: NoteStore,
): void {
  provider = new SessionsTreeProvider(index, claude, notes);
  // Disable the built-in Collapse All — it folds the workspace folders too,
  // which hides every session. We expose a custom "Collapse Sessions" that
  // folds session detail rows (Claude inline detail + Agents folder) and
  // re-expands the workspace folder so the session list stays visible.
  const treeView = vscode.window.createTreeView(VIEW_ID, {
    treeDataProvider: provider,
    showCollapseAll: false,
    dragAndDropController: provider,
    // Multi-select: lets batch actions (Add/Remove Favorites) and drag-drop
    // operate on several rows at once. Commands that don't understand a
    // selection keep acting on the clicked row only.
    canSelectMany: true,
  });
  ctx.subscriptions.push(treeView);
  ctx.subscriptions.push(
    vscode.window.registerFileDecorationProvider(new StoppedSessionDecorationProvider()),
    vscode.window.registerFileDecorationProvider(new BranchSetDecorationProvider()),
    vscode.window.registerFileDecorationProvider(new DetailDecorationProvider()),
  );
  treeViewRef = treeView;
  // A note written (or deleted) anywhere — this window's editor, the delete
  // command, another window — moves both the ✎ markers and the Notes folder.
  ctx.subscriptions.push(notes.onDidChange(() => provider?.refresh()));
  // Track which containers the user has open so the tab-focus highlight can
  // skip sessions that aren't currently on-screen (it must never expand them).
  ctx.subscriptions.push(
    treeView.onDidExpandElement(e => provider?.noteExpanded(e.element, true)),
    treeView.onDidCollapseElement(e => provider?.noteExpanded(e.element, false)),
  );
  updateTreeViewDescription();
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('terminalSessions.sidebarFilterMode')) {
        updateTreeViewDescription();
        provider?.refresh();
      }
      // The tree itself is refreshed by extension.ts's settings listener.
      if (e.affectsConfiguration('terminalSessions.sidebarWorkspaceScope')) {
        updateTreeViewDescription();
        updateBadge();
      }
    }),
    // A folder added to or removed from this window changes what "this
    // workspace" covers, and whether a folderless window scopes at all.
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (getConfig().sidebarWorkspaceScope !== 'current') return;
      updateTreeViewDescription();
      provider?.refresh();
      updateBadge();
    }),
  );

  // Activity-bar badge: surfaces agent sessions that need user attention
  // (waiting = Claude paused for approval; working = actively generating).
  // Waiting is more urgent, so we show waiting count first; if none, show
  // working count; if neither, remove the badge.
  const updateBadge = (): void => {
    // Count only sessions the tracker is actively watching (its in-memory
    // snapshot map) instead of statSync-ing every session ever recorded in the
    // index on every event — only live sessions can be waiting/working anyway.
    // Under Show Only This Workspace, only what this window lists counts.
    const inScope = provider?.badgeScope();
    // Fill the verified tab lookups in the background; count again once they
    // change what is in scope (a second pass finds nothing new and stops).
    if (inScope) void provider?.refreshAttachedTabs().then(changed => { if (changed) updateBadge(); });
    const { waiting, working, unread } = claude.attentionCounts(inScope);
    const where = inScope ? ' in this window' : '';
    if (waiting > 0) {
      treeView.badge = {
        value: waiting,
        tooltip: `${waiting} agent session${waiting === 1 ? '' : 's'} waiting for you${where}`,
      };
    } else if (unread > 0) {
      // Finished results you haven't looked at yet outrank "still working".
      treeView.badge = {
        value: unread,
        tooltip: `${unread} agent session${unread === 1 ? '' : 's'} finished since you looked${where}`,
      };
    } else if (working > 0) {
      treeView.badge = {
        value: working,
        tooltip: `${working} agent session${working === 1 ? '' : 's'} working${where}`,
      };
    } else {
      treeView.badge = undefined;
    }
  };

  // Coalesce the agent-event stream: a working agent flushes its transcript many
  // times per second, and each flush used to trigger a full-tree refresh (one
  // tmux spawn per expanded node) + a badge recompute. Throttle to at most one
  // refresh per REFRESH_COALESCE_MS so a burst of writes costs one refresh, not
  // dozens — the sidebar still updates ~3×/sec while an agent streams.
  const REFRESH_COALESCE_MS = 300;
  let refreshPending = false;
  let refreshTimer: NodeJS.Timeout | undefined;
  const doRefresh = (): void => { provider?.refresh(); updateBadge(); };
  const scheduleRefresh = (): void => {
    if (refreshPending) return;
    refreshPending = true;
    refreshTimer = setTimeout(() => { refreshPending = false; doRefresh(); }, REFRESH_COALESCE_MS);
  };
  ctx.subscriptions.push(claude.onChange(scheduleRefresh));
  const interval = setInterval(doRefresh, 10_000);
  ctx.subscriptions.push({ dispose: () => { clearInterval(interval); if (refreshTimer) clearTimeout(refreshTimer); } });
  updateBadge();
}

export function refreshSidebar(): void { provider?.refresh(); }

/** Window-local: the live text filter also searches the workspaces Show Only
 *  This Workspace hides, until the filter changes or clears. */
export function includeOtherWorkspacesInFilter(): void {
  provider?.includeOtherWorkspacesInFilter();
  updateTreeViewDescription();
}

/** Set/clear the live text filter (undefined or '' clears). The view's
 *  description mirrors the state so a forgotten filter is always visible. */
export function setSidebarTextFilter(q: string | undefined): void {
  provider?.setTextFilter(q);
  updateTreeViewDescription();
}

export function getSidebarTextFilter(): string | undefined {
  return provider?.getTextFilter();
}

let treeViewRef: vscode.TreeView<vscode.TreeItem> | undefined;

/** Select and scroll to a session in the sidebar by tmux session name.
 *  `focus` true also moves keyboard focus to the tree (for the explicit
 *  "Reveal in Terminal Sessions View" command); the auto-highlight on tab focus
 *  leaves it false so it never steals focus from the terminal.
 *  `expand` true (the explicit command) builds the collapsed branch and lets
 *  reveal() open every ancestor group/master. `expand` false (tab focus) only
 *  highlights the session when it is ALREADY visible — it never expands a
 *  hidden branch, so switching terminal tabs won't reorganize the sidebar. */
export async function revealSessionInSidebar(
  sessionName: string,
  focus = false,
  expand = true,
): Promise<void> {
  if (!provider || !treeViewRef) return;

  if (!expand) {
    // Tab-focus highlight: select only when the session is on-screen already.
    // reveal() always expands ancestors, so we gate on isSessionVisible() and
    // bail out otherwise — no walk, no expansion, no scroll to a hidden row.
    const item = provider.getLastSessionItem(sessionName);
    if (!item || !provider.isSessionVisible(item.session)) return;
    try {
      await treeViewRef.reveal(item, { select: true, focus, expand: false });
    } catch { /* stale item — ignore */ }
    return;
  }

  let item = provider.getLastSessionItem(sessionName);
  if (!item) {
    // Not yet rendered — happens when the session lives in a collapsed group or
    // master. Walk the whole tree (workspaces → masters → groups) so its
    // TreeItem is built and cached before reveal. reveal() then expands the
    // ancestor chain itself via getParent().
    const stack: vscode.TreeItem[] = await provider.getChildren();
    let guard = 0;
    while (stack.length && guard++ < 5000) {
      const node = stack.pop()!;
      // Descend into fork clusters too, so a clustered session's row is built and
      // cached (and its cluster registered for getParent) before reveal walks up.
      if (node instanceof WorkspaceTreeItem
        || node instanceof SessionsFolderItem
        || node instanceof GroupTreeItem
        || node instanceof BranchClusterItem) {
        // eslint-disable-next-line no-await-in-loop
        const kids = await provider.getChildren(node);
        for (const k of kids) stack.push(k);
      }
    }
    item = provider.getLastSessionItem(sessionName);
  }
  if (!item) return;
  try {
    await treeViewRef.reveal(item, { select: true, focus, expand: false });
  } catch { /* reveal can throw if the item is stale — ignore */ }
}

/** The workspace scope really narrows this window: set to `current` AND a
 *  folder is open (a folderless window has no "this workspace" and lists all). */
function scopeIsActive(cfg: ReturnType<typeof getConfig>): boolean {
  return cfg.sidebarWorkspaceScope === 'current' && windowFolderPaths().length > 0;
}

function updateTreeViewDescription(): void {
  if (!treeViewRef) return;
  const cfg = getConfig();
  const textQ = provider?.getTextFilter();
  const parts: string[] = [];
  const wide = !!textQ && provider?.filterSearchesAllWorkspaces();
  if (scopeIsActive(cfg) && !wide) parts.push('This workspace');
  if (textQ) parts.push(wide ? `filter: ${textQ} (all workspaces)` : `filter: ${textQ}`);
  else if (cfg.sidebarFilterMode === 'running') parts.push('Running only');
  else if (cfg.sidebarFilterMode === 'stopped') parts.push('Stopped only');
  treeViewRef.description = parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * Collapse session detail rows (Claude detail children, Agents folder) while
 * keeping the workspace folders expanded. Strategy: trigger VS Code's built-in
 * collapse-all command (which folds everything), then programmatically reveal
 * each workspace item with expand:1 so only the top level re-opens. The
 * sessions and their detail rows stay collapsed because they're children of
 * the workspace and `expand:1` only opens the workspace itself.
 */
export async function collapseAllSessions(): Promise<void> {
  if (!treeViewRef || !provider) return;
  try {
    await vscode.commands.executeCommand(
      `workbench.actions.treeView.${VIEW_ID}.collapseAll`,
    );
  } catch { /* fallback below still works if the built-in id changes */ }
  const roots = await provider.getChildren();
  for (const root of roots) {
    if (root instanceof WorkspaceTreeItem) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await treeViewRef.reveal(root, { expand: 1, focus: false, select: false });
        // The groups live one level down when the "Sessions" folder is shown.
        // eslint-disable-next-line no-await-in-loop
        for (const kid of await provider.getChildren(root)) {
          if (!(kid instanceof SessionsFolderItem)) continue;
          // eslint-disable-next-line no-await-in-loop
          await treeViewRef.reveal(kid, { expand: 1, focus: false, select: false });
        }
      } catch { /* reveal can throw if the item is stale — ignore */ }
    }
  }
}
