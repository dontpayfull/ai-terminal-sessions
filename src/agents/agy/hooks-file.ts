import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Antigravity reads hooks from ~/.gemini/config/hooks.json (global) and
// <workspace>/.agents/hooks.json, never from antigravity-cli/settings.json
// ("Hooks in ~/.gemini/antigravity-cli/settings.json aren't loaded", agy hook
// docs). The file maps named groups to events:
//
//   { "<group>": { "enabled": true,
//                  "PreToolUse": [ { "matcher": "*", "hooks": [ <handler> ] } ],
//                  "Stop":       [ <handler> ] } }
//
// Tool events wrap their handlers in a matcher entry; the others list handlers
// directly. A handler is { "type": "command", "command": "…", "timeout": s }.
// We own one group and never touch the others.

export const AGY_HOOKS_PATH = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
export const AGY_HOOK_GROUP = 'terminal-sessions';

const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
// agy waits for a hook up to its timeout (30s by default) before going on.
// The forwarder only appends a log line; 5s is plenty and caps a stuck ps.
const TIMEOUT_S = 5;

type Json = Record<string, unknown>;

/** The file's object, {} when it does not exist yet, undefined when it cannot
 *  be read or is not a JSON object (then we must not overwrite it). */
function readHooksFile(file: string): Json | undefined {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? {} : undefined; }
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Json : undefined;
  } catch { return undefined; }
}

/** Atomic write: agy may read the file while we write it. */
function writeHooksFile(file: string, data: Json): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function ourGroup(data: Json): Json | undefined {
  const g = data[AGY_HOOK_GROUP];
  return g && typeof g === 'object' && !Array.isArray(g) ? g as Json : undefined;
}

/** Write our group with one handler per event. Replaces an older copy of the
 *  group, and keeps its `enabled` flag: a user who switched it off in the file
 *  keeps it off. Returns false when the file exists but is not valid JSON. */
export function installAgyHooksFile(
  events: readonly string[],
  command: (event: string) => string,
  file = AGY_HOOKS_PATH,
): boolean {
  const data = readHooksFile(file);
  if (!data) return false;
  const enabled = ourGroup(data)?.enabled;
  const group: Json = { enabled: typeof enabled === 'boolean' ? enabled : true };
  for (const event of events) {
    const handler = { type: 'command', command: command(event), timeout: TIMEOUT_S };
    group[event] = TOOL_EVENTS.has(event) ? [{ matcher: '*', hooks: [handler] }] : [handler];
  }
  data[AGY_HOOK_GROUP] = group;
  try { writeHooksFile(file, data); return true; }
  catch { return false; }
}

/** Remove our group, leaving every other group as it was. */
export function uninstallAgyHooksFile(file = AGY_HOOKS_PATH): boolean {
  const data = readHooksFile(file);
  if (!data) return false;
  if (!(AGY_HOOK_GROUP in data)) return true;
  delete data[AGY_HOOK_GROUP];
  try { writeHooksFile(file, data); return true; }
  catch { return false; }
}

export function isAgyHooksFileInstalled(marker: string, file = AGY_HOOKS_PATH): boolean {
  const data = readHooksFile(file);
  const g = data && ourGroup(data);
  return Boolean(g && JSON.stringify(g).includes(marker));
}

/** Our group is missing, or lacks a handler for one of the events. */
export function agyHooksFileNeedsUpgrade(events: readonly string[], marker: string, file = AGY_HOOKS_PATH): boolean {
  const data = readHooksFile(file);
  if (!data) return false; // unreadable: an install would fail the same way
  const g = ourGroup(data);
  if (!g) return true;
  return events.some(e => !JSON.stringify(g[e] ?? '').includes(marker));
}
