import test from 'node:test';
import assert from 'node:assert/strict';
import { packageReadOnlyAdvice } from '../lib/workspace.mjs';
import { actionReply } from '../lib/action-reply.mjs';
import { boundedUserToolReply } from '../lib/user-response-budget.mjs';

test('read-only package advice goes on with a copy, or offers waiting and the administrator, and never closes a session itself', () => {
  for (const anchor of ['не меньше 30 минут', 'copy_for_edit:true', 'package.save_as', '«Диспетчере Loginom»',
    'не закрывай чужую сессию', 'не спрашивая в чате', 'workspace.package_ref.read_only'])
    assert.ok(packageReadOnlyAdvice.includes(anchor), anchor);
  // The advice travels in the first preparation reply, which is close to its delivery limit.
  assert.ok(Buffer.byteLength(packageReadOnlyAdvice) <= 1400, String(Buffer.byteLength(packageReadOnlyAdvice)));
});

test('a refused checkpoint delivers the whole advice to the model', () => {
  const reply = boundedUserToolReply(actionReply({ status: 'NOT_APPLIED', action_key: 'package.save_checkpoint',
    action_revision: '1', operation_id: 'save', phase: 'preconditions', effect_possible: false, cleanup_complete: true,
    error: { code: 'PACKAGE_READ_ONLY', message: 'The original package is read-only' },
    output: { user_action: packageReadOnlyAdvice } }, { userProfile: true }), { tool: 'dock_action_run', operationId: 'save' });
  assert.equal(JSON.parse(reply.content[0].text).output.user_action, packageReadOnlyAdvice);
});
