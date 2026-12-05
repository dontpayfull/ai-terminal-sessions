import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { hashPath } from '../src/workspace-id';
import { scopeSessions, nameInScope } from '../src/sidebar/workspace-scope';
import type { SessionInfo } from '../src/types';

function session(wsPath: string, tabId: number): SessionInfo {
  const hash = hashPath(wsPath);
  return {
    name: `ts-${hash}-${tabId}`,
    workspaceHash: hash,
    workspacePath: wsPath,
    workspaceLabel: wsPath.split('/').pop()!,
    tabId,
    createdAt: new Date(0),
    lastAttached: new Date(0),
    attached: false,
  };
}

const names = (list: SessionInfo[]): string[] => list.map(s => s.name).sort();

test('scopeSessions keeps every session of this window\'s folders and hides the rest', () => {
  const a1 = session('/w/a', 1);
  const a2 = session('/w/a', 2);
  const b1 = session('/w/b', 1);
  const r = scopeSessions([a1, a2, b1], ['/w/a'], new Set());
  assert.deepEqual(names(r.shown), names([a1, a2]));
  assert.deepEqual(names(r.hidden), names([b1]));
  assert.equal(r.attachedOnly.size, 0);
});

test('scopeSessions lists every root of a multi-root window', () => {
  const a1 = session('/w/a', 1);
  const lib1 = session('/w/lib', 1);
  const b1 = session('/w/b', 1);
  const r = scopeSessions([a1, lib1, b1], ['/w/a', '/w/lib'], new Set());
  assert.deepEqual(names(r.shown), names([a1, lib1]));
  assert.deepEqual(names(r.hidden), names([b1]));
});

test('an attached session of another project shows alone, not its whole project', () => {
  const a1 = session('/w/a', 1);
  const b1 = session('/w/b', 1);
  const b2 = session('/w/b', 2);
  const r = scopeSessions([a1, b1, b2], ['/w/a'], new Set([b2.name]));
  assert.deepEqual(names(r.shown), names([a1, b2]));
  assert.deepEqual(names(r.hidden), names([b1]));
  assert.deepEqual([...r.attachedOnly.get(b2.workspaceHash)!], [b2.name]);
  assert.equal(r.attachedOnly.has(a1.workspaceHash), false);
});

test('two projects sharing a tab id: only the verified name counts', () => {
  // Both projects have a "#1" session; this window is attached to b's.
  const a1 = session('/w/a', 1);
  const b1 = session('/w/b', 1);
  const c1 = session('/w/c', 1);
  const r = scopeSessions([a1, b1, c1], ['/w/a'], new Set([b1.name]));
  assert.deepEqual(names(r.shown), names([a1, b1]));
  assert.deepEqual(names(r.hidden), names([c1]));
});

test('an attached session of this window\'s own project does not narrow it', () => {
  const a1 = session('/w/a', 1);
  const a2 = session('/w/a', 2);
  const r = scopeSessions([a1, a2], ['/w/a'], new Set([a1.name]));
  assert.deepEqual(names(r.shown), names([a1, a2]));
  assert.equal(r.attachedOnly.size, 0);
});

test('a window opened on a parent folder does not claim a project beneath it', () => {
  const parent = session('/w', 1);
  const child = session('/w/a', 1);
  const r = scopeSessions([parent, child], ['/w'], new Set());
  assert.deepEqual(names(r.shown), names([parent]));
  assert.deepEqual(names(r.hidden), names([child]));
});

test('nameInScope applies the same rule to a bare tmux session name (view badge)', () => {
  const paths = new Map([[hashPath('/w/a'), '/w/a'], [hashPath('/w/b'), '/w/b']]);
  const pathOf = (h: string): string => paths.get(h) ?? '';
  const a1 = session('/w/a', 1).name;
  const b1 = session('/w/b', 1).name;
  const b2 = session('/w/b', 2).name;
  assert.equal(nameInScope(a1, 'ts', ['/w/a'], new Set(), pathOf), true);
  assert.equal(nameInScope(b1, 'ts', ['/w/a'], new Set(), pathOf), false);
  // Attached here: counts, its project's other sessions do not.
  assert.equal(nameInScope(b1, 'ts', ['/w/a'], new Set([b1]), pathOf), true);
  assert.equal(nameInScope(b2, 'ts', ['/w/a'], new Set([b1]), pathOf), false);
  // Not one of ours (other prefix, plain name).
  assert.equal(nameInScope('scratch', 'ts', ['/w/a'], new Set(), pathOf), false);
});
