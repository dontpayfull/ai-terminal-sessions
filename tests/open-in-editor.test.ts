import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as tmux from '../src/tmux';
import { openSessionInEditor } from '../src/profile-provider';

// Sidebar → Open in Editor Area (#8). VS Code's move command moves the
// panel's active tab, so the helper must run it only on this session's tab,
// and only when that tab is not in the editor area already.

const NAME = 'tsedtest-0123abcd-7';
const MOVE = 'workbench.action.terminal.moveToEditor';

class TabInputTerminal {}

interface Win {
  terminals: vscode.Terminal[];
  activeTerminal: vscode.Terminal | undefined;
  createTerminal?: unknown;
  tabGroups?: unknown;
}

async function withWorld(
  opts: { open: boolean; inEditor: boolean; becomesActive: boolean },
  check: (r: { got: vscode.Terminal | undefined; tab: vscode.Terminal; created: unknown[]; commands: string[] }) => void,
): Promise<void> {
  const win = vscode.window as unknown as Win;
  const api = vscode as unknown as Record<string, unknown>;
  const cmds = vscode.commands as unknown as { executeCommand: unknown };
  const saved = {
    terminals: win.terminals, activeTerminal: win.activeTerminal, createTerminal: win.createTerminal,
    tabGroups: win.tabGroups, input: api.TabInputTerminal, exec: cmds.executeCommand,
  };
  const other = { name: 'zsh', creationOptions: {}, show: () => undefined } as unknown as vscode.Terminal;
  const tab = {
    name: 'shop-api #7',
    creationOptions: { shellArgs: ['-f', 'tmux.conf', 'new-session', '-A', '-s', NAME] },
    show: () => { if (opts.becomesActive) win.activeTerminal = tab; },
  } as unknown as vscode.Terminal;
  const created: unknown[] = [];
  const commands: string[] = [];
  win.terminals = opts.open ? [other, tab] : [other];
  win.activeTerminal = other;
  win.createTerminal = (o: unknown) => { created.push(o); return tab; };
  api.TabInputTerminal = TabInputTerminal;
  win.tabGroups = {
    all: [{ tabs: opts.inEditor ? [{ label: tab.name, input: new TabInputTerminal() }] : [] }],
  };
  cmds.executeCommand = async (id: string) => { commands.push(id); };
  try {
    const got = await openSessionInEditor(NAME);
    check({ got, tab, created, commands });
  } finally {
    win.terminals = saved.terminals;
    win.activeTerminal = saved.activeTerminal;
    win.createTerminal = saved.createTerminal;
    win.tabGroups = saved.tabGroups;
    api.TabInputTerminal = saved.input;
    cmds.executeCommand = saved.exec;
  }
}

test('a session with no open tab gets a new tab made in the editor area', async (t) => {
  if (!(await tmux.detectTmuxPath(''))) { t.skip('tmux not installed'); return; }
  await withWorld({ open: false, inEditor: false, becomesActive: true }, ({ got, tab, created, commands }) => {
    assert.equal(got, tab);
    assert.equal(created.length, 1);
    assert.equal((created[0] as vscode.TerminalOptions).location, vscode.TerminalLocation.Editor);
    assert.deepEqual(commands, []);
  });
});

test('an open tab in the panel moves to the editor area once it is the active tab', async () => {
  await withWorld({ open: true, inEditor: false, becomesActive: true }, ({ got, tab, created, commands }) => {
    assert.equal(got, tab);
    assert.equal(created.length, 0);
    assert.deepEqual(commands, [MOVE]);
  });
});

test('an open tab already in the editor area is only shown, no other terminal moves', async () => {
  await withWorld({ open: true, inEditor: true, becomesActive: true }, ({ got, tab, created, commands }) => {
    assert.equal(got, tab);
    assert.equal(created.length, 0);
    assert.deepEqual(commands, []);
  });
});

test('nothing moves when the tab never becomes the active one', async () => {
  await withWorld({ open: true, inEditor: false, becomesActive: false }, ({ got, tab, commands }) => {
    assert.equal(got, tab);
    assert.deepEqual(commands, []);
  });
});
