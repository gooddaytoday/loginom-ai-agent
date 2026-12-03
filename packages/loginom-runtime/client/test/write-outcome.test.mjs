import assert from 'node:assert/strict';
import test from 'node:test';
import { writeReplyVerdict } from '../lib/write-outcome.mjs';

test('non-step write replies distinguish no effect from committed and uncertain effects', () => {
  const reply = (status, effect_possible, cleanup_complete) => ({
    structuredContent: { outcome: { status, effect_possible, cleanup_complete } },
    isError: status !== 'SUCCEEDED',
  });
  const verdict = result => writeReplyVerdict(result, 'dock_action_run', { action_key: 'fixture.mutate' });
  assert.equal(verdict(reply('SUCCEEDED', true, true)), 'applied');
  assert.equal(verdict(reply('FAILED', false, true)), 'not_applied');
  assert.equal(verdict(reply('FAILED', true, true)), undefined);
  assert.equal(verdict(reply('FAILED', false, false)), undefined);
  assert.equal(verdict(reply('AMBIGUOUS', true, false)), undefined);
  assert.equal(writeReplyVerdict(reply('SUCCEEDED', true, true), 'dock_action_run',
    { action_key: 'package.save_checkpoint' }), undefined);
});

test('a Save without a step receipt settles only a refusal before dispatch with no effect', () => {
  const args = { action_key: 'package.save_checkpoint' };
  const reply = (effect_possible, cleanup_complete) => ({
    content: [{ type: 'text', text: JSON.stringify({ status: 'NOT_APPLIED', effect_possible, cleanup_complete }) }],
    isError: true,
  });
  assert.equal(writeReplyVerdict(reply(false, true), 'dock_action_run', args, true), 'not_applied');
  assert.equal(writeReplyVerdict(reply(false, true), 'dock_action_run', args, false), undefined);
  assert.equal(writeReplyVerdict(reply(true, true), 'dock_action_run', args, true), undefined);
  assert.equal(writeReplyVerdict(reply(false, false), 'dock_action_run', args, true), undefined);
});
