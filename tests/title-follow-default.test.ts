import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { getConfig, setFollowTitleDefault } from '../src/config';
import { settleFollowTitleDefault } from '../src/title-follow-default';

function fakeCtx(state: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(state));
  return {
    globalState: {
      get: <T>(k: string): T | undefined => m.get(k) as T | undefined,
      update: async (k: string, v: unknown) => { m.set(k, v); },
    },
    state: m,
  };
}

test('a new install takes the default: Follow Conversation Title on, nothing to ask', () => {
  const ctx = fakeCtx();
  settleFollowTitleDefault(ctx as never, false);
  assert.equal(ctx.state.get('followTitle.defaultOnOffer'), 'done');
  assert.equal(getConfig().followConversationTitle, true);
});

test('an earlier user keeps it off until they choose, and is asked', () => {
  const ctx = fakeCtx();
  settleFollowTitleDefault(ctx as never, true);
  assert.equal(ctx.state.get('followTitle.defaultOnOffer'), 'pending');
  assert.equal(getConfig().followConversationTitle, false);
  // The next start, still not chosen: still off.
  setFollowTitleDefault(undefined);
  settleFollowTitleDefault(ctx as never, true);
  assert.equal(getConfig().followConversationTitle, false);
  setFollowTitleDefault(undefined);
});

test('once answered, the default no longer applies an override', () => {
  const ctx = fakeCtx({ 'followTitle.defaultOnOffer': 'done' });
  settleFollowTitleDefault(ctx as never, true);
  assert.equal(getConfig().followConversationTitle, true);
});
