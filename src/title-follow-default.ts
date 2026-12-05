import * as vscode from 'vscode';
import { setFollowTitleDefault } from './config';

// Follow Conversation Title is on by default since 0.45.0. Someone who had the
// extension before keeps their tabs as they were: the option stays off for
// them until they choose, and a message asks at each start until they do.
// A new install takes the default and is not asked.

/** 'pending': an earlier user who has not chosen yet. 'done': nothing to ask. */
const OFFER_KEY = 'followTitle.defaultOnOffer';
/** Set while a window shows the message: windows starting at the same time
 *  do not stack the same question. Cleared once it is answered or closed, so
 *  the next start asks again; a window that died with it open blocks others
 *  for a minute at most. */
const SHOWING_AT_KEY = 'followTitle.defaultOnOfferShowingAt';
const SHOWING_MS = 60_000;

const TURN_ON = 'Turn On';
const KEEP_OFF = 'Keep Off';

/** The user's own choice for the whole profile. A workspace value is that
 *  workspace's: it wins in its windows (getConfig) but settles nothing for
 *  the others. */
function userChoice(): boolean | undefined {
  return vscode.workspace.getConfiguration('terminalSessions').inspect<boolean>('followConversationTitle')?.globalValue;
}

/**
 * Decide, before anything reads the option, whether this user runs on the new
 * default. Synchronous on purpose: the title follower starts right after, and
 * must not rename a single tab of a user who has not chosen.
 */
export function settleFollowTitleDefault(ctx: vscode.ExtensionContext, hadSessions: boolean): void {
  let state = ctx.globalState.get<string>(OFFER_KEY);
  if (state === undefined) {
    // A value the user set (on or off) is their choice already; no sessions
    // yet means a new install, which takes the default.
    state = userChoice() !== undefined || !hadSessions ? 'done' : 'pending';
    void ctx.globalState.update(OFFER_KEY, state);
  }
  setFollowTitleDefault(state === 'pending' ? false : undefined);
}

/** The startup message for a user still choosing. Closing it without a
 *  choice leaves the option off and asks again at the next start. */
export async function maybeOfferFollowTitle(ctx: vscode.ExtensionContext): Promise<void> {
  if (ctx.globalState.get<string>(OFFER_KEY) !== 'pending') return;
  // Turned on or off from the menu or Settings meanwhile: that is the choice.
  if (userChoice() !== undefined) { await done(ctx); return; }
  if (Date.now() - (ctx.globalState.get<number>(SHOWING_AT_KEY) ?? 0) < SHOWING_MS) return;
  await ctx.globalState.update(SHOWING_AT_KEY, Date.now());
  let choice: string | undefined;
  try {
    choice = await vscode.window.showInformationMessage(
      'Show the conversation title on session tabs? With Follow Conversation Title, each '
      + 'session\'s terminal tab and sidebar row show the title of the conversation running '
      + 'in it (Claude, Codex, Grok, Antigravity, OpenCode) instead of the project name and '
      + '#number. Sessions you named keep their name. It is on for new installs; yours '
      + 'stays off until you choose. You can change it later in the Sessions view\'s ⋯ menu.',
      TURN_ON, KEEP_OFF,
    );
  } finally {
    await ctx.globalState.update(SHOWING_AT_KEY, undefined);
  }
  if (choice === undefined) return;
  if (userChoice() !== undefined) { await done(ctx); return; }
  await vscode.workspace.getConfiguration('terminalSessions')
    .update('followConversationTitle', choice === TURN_ON, vscode.ConfigurationTarget.Global);
  await done(ctx);
}

async function done(ctx: vscode.ExtensionContext): Promise<void> {
  await ctx.globalState.update(OFFER_KEY, 'done');
  setFollowTitleDefault(undefined);
}
