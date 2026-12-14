import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AgentProvider, AgentSessionSummary, TranscriptTailState } from '../types';
import { commandOnPath } from '../detect';
import { uninstallJsonSettingsHook } from '../hooks';
import {
  AGY_HOOKS_PATH,
  installAgyHooksFile,
  uninstallAgyHooksFile,
  isAgyHooksFileInstalled,
  agyHooksFileNeedsUpgrade,
} from './hooks-file';
import { reduceAgyTranscriptLine, readAgyTranscriptSummary } from './transcript';
import { FlagSpec, captureFlags, withFlags } from '../launch-flags';
import { posixQuote } from '../../shell-escape';

// agy mirrors Claude's launch surface (same `--dangerously-skip-permissions`
// yolo flag, per the user's `agyd` alias). MCP lives in agy's own config, not
// on the command line, so nothing MCP-ish is captured here.
const AGY_FLAGS: FlagSpec = {
  bool: ['--dangerously-skip-permissions'],
  value: { '--model': {}, '--add-dir': { path: true } },
};

// ───────────────────────── Antigravity (`agy`) provider ─────────────────────────
//
// Google Antigravity CLI. Go binary `agy` at ~/.local/bin/agy. Its event hooks
// live in ~/.gemini/config/hooks.json (see ./hooks-file). Its settings.json
// holds the `statusLine` command, which gives the forwarder the live state
// (agent_state, context_window, conversation_id, model, cwd) on every change.
// Releases up to 1.0.2 wrote the event hooks into settings.json too, where agy
// never runs them; an upgrade moves them.
//
// CLI home is ~/.gemini/antigravity-cli/ (NOT ~/.antigravity, and NOT the
// sibling ~/.gemini/settings.json which belongs to a different tool, Gemini CLI).

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const AGY_HOME = path.join(os.homedir(), '.gemini', 'antigravity-cli');
const SETTINGS_PATH = path.join(AGY_HOME, 'settings.json');
const BRAIN_DIR = path.join(AGY_HOME, 'brain');
const LAST_CONV_PATH = path.join(AGY_HOME, 'cache', 'last_conversations.json');
const HISTORY_PATH = path.join(AGY_HOME, 'history.jsonl');
const SUMMARIES_DB = path.join(AGY_HOME, 'conversation_summaries.db');

/** Antigravity's conversation titles (what its resume picker shows) live in a
 *  sqlite db: the LLM-generated title sits in the `preview` column (3–5 title-cased
 *  words, despite the name) and `title` is empty or a copy of it unless the user
 *  renamed the conversation. Read through the `sqlite3` CLI so we need no native module; an
 *  empty map when the CLI or the db is missing. Cached a few seconds because the
 *  resume picker asks once per candidate. */
interface AgyTitles { custom?: string; auto?: string }
/** `preview` holds the generated title only for conversations titled by newer agy
 *  builds; older rows carry a long snippet of the first message instead (hundreds
 *  of chars, sentence punctuation). Keep only what reads as a title. */
function looksLikeTitle(p: string): boolean {
  const t = p.trim();
  return t.length > 0 && t.length <= 80 && !/[.!?…]$/.test(t) && t.split(/\s+/).length <= 12;
}
let agyTitleCache: { at: number; map: Map<string, AgyTitles> } | undefined;
function agyTitlesById(): Map<string, AgyTitles> {
  const now = Date.now();
  if (agyTitleCache && now - agyTitleCache.at < 5000) return agyTitleCache.map;
  const map = new Map<string, AgyTitles>();
  try {
    if (fs.existsSync(SUMMARIES_DB)) {
      // A WAL-mode db opened read-only needs its -wal/-shm files, which exist
      // only while agy has the db open: with no agy running, `-readonly` fails
      // to open it at all. Then there is nothing in a WAL to miss, and the
      // immutable URI reads the file as it stands.
      const target = fs.existsSync(`${SUMMARIES_DB}-wal`)
        ? SUMMARIES_DB
        : `file:${encodeURI(SUMMARIES_DB)}?immutable=1`;
      const out = execFileSync('sqlite3', [
        '-readonly', '-json', target,
        "select conversation_id as id, title, preview from conversation_summaries where title <> '' or preview <> ''",
      ], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      const rows = out.trim() ? JSON.parse(out) as { id?: unknown; title?: unknown; preview?: unknown }[] : [];
      for (const r of rows) {
        if (typeof r.id !== 'string') continue;
        // Newer agy builds also store the generated title in `title`, equal
        // to `preview`; only a title that differs from it is a `/rename`.
        map.set(r.id, {
          custom: typeof r.title === 'string' && r.title && r.title !== r.preview ? r.title : undefined,
          auto: typeof r.preview === 'string' && looksLikeTitle(r.preview) ? r.preview : undefined,
        });
      }
    }
  } catch { /* no sqlite3 CLI, locked db, or unexpected output */ }
  agyTitleCache = { at: now, map };
  return map;
}

// agy hook events we forward. Stop → turn finished (idle); the tool events
// name the running tool. agy has no Notification or permission event: a
// prompt waiting for approval shows only in the statusLine state.
// PreInvocation / PostInvocation fire per model call and add nothing here.
const AGY_HOOK_EVENTS = [
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'Stop',
] as const;

// Both the shared forwarder name and the marker we match on for our entries.
const HOOK_MARKER = 'agent-hook.sh';

// Side key under which a user's pre-existing statusLine is stashed before we
// install ours, so uninstall can restore it instead of deleting theirs.
const STATUSLINE_BACKUP_KEY = 'statusLine_pre_terminal_sessions';

function isOurAgyHook(command: string): boolean {
  return command.includes(HOOK_MARKER);
}

/** Event hooks of ours still in settings.json, where agy ignores them. */
function hasLegacySettingsHooks(): boolean {
  const settings = safeReadJson<{ hooks?: Record<string, unknown> }>(SETTINGS_PATH);
  return Boolean(settings?.hooks && JSON.stringify(settings.hooks).includes(HOOK_MARKER));
}

function hasOurStatusLine(): boolean {
  const sl = safeReadJson<{ statusLine?: { command?: unknown } }>(SETTINGS_PATH)?.statusLine;
  return typeof sl?.command === 'string' && isOurAgyHook(sl.command);
}

function transcriptPathForConv(convId: string): string {
  return path.join(BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl');
}

function safeReadJson<T>(file: string): T | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; }
  catch { return undefined; }
}

/** Read the cwd → conversationId map agy keeps in cache/last_conversations.json. */
function readLastConversations(): Record<string, string> {
  return safeReadJson<Record<string, string>>(LAST_CONV_PATH) ?? {};
}

/** Reverse-lookup: the recorded cwd for a conversation id (best effort). */
function recordedCwdForConv(convId: string): string | undefined {
  const map = readLastConversations();
  for (const [cwd, id] of Object.entries(map)) {
    if (id === convId) return cwd;
  }
  return undefined;
}

/**
 * Register the statusLine command in agy's settings.json without disturbing the
 * hooks block. agy adopts the Claude-Code statusLine shape:
 *   { "statusLine": { "type": "command", "command": "…", "stack_with_default": true } }
 * `stack_with_default` keeps agy's own status line visible alongside ours.
 */
function installStatusLine(forwarderPath: string): boolean {
  let settings: Record<string, unknown> = {};
  if (fs.existsSync(SETTINGS_PATH)) {
    const parsed = safeReadJson<Record<string, unknown>>(SETTINGS_PATH);
    if (!parsed) return false; // unparseable: leave the user's file alone
    settings = parsed;
  }
  // Preserve a user-configured statusLine: if one is present and isn't ours,
  // stash it under a side key so uninstall can put it back. Capture only once —
  // re-installing must not overwrite an earlier backup with our own entry.
  const existing = settings.statusLine as { command?: unknown } | undefined;
  if (existing && typeof existing === 'object'
      && !(typeof existing.command === 'string' && isOurAgyHook(existing.command))
      && settings[STATUSLINE_BACKUP_KEY] === undefined) {
    settings[STATUSLINE_BACKUP_KEY] = existing;
  }
  settings.statusLine = {
    type: 'command',
    command: `"${forwarderPath}" agy statusline`,
    stack_with_default: true,
  };
  try {
    fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
    return true;
  } catch { return false; }
}

function uninstallStatusLine(): void {
  if (!fs.existsSync(SETTINGS_PATH)) return;
  const settings = safeReadJson<Record<string, unknown>>(SETTINGS_PATH);
  if (!settings) return;
  const sl = settings.statusLine as { command?: unknown } | undefined;
  if (sl && typeof sl === 'object' && typeof sl.command === 'string' && isOurAgyHook(sl.command)) {
    // Restore the user's previous statusLine if we stashed one on install;
    // otherwise just drop ours.
    const saved = settings[STATUSLINE_BACKUP_KEY];
    if (saved !== undefined) {
      settings.statusLine = saved;
      delete settings[STATUSLINE_BACKUP_KEY];
    } else {
      delete settings.statusLine;
    }
    try { fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2)); }
    catch { /* best effort */ }
  }
}

function safeReaddir(dir: string): string[] {
  try { return fs.readdirSync(dir); }
  catch { return []; }
}

export const agyProvider: AgentProvider = {
  id: 'agy',
  displayName: 'Antigravity',
  badge: 'agy',
  badgeIcon: 'rocket',
  resumeNeedsCwd: true,
  supportsFork: false,
  hookEvents: AGY_HOOK_EVENTS,

  isInstalled(): boolean {
    return commandOnPath('agy');
  },

  settingsPath(): string {
    return AGY_HOOKS_PATH;
  },

  async installHook(forwarderPath: string): Promise<boolean> {
    const ok = installAgyHooksFile(AGY_HOOK_EVENTS, (event) => `"${forwarderPath}" agy ${event}`);
    if (!ok) return false;
    // Drop the copies older releases left in settings.json (agy ignores them),
    // then register the statusLine there.
    if (hasLegacySettingsHooks()) await uninstallJsonSettingsHook(SETTINGS_PATH, isOurAgyHook);
    return installStatusLine(forwarderPath);
  },

  async uninstallHook(): Promise<boolean> {
    uninstallStatusLine();
    if (hasLegacySettingsHooks()) await uninstallJsonSettingsHook(SETTINGS_PATH, isOurAgyHook);
    return uninstallAgyHooksFile();
  },

  isHookInstalled(): boolean {
    // Older releases left their entries only in settings.json: that user opted
    // in too, and the upgrade moves them.
    return isAgyHooksFileInstalled(HOOK_MARKER) || hasLegacySettingsHooks() || hasOurStatusLine();
  },

  needsHookUpgrade(): boolean {
    return agyHooksFileNeedsUpgrade(AGY_HOOK_EVENTS, HOOK_MARKER)
      || hasLegacySettingsHooks()
      || !hasOurStatusLine();
  },

  isValidSessionId(id: string): boolean {
    return UUID_RE.test(id);
  },

  resolveTranscriptPath(sessionId: string, cwd: string, hintedPath?: string): string | undefined {
    if (hintedPath && fs.existsSync(hintedPath)) return hintedPath;
    if (!UUID_RE.test(sessionId)) return hintedPath;
    // The transcript may not exist yet for a brand-new conversation; return the
    // computed path so the tailer starts watching and picks it up on first write.
    return transcriptPathForConv(sessionId);
  },

  reduceTranscriptLine(state: TranscriptTailState, line: string): boolean {
    return reduceAgyTranscriptLine(state, line);
  },

  contextLimitFor(model: string | undefined): number {
    // Gemini-class models default to a very large window; the statusLine payload
    // supplies the real context_window_size when available.
    void model;
    return 1_000_000;
  },

  processNames: ['agy'],

  captureResumeFlags(argv: readonly string[]): string[] {
    return captureFlags(argv, AGY_FLAGS);
  },

  // agy exposes exactly one auto-approve switch and no `--permission-mode`.
  yolo: {
    on: ['--dangerously-skip-permissions'],
    off: ['--dangerously-skip-permissions'],
  },

  buildResumeCommand(
    sessionId: string,
    terminalCwd: string,
    transcriptPath?: string,
    extraFlags?: readonly string[],
  ): string {
    void transcriptPath;
    const recorded = recordedCwdForConv(sessionId);
    // Single-quote the recorded cwd and conversation id (posixQuote) so a path or
    // id carrying shell metacharacters isn't expanded when the resume command runs.
    const base = recorded && recorded !== terminalCwd
      // agy is cwd-sensitive; cd back to the recorded workspace before resuming.
      ? `cd ${posixQuote(recorded)} && agy --conversation ${posixQuote(sessionId)}`
      : `agy --conversation ${posixQuote(sessionId)}`;
    return withFlags(base, extraFlags, AGY_FLAGS);
  },

  listSessions(cwd?: string): AgentSessionSummary[] {
    const out: AgentSessionSummary[] = [];
    const lastConv = readLastConversations();

    // cwd → conv map gives us the authoritative cwd for each conversation.
    const cwdByConv = new Map<string, string>();
    for (const [dir, id] of Object.entries(lastConv)) {
      if (typeof id === 'string') cwdByConv.set(id, dir);
    }

    // Most recent prompt text per conversation (from the global history log).
    const firstMsgByConv = new Map<string, string>();
    try {
      const hist = fs.readFileSync(HISTORY_PATH, 'utf8').split('\n');
      for (const line of hist) {
        if (!line) continue;
        try {
          const h = JSON.parse(line) as { display?: string; conversationId?: string };
          if (h.conversationId && typeof h.display === 'string' && !firstMsgByConv.has(h.conversationId)) {
            firstMsgByConv.set(h.conversationId, h.display.slice(0, 200));
          }
        } catch { /* skip */ }
      }
    } catch { /* no history yet */ }

    // Enumerate on-disk conversations by their brain/ transcript dirs.
    const titles = agyTitlesById();
    for (const convId of safeReaddir(BRAIN_DIR)) {
      if (!UUID_RE.test(convId)) continue;
      const tp = transcriptPathForConv(convId);
      if (!fs.existsSync(tp)) continue;
      const recordedCwd = cwdByConv.get(convId);
      // When a workspace filter is active, treat an unknown-cwd conversation as
      // non-matching: agy keeps only the newest conversation per directory in
      // cache/last_conversations.json, so older ones have no recorded cwd and
      // would otherwise leak into every workspace (and resume with no cwd).
      if (cwd && recordedCwd !== cwd) continue; // cwd filter
      const summary = readAgyTranscriptSummary(tp);
      out.push({
        agent: 'agy',
        sessionId: convId,
        transcriptPath: tp,
        cwd: recordedCwd,
        firstUserMessage: firstMsgByConv.get(convId) ?? summary?.firstUserMessage,
        customTitle: titles.get(convId)?.custom,
        autoTitle: titles.get(convId)?.auto,
        lineCount: summary?.lineCount,
        byteSize: summary?.byteSize,
        mtimeMs: summary?.mtimeMs,
      });
    }

    out.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
    return out;
  },

  readTitles(transcriptPath: string) {
    const convId = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/.exec(transcriptPath)?.[1];
    const t = convId ? agyTitlesById().get(convId) : undefined;
    return t ? { customTitle: t.custom, autoTitle: t.auto } : undefined;
  },

  readTranscriptSummary(transcriptPath: string) {
    const s = readAgyTranscriptSummary(transcriptPath);
    if (!s) return undefined;
    const convId = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/.exec(transcriptPath)?.[1];
    const t = convId ? agyTitlesById().get(convId) : undefined;
    return t ? { ...s, customTitle: t.custom, autoTitle: t.auto } : s;
  },
};
