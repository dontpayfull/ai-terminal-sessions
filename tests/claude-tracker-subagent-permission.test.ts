// A workflow (or background) agent that needs a permission makes Claude Code
// send "Claude needs your permission" with no agentId, after the lead has
// already stopped. The row waits on that prompt only until that agent goes on
// with its tools; the agent's own events never reach the row otherwise, so
// without this the row stayed "waiting" (green) for the whole workflow.
// Sequence from a real session (Claude Code 2.1.330).

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeTracker } from '../src/claude-tracker';
import { AgentRegistry } from '../src/agents/registry';

const ROOT = path.join(os.homedir(), '.terminal-sessions');
const LOG = path.join(ROOT, 'agent-events.log');

function fakeIndex() {
  return {
    recordAgentSession: () => undefined,
    dropMislabeledClaudeIds: () => 0,
    recordClaudeSession: () => undefined,
    getSessionMeta: () => ({ folderPath: '/tmp' }),
    setSessionFolderPath: () => undefined,
    getAllWorkspaces: () => ({}),
    getWorkspace: () => undefined,
    isSessionMuted: () => true,
    isSessionAlertOnDone: () => false,
    getSessionUnread: () => false,
    setSessionUnread: () => undefined,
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

const now = Date.now();
const iso = (ms: number): string => new Date(now - ms).toISOString();
const sec = (ms: number): number => Math.floor((now - ms) / 1000);

function run(tmux: string, session: string, events: string[]) {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const transcript = path.join(os.homedir(), `${session}.jsonl`);
  fs.writeFileSync(transcript, [
    { type: 'user', message: { role: 'user', content: 'Run the review workflow' }, uuid: 'u-1', timestamp: iso(120_000) },
    {
      type: 'assistant', uuid: 'a-1', timestamp: iso(110_000),
      message: { id: 'msg-1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Workflow started.' }] },
    },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(LOG, events.join('\n') + '\n');
  const ctx = { extensionPath: fs.mkdtempSync(path.join(os.homedir(), 'ts-ext-')) };
  const tracker = new ClaudeTracker(ctx as never, new AgentRegistry(), fakeIndex() as never);
  return { tracker, transcript };
}

function hooks(tmux: string, session: string, transcript: string) {
  return (event: string, ms: number, extra: Record<string, unknown> = {}): string => JSON.stringify({
    agent: 'claude', event, ts: sec(ms), sessionId: session, tmuxSession: tmux, cwd: '/tmp',
    transcriptPath: transcript, toolName: '', toolInput: '', message: '', ...extra,
  });
}

test('a workflow agent permission prompt clears once that agent goes on', async () => {
  const tmux = 'ts-9c396db3-961';
  const session = '00000000-0000-4000-8000-0000000000c1';
  const tp = path.join(os.homedir(), `${session}.jsonl`);
  const h = hooks(tmux, session, tp);
  const wf = (event: string, ms: number, id: string) => h(event, ms, { toolName: 'Bash', agentId: id, agentType: 'workflow-subagent' });
  const { tracker } = run(tmux, session, [
    h('UserPromptSubmit', 120_000),
    h('PreToolUse', 115_000, { toolName: 'Workflow' }),
    h('PostToolUse', 114_000, { toolName: 'Workflow' }),
    h('Stop', 110_000),
    wf('PreToolUse', 64_000, 'a9a5bc06'),
    wf('PreToolUse', 60_000, 'a8510770'),
    h('Notification', 57_000, { message: 'Claude needs your permission' }),
    wf('PostToolUse', 57_000, 'a8510770'),
    wf('PostToolUse', 10_000, 'a9a5bc06'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'Workflow started.');
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('the lead own permission prompt still waits while a workflow agent works', async () => {
  const tmux = 'ts-9c396db3-962';
  const session = '00000000-0000-4000-8000-0000000000c2';
  const tp = path.join(os.homedir(), `${session}.jsonl`);
  const h = hooks(tmux, session, tp);
  const wf = (event: string, ms: number, id: string) => h(event, ms, { toolName: 'Bash', agentId: id, agentType: 'workflow-subagent' });
  const { tracker } = run(tmux, session, [
    h('UserPromptSubmit', 120_000),
    wf('PreToolUse', 70_000, 'a8510770'),
    wf('PostToolUse', 69_000, 'a8510770'),
    h('PreToolUse', 60_000, { toolName: 'Bash' }),
    h('Notification', 58_000, { message: 'Claude needs your permission to use Bash' }),
    wf('PreToolUse', 40_000, 'a8510770'),
    wf('PostToolUse', 39_000, 'a8510770'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'Workflow started.');
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

test('another agent ending does not forget which agent the prompt is waiting on', async () => {
  const tmux = 'ts-9c396db3-963';
  const session = '00000000-0000-4000-8000-0000000000c3';
  const tp = path.join(os.homedir(), `${session}.jsonl`);
  const h = hooks(tmux, session, tp);
  const wf = (event: string, ms: number, id: string) => h(event, ms, { toolName: 'Bash', agentId: id, agentType: 'workflow-subagent' });
  const { tracker } = run(tmux, session, [
    h('UserPromptSubmit', 120_000),
    h('Stop', 110_000),
    wf('PreToolUse', 60_000, 'a8510770'),
    wf('SessionEnd', 59_000, 'b1111111'),
    h('Notification', 57_000, { message: 'Claude needs your permission' }),
    wf('PostToolUse', 50_000, 'a8510770'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'Workflow started.');
    assert.notEqual(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});

// Known limit: the prompt names no agent, so it goes to the newest open tool
// call. A lead call newer than the blocked agent's keeps the row waiting until
// the lead goes on: the safe side (a prompt is never hidden while it is open).
test('known limit: a lead tool newer than the blocked agent keeps the row waiting', async () => {
  const tmux = 'ts-9c396db3-964';
  const session = '00000000-0000-4000-8000-0000000000c4';
  const tp = path.join(os.homedir(), `${session}.jsonl`);
  const h = hooks(tmux, session, tp);
  const wf = (event: string, ms: number, id: string) => h(event, ms, { toolName: 'Bash', agentId: id, agentType: 'workflow-subagent' });
  const { tracker } = run(tmux, session, [
    h('UserPromptSubmit', 120_000),
    wf('PreToolUse', 70_000, 'a8510770'),
    h('PreToolUse', 65_000, { toolName: 'Read' }),
    h('Notification', 60_000, { message: 'Claude needs your permission' }),
    wf('PostToolUse', 50_000, 'a8510770'),
  ]);
  tracker.start();
  try {
    await until(() => tracker.getSnapshot(tmux)?.lastAssistantMessage === 'Workflow started.');
    assert.equal(tracker.getSnapshot(tmux)?.state, 'waiting');
  } finally {
    tracker.dispose();
  }
});
