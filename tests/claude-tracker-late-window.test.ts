// Every window tails the same event log and shares one read offset. A window
// opened (or reloaded) while an agent waits on a question starts at the offset
// the other windows already saved, past the Notification that set "waiting".
// The row must still read waiting there, not done.
// Sequence from a real session (Claude Code 2.1.332, AskUserQuestion).

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeTracker } from '../src/claude-tracker';
import { AgentRegistry } from '../src/agents/registry';
import { clearTmuxPathCache } from '../src/tmux';
import { settings } from './helpers/setup';

const ROOT = path.join(os.homedir(), '.terminal-sessions');
const LOG = path.join(ROOT, 'agent-events.log');
const OFFSET = path.join(ROOT, '.agent-log-offset');
const MAP = path.join(ROOT, 'claude-map.json');

// A stand-in tmux that answers list-sessions with the panes a test calls live.
const LIVE = path.join(os.homedir(), 'fake-tmux-live');
const FAKE_TMUX = path.join(os.homedir(), 'fake-tmux');
fs.writeFileSync(FAKE_TMUX, `#!/bin/sh\n[ "$1" = list-sessions ] && cat "${LIVE}"\nexit 0\n`, { mode: 0o755 });
settings.set('terminalSessions.tmuxPath', FAKE_TMUX);

/** Long enough for the activation-time tmux check to have run. */
const settle = (): Promise<void> => new Promise(r => setTimeout(r, 400));

const indexWrites: string[] = [];
function fakeIndex() {
  const write = (what: string) => () => { indexWrites.push(what); };
  return {
    recordAgentSession: write('recordAgentSession'),
    dropMislabeledClaudeIds: () => 0,
    recordClaudeSession: write('recordClaudeSession'),
    getSessionMeta: () => ({ folderPath: '/tmp' }),
    setSessionFolderPath: write('setSessionFolderPath'),
    getAllWorkspaces: () => ({}),
    getWorkspace: () => undefined,
    isSessionMuted: () => false,
    isSessionAlertOnDone: () => false,
    getSessionUnread: () => undefined,
    setSessionUnread: write('setSessionUnread'),
    recordResumeFlags: write('recordResumeFlags'),
  };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 20));
  }
}

const now = Date.now();
const iso = (ms: number): string => new Date(now - ms).toISOString();
const sec = (ms: number): number => Math.floor((now - ms) / 1000);

/** The state another window left behind: the whole log read, the map saved. */
function lateWindow(tmux: string, session: string, events: (h: Hook) => string[], alive = true,
  opts: { readUpTo?: number; rotated?: boolean } = {}) {
  clearTmuxPathCache();
  fs.writeFileSync(LIVE, alive ? `${tmux}|0|0|1\n` : '');
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  const transcript = path.join(os.homedir(), `${session}.jsonl`);
  fs.writeFileSync(transcript, [
    { type: 'user', message: { role: 'user', content: 'Add a database' }, uuid: 'u-1', timestamp: iso(120_000) },
    {
      type: 'assistant', uuid: 'a-1', timestamp: iso(110_000),
      message: {
        id: 'msg-1', role: 'assistant', model: 'claude-opus-5-5',
        content: [
          { type: 'text', text: 'One question first.' },
          { type: 'tool_use', id: 'tu-1', name: 'AskUserQuestion', input: { questions: [] } },
        ],
      },
    },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const h: Hook = (event, ms, extra = {}) => JSON.stringify({
    agent: 'claude', event, ts: sec(ms), sessionId: session, tmuxSession: tmux, cwd: '/tmp',
    transcriptPath: transcript, toolName: '', toolInput: '', message: '', ...extra,
  });
  const lines = events(h);
  const body = lines.join('\n') + '\n';
  if (opts.rotated) {
    // Another window rotated the log: the events sit in <log>.1, the new log
    // is empty and the shared offset is back at 0.
    fs.writeFileSync(`${LOG}.1`, body);
    fs.writeFileSync(LOG, '');
    fs.writeFileSync(OFFSET, '0');
  } else {
    fs.writeFileSync(LOG, body);
    // readUpTo: the other windows have read only the first N events so far.
    const read = opts.readUpTo === undefined ? body : lines.slice(0, opts.readUpTo).join('\n') + '\n';
    fs.writeFileSync(OFFSET, String(Buffer.byteLength(read)));
  }
  fs.writeFileSync(MAP, JSON.stringify({
    [tmux]: { sessionId: session, agent: 'claude', cwd: '/tmp', transcriptPath: transcript, timestamp: (now - 100_000) },
  }));
  const ctx = { extensionPath: fs.mkdtempSync(path.join(os.homedir(), 'ts-ext-')) };
  return new ClaudeTracker(ctx as never, new AgentRegistry(), fakeIndex() as never);
}
type Hook = (event: string, ms: number, extra?: Record<string, unknown>) => string;

test('a window opened while an agent waits on a question shows it waiting', async () => {
  const tmux = 'ts-5a7e0001-2';
  indexWrites.length = 0;
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d1', h => [
    h('SessionStart', 125_000),
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 112_000, { toolName: 'AskUserQuestion' }),
    h('Notification', 100_000, { message: 'Claude needs your permission' }),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
    // Catching up is read-only: the window that saw it live already wrote it.
    assert.deepEqual(indexWrites, []);
    // And the shared offset is not moved backwards.
    assert.equal(fs.readFileSync(OFFSET, 'utf8'), String(fs.statSync(LOG).size));
  } finally {
    tracker.dispose();
  }
});

test('a question already answered is not brought back as waiting', async () => {
  const tmux = 'ts-5a7e0001-3';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d2', h => [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 112_000, { toolName: 'AskUserQuestion' }),
    h('Notification', 100_000, { message: 'Claude needs your permission' }),
    h('PostToolUse', 90_000, { toolName: 'AskUserQuestion' }),
    h('Stop', 80_000),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('a wait that started seconds ago is not alerted again on reload', async () => {
  const tmux = 'ts-5a7e0001-4';
  indexWrites.length = 0;
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d3', h => [
    h('UserPromptSubmit', 20_000),
    h('PreToolUse', 10_000, { toolName: 'AskUserQuestion' }),
    h('Notification', 5_000, { message: 'Claude needs your permission' }),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
    const alerted = (tracker as unknown as { lastWaitingNotifyPerSession: Map<string, number> })
      .lastWaitingNotifyPerSession;
    assert.equal(alerted.has(tmux), false);
    assert.deepEqual(indexWrites, []);
  } finally {
    tracker.dispose();
  }
});

// The two sequences of claude-tracker-subagent-permission, seen by a late window.
const wf = (h: Hook, event: string, ms: number, id: string): string =>
  h(event, ms, { toolName: 'Bash', agentId: id, agentType: 'workflow-subagent' });

test('late window: a workflow agent going on after its prompt ends the wait', async () => {
  const tmux = 'ts-5a7e0001-5';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d4', h => [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 115_000, { toolName: 'Workflow' }),
    h('PostToolUse', 114_000, { toolName: 'Workflow' }),
    h('Stop', 110_000),
    wf(h, 'PreToolUse', 64_000, 'a9a5bc06'),
    wf(h, 'PreToolUse', 60_000, 'a8510770'),
    h('Notification', 57_000, { message: 'Claude needs your permission' }),
    wf(h, 'PostToolUse', 57_000, 'a8510770'),
    wf(h, 'PostToolUse', 10_000, 'a9a5bc06'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('late window: the lead own prompt still waits while a workflow agent works', async () => {
  const tmux = 'ts-5a7e0001-6';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d5', h => [
    h('UserPromptSubmit', 120_000),
    wf(h, 'PreToolUse', 70_000, 'a8510770'),
    wf(h, 'PostToolUse', 69_000, 'a8510770'),
    h('PreToolUse', 60_000, { toolName: 'Bash' }),
    h('Notification', 58_000, { message: 'Claude needs your permission to use Bash' }),
    wf(h, 'PreToolUse', 40_000, 'a8510770'),
    wf(h, 'PostToolUse', 39_000, 'a8510770'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('a wait replayed for a pane that no longer exists is dropped', async () => {
  const tmux = 'ts-5a7e0001-7';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d6', h => [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 112_000, { toolName: 'AskUserQuestion' }),
    h('Notification', 100_000, { message: 'Claude needs your permission' }),
  ], false);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
    assert.equal(tracker.attentionCounts().waiting, 0);
  } finally {
    tracker.dispose();
  }
});

test('a wait still shows in the window opened after another one rotated the log', async () => {
  const tmux = 'ts-5a7e0001-8';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d7', h => [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 112_000, { toolName: 'AskUserQuestion' }),
    h('Notification', 100_000, { message: 'Claude needs your permission' }),
  ], true, { rotated: true });
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('late window opened between a workflow agent\'s tool call and its prompt: the agent still ends the wait', async () => {
  const tmux = 'ts-5a7e0001-9';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d8', h => [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 115_000, { toolName: 'Workflow' }),
    h('PostToolUse', 114_000, { toolName: 'Workflow' }),
    h('Stop', 110_000),
    wf(h, 'PreToolUse', 60_000, 'a8510770'),
    // The other windows have read up to here; this one reads the rest live.
    h('Notification', 57_000, { message: 'Claude needs your permission' }),
    wf(h, 'PostToolUse', 50_000, 'a8510770'),
  ], true, { readUpTo: 5 });
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('late window: a prompt is given to the agent open at that point, not one that started after it', async () => {
  const tmux = 'ts-5a7e0001-a';
  const tracker = lateWindow(tmux, '00000000-0000-4000-8000-0000000000d9', h => [
    h('UserPromptSubmit', 120_000),
    wf(h, 'PreToolUse', 100_000, 'a8510770'),
    h('Stop', 90_000),
    h('Notification', 60_000, { message: 'Claude needs your permission' }),
    wf(h, 'PreToolUse', 50_000, 'b2222222'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'One question first.');
    await settle();
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});
