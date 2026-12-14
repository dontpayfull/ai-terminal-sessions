// agy reads hooks from ~/.gemini/config/hooks.json, never from its
// settings.json. Releases up to 1.0.2 wrote them into settings.json, where
// they never ran. These tests cover the hooks file, the move of an old
// install, the forwarder's handling of agy and Grok payloads, and the
// tracker seeing one finish when both the Stop hook and the statusLine
// report it.

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  AGY_HOOKS_PATH,
  installAgyHooksFile,
  uninstallAgyHooksFile,
  agyHooksFileNeedsUpgrade,
} from '../src/agents/agy/hooks-file';
import { agyProvider } from '../src/agents/agy/provider';
import { ClaudeTracker } from '../src/claude-tracker';
import { AgentRegistry } from '../src/agents/registry';

const MARK = 'agent-hook.sh';
const FWD = '/x/agent-hook.sh';
const EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'];
const cmd = (e: string) => `"${FWD}" agy ${e}`;
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('hooks file: our group sits beside the others, in agy shape', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agyh-')), 'hooks.json');
  fs.writeFileSync(f, JSON.stringify({ other: { Stop: [{ type: 'command', command: 'x' }] } }));
  assert.equal(installAgyHooksFile(EVENTS, cmd, f), true);
  const d = read(f);
  assert.deepEqual(d.other, { Stop: [{ type: 'command', command: 'x' }] });
  const g = d['terminal-sessions'];
  assert.equal(g.enabled, true);
  assert.deepEqual(g.Stop, [{ type: 'command', command: cmd('Stop'), timeout: 5 }]);
  assert.deepEqual(g.PreToolUse, [{ matcher: '*', hooks: [{ type: 'command', command: cmd('PreToolUse'), timeout: 5 }] }]);
  assert.equal(agyHooksFileNeedsUpgrade(EVENTS, MARK, f), false);
  assert.equal(agyHooksFileNeedsUpgrade([...EVENTS, 'PostInvocation'], MARK, f), true);

  // A user who switched our group off keeps it off on reinstall.
  g.enabled = false;
  fs.writeFileSync(f, JSON.stringify(d));
  installAgyHooksFile(EVENTS, cmd, f);
  assert.equal(read(f)['terminal-sessions'].enabled, false);

  assert.equal(uninstallAgyHooksFile(f), true);
  assert.deepEqual(read(f), { other: { Stop: [{ type: 'command', command: 'x' }] } });
});

test('hooks file: a file that is not valid JSON is left alone', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agyh-')), 'hooks.json');
  fs.writeFileSync(f, '{ broken');
  assert.equal(installAgyHooksFile(EVENTS, cmd, f), false);
  assert.equal(fs.readFileSync(f, 'utf8'), '{ broken');
});

test('provider: an install from 1.0.2 moves to hooks.json and keeps the statusLine', async () => {
  const settings = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.rmSync(AGY_HOOKS_PATH, { force: true });
  fs.writeFileSync(settings, JSON.stringify({
    model: 'keep-me',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: `"${FWD}" agy Stop` }] }],
      PreToolUse: [{ hooks: [{ type: 'command', command: 'user-own.sh' }] }],
    },
    statusLine: { type: 'command', command: `"${FWD}" agy statusline`, stack_with_default: true },
  }));

  assert.equal(agyProvider.isHookInstalled(), true);
  assert.equal(agyProvider.needsHookUpgrade(), true);
  assert.equal(await agyProvider.installHook(FWD), true);

  const s = read(settings);
  assert.equal(s.model, 'keep-me');
  assert.deepEqual(s.hooks, { PreToolUse: [{ hooks: [{ type: 'command', command: 'user-own.sh' }] }] });
  assert.match(s.statusLine.command, /agy statusline/);
  assert.deepEqual(Object.keys(read(AGY_HOOKS_PATH)['terminal-sessions']).sort(),
    ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'enabled']);
  assert.equal(agyProvider.needsHookUpgrade(), false);

  assert.equal(await agyProvider.uninstallHook(), true);
  assert.deepEqual(read(AGY_HOOKS_PATH), {});
  assert.equal(read(settings).statusLine, undefined);
  assert.equal(agyProvider.isHookInstalled(), false);
});

function runHook(agent: string, event: string, payload: object): Record<string, unknown> {
  const root = path.join(os.homedir(), '.terminal-sessions');
  const log = path.join(root, 'agent-events.log');
  fs.rmSync(root, { recursive: true, force: true });
  const env = { ...process.env, TMUX: '', TMUX_PANE: '' };
  const r = spawnSync('/bin/bash', [path.join(__dirname, '..', '..', 'media', 'agent-hook.sh'), agent, event],
    { input: JSON.stringify(payload), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

test('forwarder: agy tool calls carry the tool name and its first argument', () => {
  const out = runHook('agy', 'PreToolUse', {
    conversationId: 'c1', hookEventName: 'PreToolUse', cwd: '/tmp',
    toolCall: { id: 't', name: 'run_command', args: { CommandLine: 'npm test', Cwd: '/tmp' } },
  });
  assert.equal(out.toolName, 'run_command');
  assert.equal(out.toolInput, 'npm test');
  assert.equal(out.sessionId, 'c1');
});

test('forwarder: a Stop that leaves agy running says so', () => {
  assert.equal(runHook('agy', 'Stop', { conversationId: 'c1', fullyIdle: false }).fullyIdle, false);
  assert.equal(runHook('agy', 'Stop', { conversationId: 'c1', fullyIdle: true }).fullyIdle, undefined);
});

test('forwarder: our Claude hook fired inside Grok is not taken for Claude', () => {
  const grok = runHook('claude', 'Stop', {
    hookEventName: 'Stop', hook_event_name: 'Stop', sessionId: 'g', session_id: 'g', cwd: '/tmp',
  });
  assert.equal(grok.detached, 'compat:grok');
  assert.equal(grok.tmuxSession, '');
  const claude = runHook('claude', 'Stop', { hook_event_name: 'Stop', session_id: 'c', cwd: '/tmp' });
  assert.equal(claude.detached, undefined);
});

// ── tracker: one finish whether the Stop hook or the idle ping comes first ──

const ROOT = path.join(os.homedir(), '.terminal-sessions');
const LOG = path.join(ROOT, 'agent-events.log');
const CONV = '0b6d1c2e-1111-4c34-b532-8c43d440c9dc';
const TP = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', CONV,
  '.system_generated', 'logs', 'transcript.jsonl');
const now = Date.now();
const sec = (ms: number) => Math.floor((now - ms) / 1000);
const base = (tmux: string, ms: number) => ({ agent: 'agy', ts: sec(ms), sessionId: CONV, tmuxSession: tmux,
  cwd: '/tmp', transcriptPath: '', toolName: '', toolInput: '', message: '' });
const ping = (tmux: string, state: string, ms: number) =>
  JSON.stringify({ ...base(tmux, ms), event: 'statusline', agentState: state });
const hook = (tmux: string, event: string, ms: number, extra: object = {}) =>
  JSON.stringify({ ...base(tmux, ms), event, ...extra });

function fakeIndex(unread: string[]) {
  return {
    recordAgentSession: () => undefined,
    dropMislabeledClaudeIds: () => 0,
    recordClaudeSession: () => undefined,
    getSessionMeta: () => ({ folderPath: '/tmp' }),
    setSessionFolderPath: () => undefined,
    getAllWorkspaces: () => ({}),
    getWorkspace: () => undefined,
    isSessionMuted: () => false,
    isSessionAlertOnDone: () => false,
    getSessionUnread: () => false,
    setSessionUnread: (_h: string, tmux: string, u: unknown) => { if (u) unread.push(tmux); },
    recordResumeFlags: () => undefined,
  };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  let nudge = Date.now() + 200;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    if (Date.now() > nudge) { fs.appendFileSync(LOG, '\n'); nudge = Date.now() + 200; }
    await new Promise(r => setTimeout(r, 20));
  }
}

function startTracker(lines: string[]) {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(TP), { recursive: true });
  fs.writeFileSync(TP, JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE',
    status: 'DONE', created_at: new Date(now - 60_000).toISOString(), content: 'Answer.' }) + '\n');
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(LOG, lines.join('\n') + '\n');
  const unread: string[] = [];
  const ctx = { extensionPath: fs.mkdtempSync(path.join(os.homedir(), 'ts-ext-')) };
  const tracker = new ClaudeTracker(ctx as never, new AgentRegistry(), fakeIndex(unread) as never);
  tracker.start();
  return { tracker, unread };
}

for (const order of ['stop-first', 'ping-first'] as const) {
  test(`agy tracker: Stop hook and idle ping make one finish (${order})`, async () => {
    const tmux = order === 'stop-first' ? 'ts-9c396db3-961' : 'ts-9c396db3-962';
    const { tracker, unread } = startTracker([ping(tmux, 'idle', 400_000), ping(tmux, 'working', 60_000)]);
    try {
      await until(() => tracker.getSnapshot(tmux)?.state === 'working');
      const end = order === 'stop-first'
        ? [hook(tmux, 'Stop', 0), ping(tmux, 'idle', 0)]
        : [ping(tmux, 'idle', 0), hook(tmux, 'Stop', 0)];
      fs.appendFileSync(LOG, end.join('\n') + '\n');
      await until(() => tracker.getSnapshot(tmux)?.state === 'idle');
      await new Promise(r => setTimeout(r, 300));
      assert.deepEqual(unread, [tmux]);
    } finally {
      tracker.dispose();
    }
  });
}

test('agy tracker: a named tool stays shown while working pings arrive', async () => {
  const tmux = 'ts-9c396db3-963';
  const { tracker } = startTracker([ping(tmux, 'working', 30_000)]);
  try {
    await until(() => tracker.getSnapshot(tmux)?.state === 'working');
    fs.appendFileSync(LOG, [
      hook(tmux, 'PreToolUse', 0, { toolName: 'run_command', toolInput: 'npm test' }),
      ping(tmux, 'tool_use', 0),
      ping(tmux, 'working', 0),
    ].join('\n') + '\n');
    await until(() => tracker.getSnapshot(tmux)?.toolName === 'run_command');
    await new Promise(r => setTimeout(r, 300));
    assert.equal(tracker.getSnapshot(tmux)?.state, 'tool');
    fs.appendFileSync(LOG, hook(tmux, 'PostToolUse', 0) + '\n');
    await until(() => tracker.getSnapshot(tmux)?.state === 'working');
  } finally {
    tracker.dispose();
  }
});

test('agy tracker: a Stop with fullyIdle false keeps the turn running', async () => {
  const tmux = 'ts-9c396db3-964';
  const { tracker, unread } = startTracker([ping(tmux, 'working', 30_000)]);
  try {
    await until(() => tracker.getSnapshot(tmux)?.state === 'working');
    fs.appendFileSync(LOG, hook(tmux, 'Stop', 0, { fullyIdle: false }) + '\n'
      + hook(tmux, 'PreToolUse', 0, { toolName: 'view_file' }) + '\n');
    await until(() => tracker.getSnapshot(tmux)?.toolName === 'view_file');
    assert.deepEqual(unread, []);
  } finally {
    tracker.dispose();
  }
});
