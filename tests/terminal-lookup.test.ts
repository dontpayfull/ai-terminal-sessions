import { test, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { hashPath, sessionName } from '../src/workspace-id';
import { SessionIndex } from '../src/session-manager';
import { findTerminalForSession, setTerminalLookupIndex } from '../src/profile-provider';

// Two projects, both with a "#1" session: the case where a lookup by tab id
// alone hands back the wrong project's tab.
const shopHash = hashPath('/w/shop-api');
const docsHash = hashPath('/w/docs-site');
const shop1 = sessionName('ts', shopHash, 1);
const docs1 = sessionName('ts', docsHash, 1);

/** A tab as the extension opens it: tmux attach args carry the session name. */
function argsTab(name: string, session: string): vscode.Terminal {
  return { name, creationOptions: { shellArgs: ['attach-session', '-t', `=${session}`] } } as unknown as vscode.Terminal;
}
/** A tab restored by a window reload: VS Code dropped the shellArgs. */
function restoredTab(name: string): vscode.Terminal {
  return { name, creationOptions: {} } as unknown as vscode.Terminal;
}

function setTabs(tabs: vscode.Terminal[]): void {
  (vscode.window as unknown as { terminals: vscode.Terminal[] }).terminals = tabs;
}

let index: SessionIndex;
beforeEach(() => {
  index = new SessionIndex();
  index.recordWorkspace(shopHash, '/w/shop-api', 'shop-api');
  index.recordWorkspace(docsHash, '/w/docs-site', 'docs-site');
  index.recordSession(shopHash, shop1);
  index.recordSession(docsHash, docs1);
  setTerminalLookupIndex(index);
});

test('a tab attached to another project\'s #1 is not this session\'s tab', () => {
  const tab = argsTab('shop-api#1', shop1);
  setTabs([tab]);
  assert.equal(findTerminalForSession(docs1), undefined);
  assert.equal(findTerminalForSession(shop1), tab);
});

test('a reload-restored tab is matched by its label, not by the #<id> alone', () => {
  const tab = restoredTab('shop-api#1');
  setTabs([tab]);
  assert.equal(findTerminalForSession(docs1), undefined);
  assert.equal(findTerminalForSession(shop1), tab);
});

test('a restored tab whose #<id> only one session has is still found', () => {
  const tab = restoredTab('renamed by hand #1');
  const lone = sessionName('ts', hashPath('/w/lone'), 7);
  index.recordWorkspace(hashPath('/w/lone'), '/w/lone', 'lone');
  index.recordSession(hashPath('/w/lone'), lone);
  const tab7 = restoredTab('renamed by hand #7');
  setTabs([tab, tab7]);
  assert.equal(findTerminalForSession(lone), tab7);
});

test('the right tab wins when both projects\' #1 are open here', () => {
  const shopTab = argsTab('shop-api#1', shop1);
  const docsTab = restoredTab('docs-site#1');
  setTabs([shopTab, docsTab]);
  assert.equal(findTerminalForSession(docs1), docsTab);
  assert.equal(findTerminalForSession(shop1), shopTab);
});

test('two projects with the same folder name: each finds its own restored tab', () => {
  const aHash = hashPath('/x/app');
  const bHash = hashPath('/y/app');
  const a1 = sessionName('ts', aHash, 1);
  const b1 = sessionName('ts', bHash, 1);
  index.recordWorkspace(aHash, '/x/app', 'app');
  index.recordWorkspace(bHash, '/y/app', 'app');
  index.recordSession(aHash, a1);
  index.recordSession(bHash, b1);
  const tab = restoredTab('app#1');
  setTabs([tab]);
  assert.equal(findTerminalForSession(a1), tab);
  assert.equal(findTerminalForSession(b1), tab);
});
