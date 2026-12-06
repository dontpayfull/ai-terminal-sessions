import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'os';
import { spawn } from 'child_process';
import * as vscode from 'vscode';
import * as tmux from '../src/tmux';
import { SessionIndex } from '../src/session-manager';
import { hashPath, sessionName } from '../src/workspace-id';
import { openTerminalForSession } from '../src/profile-provider';
import { settings } from './helpers/setup';

test('parkSession keeps the session on a placeholder and unparkSession brings a shell back', async (t) => {
  const tmuxPath = await tmux.detectTmuxPath('');
  if (!tmuxPath) { t.skip('tmux not installed'); return; }
  const name = `ts-parktest-${process.pid}`;
  await tmux.createDetachedSession(tmuxPath, name, os.tmpdir());
  try {
    assert.equal(await tmux.isParked(tmuxPath, name), false);
    await tmux.parkSession(tmuxPath, name, 'My Session');
    assert.equal(await tmux.hasSession(tmuxPath, name), true);
    assert.equal(await tmux.isParked(tmuxPath, name), true);
    await tmux.unparkSession(tmuxPath, name, os.tmpdir());
    assert.equal(await tmux.isParked(tmuxPath, name), false);
    assert.equal(await tmux.hasSession(tmuxPath, name), true);
  } finally {
    await tmux.killSession(tmuxPath, name);
  }
});

test('Start on a kept tab whose placeholder is gone brings that tab up, no second tab', async (t) => {
  const tmuxPath = await tmux.detectTmuxPath('');
  if (!tmuxPath) { t.skip('tmux not installed'); return; }
  // The tmux server died and the kept tab, restored at startup, made the
  // session again with its own `new-session -A`: a plain shell, no placeholder.
  const wsPath = `/tmp/ts-parktest-ws-${process.pid}`;
  const hash = hashPath(wsPath);
  // Its own prefix: the running extension does not list this session.
  settings.set('terminalSessions.sessionPrefix', 'tsparktest');
  const name = sessionName('tsparktest', hash, 7);
  await tmux.createDetachedSession(tmuxPath, name, os.tmpdir());
  // The kept tab's tmux client (a control-mode client counts as attached).
  const client = spawn(tmuxPath, ['-C', 'attach-session', '-t', `=${name}`], { stdio: ['pipe', 'ignore', 'ignore'] });
  for (let i = 0; i < 50; i++) {
    // eslint-disable-next-line no-await-in-loop
    if ((await tmux.listSessions(tmuxPath, 'tsparktest')).some(r => r.name === name && r.attached)) break;
    // eslint-disable-next-line no-await-in-loop
    await new Promise(r => setTimeout(r, 50));
  }
  const index = new SessionIndex();
  index.recordWorkspace(hash, wsPath, 'shop-api');
  index.recordSession(hash, name);
  index.setSessionParked(hash, name, true);
  // Start clears the stopped flag before it opens the terminal.
  index.setSessionStopped(hash, name, false);
  let shown = 0;
  const kept = {
    name: '⏸ shop-api #7',
    creationOptions: { shellArgs: ['-f', 'tmux.conf', 'new-session', '-A', '-s', name] },
    show: () => { shown++; },
  } as unknown as vscode.Terminal;
  const win = vscode.window as unknown as { terminals: vscode.Terminal[]; createTerminal?: unknown };
  const before = { terminals: win.terminals, createTerminal: win.createTerminal };
  let created = 0;
  win.terminals = [kept];
  win.createTerminal = () => { created++; return kept; };
  try {
    const got = await openTerminalForSession(name, os.tmpdir(), index, true);
    assert.equal(got, kept);
    assert.equal(created, 0);
    assert.ok(shown > 0);
    assert.equal(index.getSessionMeta(hash, name)?.parked, undefined);
  } finally {
    win.terminals = before.terminals;
    win.createTerminal = before.createTerminal;
    settings.delete('terminalSessions.sessionPrefix');
    client.kill();
    await tmux.killSession(tmuxPath, name);
  }
});

test('a session made again with no client attached still gets the new tab it asked for', async (t) => {
  const tmuxPath = await tmux.detectTmuxPath('');
  if (!tmuxPath) { t.skip('tmux not installed'); return; }
  // A kill-and-recreate: the old tab may still be listed while it closes.
  const wsPath = `/tmp/ts-parktest-ws2-${process.pid}`;
  const hash = hashPath(wsPath);
  settings.set('terminalSessions.sessionPrefix', 'tsparktest');
  const name = sessionName('tsparktest', hash, 8);
  await tmux.createDetachedSession(tmuxPath, name, os.tmpdir());
  const index = new SessionIndex();
  index.recordWorkspace(hash, wsPath, 'shop-api');
  index.recordSession(hash, name);
  index.setSessionParked(hash, name, true);
  index.setSessionStopped(hash, name, false);
  const closing = {
    name: '⏸ shop-api #8',
    creationOptions: { shellArgs: ['attach-session', '-t', `=${name}`] },
    show: () => undefined,
  } as unknown as vscode.Terminal;
  const fresh = { name: 'shop-api #8', show: () => undefined } as unknown as vscode.Terminal;
  const win = vscode.window as unknown as { terminals: vscode.Terminal[]; createTerminal?: unknown };
  const before = { terminals: win.terminals, createTerminal: win.createTerminal };
  win.terminals = [closing];
  win.createTerminal = () => fresh;
  try {
    assert.equal(await openTerminalForSession(name, os.tmpdir(), index, true), fresh);
  } finally {
    win.terminals = before.terminals;
    win.createTerminal = before.createTerminal;
    settings.delete('terminalSessions.sessionPrefix');
    await tmux.killSession(tmuxPath, name);
  }
});
