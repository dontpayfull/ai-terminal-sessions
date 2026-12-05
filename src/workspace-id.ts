import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import type { SessionInfo } from './types';

export function hashPath(p: string): string {
  return crypto.createHash('sha256').update(p).digest('hex').slice(0, 8);
}

export interface CurrentWorkspace {
  path: string;
  hash: string;
  label: string;
}

export function currentWorkspace(): CurrentWorkspace | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return undefined;
  const first = folders[0];
  const p = first.uri.fsPath;
  return {
    path: p,
    hash: hashPath(p),
    label: first.name || path.basename(p),
  };
}

/** Paths of every folder open in this window (all roots of a multi-root
 *  workspace, not just the first one `currentWorkspace` keys sessions by). */
export function windowFolderPaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath).filter(p => p !== '');
}

/** True when a sidebar workspace belongs to this window: its index hash, or
 *  its recorded path, is one of the window's folders. Containment is NOT
 *  enough: a window opened on a parent folder would otherwise claim every
 *  project another window has open beneath it. */
export function belongsToWindow(
  ws: Pick<SessionInfo, 'workspaceHash' | 'workspacePath'>,
  folders: readonly string[],
): boolean {
  if (folders.some(f => hashPath(f) === ws.workspaceHash)) return true;
  const p = ws.workspacePath;
  return !!p && folders.some(f => path.resolve(f) === path.resolve(p));
}

export function sessionName(prefix: string, hash: string, tabId: number): string {
  return `${prefix}-${hash}-${tabId}`;
}

export function parseSessionName(name: string, prefix: string): { hash: string; tabId: number } | undefined {
  // Escape regex metacharacters in the user-configurable prefix. Unescaped, a
  // value like "dev+" or "c++" either never matches (sessions orphaned from their
  // workspace: broken sidebar/MRU/restore) or throws on every terminal focus
  // ("(" → invalid RegExp). The literal prefix is still used verbatim elsewhere
  // (sessionName/tmux -s), so only the pattern needs escaping.
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc}-([0-9a-f]{6,16})-(\\d+)$`);
  const m = name.match(re);
  if (!m) return undefined;
  return { hash: m[1], tabId: parseInt(m[2], 10) };
}
