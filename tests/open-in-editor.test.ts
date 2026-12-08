import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import * as tmux from '../src/tmux';
import { openSessionInEditor } from '../src/profile-provider';

// Sidebar → Open in Editor Area (#8). VS Code's move command moves the
// panel's active tab, so the helper must run it only on this session's tab,
// and only when that tab is surely in the panel. In doubt it only shows it.

const NAME = 'tsedtest-0123abcd-7';
const LABEL = 'shop-api #7';
const MOVE = 'workbench.action.terminal.moveToEditor';

class TabInputTerminal {}
const termTab = (label: string) => ({ label, input: new TabInputTerminal() });

interface World {
  /** The session has an open tab. */
  open?: boolean;
  /** The open tab carries its tmux args (else it is matched by name only). */
  verified?: boolean;
  /** Labels of the terminal tabs in the editor area. */
  editorTabs?: string[];
  /** Another open terminal carries the same name. */
  twin?: boolean;
  /** show() makes the tab the active terminal. */
  becomesActive?: boolean;
  /** show() turns the editor's active tab into this terminal tab. */
  showActivatesEditorTab?: string;
  /** The editor's active tab, a terminal tab with this label. */
  editorActive?: string;
  /** How many times the command runs at once. */
  calls?: number;
}

interface Win {
  terminals: vscode.Terminal[];
  activeTerminal: vscode.Terminal | undefined;
  createTerminal?: unknown;
  tabGroups?: unknown;
}

async function run(w: World): Promise<{ got: vscode.Terminal | undefined; tab: vscode.Terminal; created: unknown[]; commands: string[] }> {
  const win = vscode.window as unknown as Win;
  const api = vscode as unknown as Record<string, unknown>;
  const cmds = vscode.commands as unknown as { executeCommand: unknown };
  const tm = tmux as unknown as { detectTmuxPath: unknown };
  const saved = {
    terminals: win.terminals, activeTerminal: win.activeTerminal, createTerminal: win.createTerminal,
    tabGroups: win.tabGroups, input: api.TabInputTerminal, exec: cmds.executeCommand, detect: tm.detectTmuxPath,
  };
  const group: { viewColumn: number; tabs: unknown[]; activeTab: unknown } = {
    viewColumn: 1,
    tabs: (w.editorTabs ?? []).map(termTab),
    activeTab: w.editorActive ? termTab(w.editorActive) : { label: 'app.ts', input: {} },
  };
  const other = { name: 'zsh', creationOptions: {}, show: () => undefined } as unknown as vscode.Terminal;
  const twin = { name: LABEL, creationOptions: {}, show: () => undefined } as unknown as vscode.Terminal;
  const tab = {
    name: LABEL,
    creationOptions: w.verified === false ? {} : { shellArgs: ['-f', 'tmux.conf', 'attach-session', '-t', `=${NAME}`] },
    show: () => {
      // A show deferred by the code under test can fire after this test.
      if (!live) return;
      if (w.becomesActive !== false) win.activeTerminal = tab;
      if (w.showActivatesEditorTab) group.activeTab = termTab(w.showActivatesEditorTab);
    },
  } as unknown as vscode.Terminal;
  const created: unknown[] = [];
  const commands: string[] = [];
  let live = true;
  win.terminals = [other, ...(w.twin ? [twin] : []), ...(w.open ? [tab] : [])];
  win.activeTerminal = other;
  win.createTerminal = (o: unknown) => { created.push(o); return tab; };
  win.tabGroups = { all: [group], activeTabGroup: group };
  api.TabInputTerminal = TabInputTerminal;
  cmds.executeCommand = async (id: string) => {
    commands.push(id);
    // The move: the tab now sits in the editor area.
    if (id === MOVE) group.tabs.push(termTab(LABEL));
  };
  tm.detectTmuxPath = async () => '/usr/bin/false';
  try {
    const got = await Promise.all(Array.from({ length: w.calls ?? 1 }, () => openSessionInEditor(NAME)));
    return { got: got[0], tab, created, commands };
  } finally {
    live = false;
    win.terminals = saved.terminals;
    win.activeTerminal = saved.activeTerminal;
    win.createTerminal = saved.createTerminal;
    win.tabGroups = saved.tabGroups;
    api.TabInputTerminal = saved.input;
    cmds.executeCommand = saved.exec;
    tm.detectTmuxPath = saved.detect;
  }
}

test('a session with no open tab gets a new tab made in the editor area', async () => {
  const r = await run({ open: false });
  assert.equal(r.got, r.tab);
  assert.equal(r.created.length, 1);
  assert.equal((r.created[0] as vscode.TerminalOptions).location, vscode.TerminalLocation.Editor);
  assert.deepEqual(r.commands, []);
});

test('an open tab in the panel moves to the editor area once it is the active tab', async () => {
  const r = await run({ open: true });
  assert.equal(r.got, r.tab);
  assert.equal(r.created.length, 0);
  assert.deepEqual(r.commands, [MOVE]);
});

test('it moves even while another terminal is the editor\'s active tab', async () => {
  // Showing a panel tab leaves the editor's active tab as it was.
  const r = await run({ open: true, editorTabs: ['other #2'] });
  assert.deepEqual(r.commands, [MOVE]);
});

test('an open tab already in the editor area is only shown, no other terminal moves', async () => {
  const r = await run({ open: true, editorTabs: [LABEL] });
  assert.equal(r.created.length, 0);
  assert.deepEqual(r.commands, []);
});

test('two tabs with the same name, one in the editor: in doubt, nothing moves', async () => {
  const r = await run({ open: true, twin: true, editorTabs: [LABEL] });
  assert.deepEqual(r.commands, []);
});

test('a tab matched by its name only, not proven to be this session\'s, does not move', async () => {
  const r = await run({ open: true, verified: false });
  assert.equal(r.got, r.tab);
  assert.deepEqual(r.commands, []);
});

test('a tab whose show brings up an editor tab is in the editor already: nothing moves', async () => {
  // Its editor tab's label is out of step with its name.
  const r = await run({ open: true, showActivatesEditorTab: 'shop-api #7 (old title)' });
  assert.deepEqual(r.commands, []);
});

test('two moves at once run one after the other: the second finds the tab moved', async () => {
  // Otherwise the second would move the panel's next active terminal.
  const r = await run({ open: true, calls: 2 });
  assert.deepEqual(r.commands, [MOVE]);
});

test('an editor terminal whose name only ends like this one does not stop the move', async () => {
  const r = await run({ open: true, editorTabs: [`review:${LABEL}`], editorActive: `review:${LABEL}` });
  assert.deepEqual(r.commands, [MOVE]);
});

test('nothing moves when the tab never becomes the active one', async () => {
  const r = await run({ open: true, becomesActive: false });
  assert.equal(r.got, r.tab);
  assert.deepEqual(r.commands, []);
});
