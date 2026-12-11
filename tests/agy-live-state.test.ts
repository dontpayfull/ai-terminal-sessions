// Antigravity 1.5 runs no hooks from its settings.json; the only live signal
// it sends is the statusLine ping with `agent_state`. Its transcript gets a
// step only once the step is complete, so during a long reply the file sits
// untouched for minutes. The row must follow the pings, not the file age.
// Shapes below are from a real session (agy 1.5.15).

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeTracker } from '../src/claude-tracker';
import { AgentRegistry } from '../src/agents/registry';

const ROOT = path.join(os.homedir(), '.terminal-sessions');
const LOG = path.join(ROOT, 'agent-events.log');
const CONV = 'f0dff536-7dc8-4c34-b532-8c43d440c9dc';
const TP = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', CONV,
  '.system_generated', 'logs', 'transcript.jsonl');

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

function setup(tmux: string, lines: string[], transcript: object[], transcriptAgeMs: number) {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(TP), { recursive: true });
  fs.writeFileSync(TP, transcript.map(r => JSON.stringify(r)).join('\n') + '\n');
  const old = new Date(Date.now() - transcriptAgeMs);
  fs.utimesSync(TP, old, old);
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(LOG, lines.join('\n') + '\n');
  const unread: string[] = [];
  const ctx = { extensionPath: fs.mkdtempSync(path.join(os.homedir(), 'ts-ext-')) };
  const tracker = new ClaudeTracker(ctx as never, new AgentRegistry(), fakeIndex(unread) as never);
  return { tracker, unread };
}

const now = Date.now();
const iso = (ms: number): string => new Date(now - ms).toISOString();
const sec = (ms: number): number => Math.floor((now - ms) / 1000);
const ping = (tmux: string, state: string, ms: number, conv = CONV): string => JSON.stringify({
  agent: 'agy', event: 'statusline', ts: sec(ms), sessionId: conv, tmuxSession: tmux,
  cwd: '/tmp', transcriptPath: '', toolName: '', toolInput: '', message: '', agentState: state,
});
const previousTurn = [
  { step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(900_000),
    content: '<USER_REQUEST>\nfirst question\n</USER_REQUEST>' },
  { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(890_000),
    content: 'First answer.' },
];

test('agy: a reply still being written stays working though the transcript is old', async () => {
  const tmux = 'ts-9c396db3-951';
  // The new prompt is not in the transcript yet; the file is 2 minutes old.
  const { tracker } = setup(tmux, [
    ping(tmux, 'authenticating', 1_000_000, ''),
    ping(tmux, 'idle', 999_000, ''),
    ping(tmux, 'working', 900_000),
    ping(tmux, 'idle', 880_000),
    ping(tmux, 'working', 120_000),
  ], previousTurn, 120_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'First answer.');
    assert.equal(tracker.getSnapshot(tmux)?.state, 'working');
  } finally {
    tracker.dispose();
  }
});

test('agy: ten minutes without a ping while working is still working', async () => {
  const tmux = 'ts-9c396db3-952';
  const { tracker } = setup(tmux, [
    ping(tmux, 'working', 700_000),
    ping(tmux, 'tool_use', 690_000),
    ping(tmux, 'working', 650_000),
  ], previousTurn, 640_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'First answer.');
    assert.equal(tracker.getSnapshot(tmux)?.state, 'working');
  } finally {
    tracker.dispose();
  }
});

test('agy: working then idle is a finished turn', async () => {
  const tmux = 'ts-9c396db3-953';
  const { tracker, unread } = setup(tmux, [
    ping(tmux, 'idle', 400_000),
    ping(tmux, 'working', 90_000),
  ], previousTurn, 90_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.state === 'working');
    fs.appendFileSync(TP, JSON.stringify({ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT',
      status: 'DONE', created_at: iso(90_000), content: '<USER_REQUEST>\nsecond\n</USER_REQUEST>' }) + '\n'
      + JSON.stringify({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE',
        created_at: iso(90_000), content: 'Second answer.' }) + '\n');
    fs.appendFileSync(LOG, ping(tmux, 'idle', 0) + '\n');
    await until(() => tracker.getSnapshot(tmux)?.state === 'idle');
    const snap = tracker.getSnapshot(tmux);
    assert.ok(snap?.lastStopAt && Date.now() - snap.lastStopAt.getTime() < 5_000,
      'the finish is stamped when agy went idle, not when the reply started');
    assert.deepEqual(unread, [tmux]);
  } finally {
    tracker.dispose();
  }
});

test('agy: the idle after a launch is not a finished turn', async () => {
  const tmux = 'ts-9c396db3-954';
  // An earlier run died mid-turn; agy is started again.
  const { tracker, unread } = setup(tmux, [ping(tmux, 'working', 300_000)], previousTurn, 300_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.state === 'working');
    fs.appendFileSync(LOG, ping(tmux, 'authenticating', 1_000, '') + '\n' + ping(tmux, 'idle', 0, '') + '\n');
    await until(() => tracker.getSnapshot(tmux)?.state === 'idle');
    assert.equal(tracker.getSnapshot(tmux)?.lastStopAt, undefined);
    assert.deepEqual(unread, []);
  } finally {
    tracker.dispose();
  }
});

test('agy: a working ping from a run that died long ago does not spin forever', async () => {
  const tmux = 'ts-9c396db3-955';
  const { tracker } = setup(tmux, [ping(tmux, 'working', 40 * 60_000)], previousTurn, 40 * 60_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'First answer.');
    const snap = tracker.getSnapshot(tmux);
    assert.equal(snap?.state, 'idle');
  } finally {
    tracker.dispose();
  }
});

test('agy: a conversation moved to another tab leaves the old row reset', async () => {
  const oldTab = 'ts-9c396db3-956';
  const newTab = 'ts-9c396db3-957';
  const { tracker } = setup(oldTab, [
    ping(oldTab, 'working', 60_000),
    // The same conversation is resumed in another tab.
    ping(newTab, 'authenticating', 20_000, ''),
    ping(newTab, 'working', 10_000),
  ], previousTurn, 10_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(newTab)?.state === 'working');
    assert.equal(tracker.getSnapshot(oldTab)?.state, 'none');
  } finally {
    tracker.dispose();
  }
});

test('agy: a state that names a wait for the user shows waiting', async () => {
  const tmux = 'ts-9c396db3-958';
  const { tracker } = setup(tmux, [
    ping(tmux, 'working', 60_000),
    ping(tmux, 'waiting_for_approval', 30_000),
  ], previousTurn, 60_000);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'First answer.');
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});
