import assert from 'node:assert/strict';
import test from 'node:test';
import { writeIntent, writeReplyVerdict } from '../lib/write-outcome.mjs';
import { serverDownloadTools } from '../lib/storage-policy.mjs';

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

// D71: copying a server file into the private local cache changes nothing in Loginom. Counted as a write, its first
// `running` reply left the chat with an unknown write that nothing could settle.
test('no server file tool is a write to Loginom', () => {
  assert.ok(serverDownloadTools.length >= 7);
  for (const { name } of serverDownloadTools)
    assert.deepEqual(writeIntent({ name, arguments: { operation_id: 'download' } }, { package_ref: { path: '/user/a.lgp' } },
      { owner: 'owner', knownOperation: () => false }), { effect: 'read' }, name);
});
