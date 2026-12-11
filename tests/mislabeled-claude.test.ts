// agent-events.log carries every agent's events. The activation backfill used
// to record each id it found there as a Claude conversation, so an agy tab got
// a 'claude' head, and restore looked for a Claude transcript that never
// existed and left an empty shell. The backfill now keeps only Claude ids, and
// activation repairs entries the old backfill already mislabeled.

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeTracker } from '../src/claude-tracker';
import { AgentRegistry } from '../src/agents/registry';
import { SessionIndex } from '../src/session-manager';

const ROOT = path.join(os.homedir(), '.terminal-sessions');
const HASH = '9c396db3';
const AGY = 'cc24ec3b-3b38-4e68-9f4b-80c6ea1287fa';
const CLAUDE = 'cf7b6128-7064-4702-a1c3-41f41e59f0b5';

test('backfill records only Claude ids from the unified log', () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  const tmux = `ts-${HASH}-475`;
  const now = Math.floor(Date.now() / 1000);
  fs.writeFileSync(path.join(ROOT, 'agent-events.log'), [
    { agent: 'claude', event: 'Stop', ts: now - 100, sessionId: CLAUDE, tmuxSession: tmux, cwd: '/tmp/a' },
    { agent: 'agy', event: 'statusline', ts: now - 10, sessionId: AGY, tmuxSession: tmux, cwd: '/tmp/b' },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');

  const recorded: string[] = [];
  const folders: string[] = [];
  let repaired = 0;
  const index = {
    dropMislabeledClaudeIds: () => { repaired++; return 0; },
    recordAgentSession: () => undefined,
    recordClaudeSession: (_h: string, _n: string, id: string) => { recorded.push(id); },
    getSessionMeta: () => undefined,
    setSessionFolderPath: (_h: string, _n: string, cwd: string) => { folders.push(cwd); },
    getAllWorkspaces: () => ({ [HASH]: { path: '/tmp', label: 'tmp', sessions: { [tmux]: { label: 'x' } } } }),
    getWorkspace: () => undefined,
    isSessionMuted: () => false,
    isSessionAlertOnDone: () => false,
    getSessionUnread: () => false,
    setSessionUnread: () => undefined,
    recordResumeFlags: () => undefined,
  };
  const ctx = { extensionPath: fs.mkdtempSync(path.join(os.homedir(), 'ts-ext-')) };
  const tracker = new ClaudeTracker(ctx as never, new AgentRegistry(), index as never);
  try {
    tracker.start();
    assert.equal(repaired, 1);
    assert.deepEqual(recorded, [CLAUDE]);
    // The newest cwd still comes from any agent: it is the folder the tab ran in.
    assert.equal(folders[0], '/tmp/b');
  } finally {
    tracker.dispose();
  }
});

test('repair drops a Claude ref that is really another agent\'s conversation', () => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  const index = new SessionIndex();
  index.recordWorkspace(HASH, '/tmp', 'tmp');
  const both = `ts-${HASH}-416`;
  const agyOnly = `ts-${HASH}-417`;
  const claudeOnly = `ts-${HASH}-418`;
  for (const n of [both, agyOnly, claudeOnly]) index.recordSession(HASH, n, 'x');

  index.recordAgentSession(HASH, both, 'claude', CLAUDE);
  index.recordAgentSession(HASH, both, 'agy', AGY);
  index.recordClaudeSession(HASH, both, AGY); // what the old backfill did
  index.recordAgentSession(HASH, agyOnly, 'agy', AGY.replace('cc', 'dd'));
  index.recordClaudeSession(HASH, agyOnly, AGY.replace('cc', 'dd'));
  index.recordClaudeSession(HASH, claudeOnly, CLAUDE.replace('cf', 'ee'));
  assert.equal(index.getLastAgent(HASH, both), 'claude');

  assert.equal(index.dropMislabeledClaudeIds(), 2);

  const a = index.getSessionMeta(HASH, both)!;
  assert.equal(index.getLastAgent(HASH, both), 'agy');
  assert.deepEqual(a.agentSessions!.map(e => [e.agent, e.id]), [['agy', AGY], ['claude', CLAUDE]]);
  assert.deepEqual(a.claudeSessionHistory, [CLAUDE]);
  assert.equal(a.lastClaudeSessionId, CLAUDE);

  const b = index.getSessionMeta(HASH, agyOnly)!;
  assert.equal(index.getLastAgent(HASH, agyOnly), 'agy');
  assert.equal(b.claudeSessionHistory, undefined);
  assert.equal(b.lastClaudeSessionId, undefined);

  const c = index.getSessionMeta(HASH, claudeOnly)!;
  assert.deepEqual(c.claudeSessionHistory, [CLAUDE.replace('cf', 'ee')]);

  assert.equal(index.dropMislabeledClaudeIds(), 0);
});
