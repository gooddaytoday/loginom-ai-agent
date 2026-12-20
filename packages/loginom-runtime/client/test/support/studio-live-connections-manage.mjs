import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createActionRuntime } from '../../lib/executor.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh. runLive owns the isolated draft, Save counters, and cleanup.
export async function smokeConnectionManagement() {
  return runLive(async ({ page, state, execute }) => {
    const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
      workspacePreparation: { operation_id: 'prepare', state } };
    const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: page.url() },
      pinned: { actions: new Map(), selectors: new Map() }, execute });
    const passed = [];
    const step = async (id, tool, args, expected = {}, code) => {
      const result = await runtime.runStudioOp(findStudioOp(tool), { ...args, operation_id: id,
        document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id });
      assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED', id + ' ' + (result.error?.code ?? ''));
      assert.equal(result.error?.code, code, id);
      assert.equal(result.cleanup_complete, true, id);
      assert.partialDeepStrictEqual(result.output, expected, id);
      passed.push(id);
      return result.output;
    };
    const card = (id, action, args, expected) => step(id, 'dock_connection_card', { action, ...args }, expected);
    const manage = (id, action, args, expected, code) => step(id, 'dock_connection_manage', { action, ...args }, expected, code);
    const create = (index, label) => card('create-' + index, 'create',
      { mode: 'memory', label, database: 'BatchSmoke' + index }, { active: false });
    const first = await create(1, 'Batch smoke first');
    const second = await create(2, 'Batch smoke second');
    const neighbor = await create(3, 'Batch smoke neighbor');
    const neighborTarget = { connection_id: neighbor.connection_id };
    const target = { connection_id: first.connection_id };
    const pair = { connection_ids: [second.connection_id, first.connection_id] };
    const tested = await manage('test-pair', 'batch_test', { labels: ['Batch smoke second', 'Batch smoke first'] },
      { all_passed: true, package_saved: false });
    assert.deepEqual(tested.results.map(row => [row.connection_id, row.status, row.test_passed]),
      pair.connection_ids.map(id => [id, 'off', true]));
    await manage('activate-one', 'set_active', { ...target, active: true }, { active: true });
    const mixed = await manage('activate-mixed-pair', 'batch_set_active', { ...pair, active: true });
    assert.deepEqual(mixed.results.map(row => [row.connection_id, row.status]), pair.connection_ids.map(id => [id, 'on']));
    const inactive = await manage('deactivate-pair', 'batch_set_active', { ...pair, active: false });
    assert.deepEqual(inactive.results.map(row => [row.connection_id, row.status]), pair.connection_ids.map(id => [id, 'off']));

    const reset = await manage('reset-pair', 'batch_reset_label', pair);
    assert.deepEqual(reset.connections.map(row => row.connection_id), pair.connection_ids);
    assert.ok(reset.connections.every(row => row.generated_title && row.label_redacted));
    const resetOne = await manage('reset-neighbor', 'batch_reset_label', { connection_ids: [neighbor.connection_id] });
    assert.deepEqual(resetOne.connections.map(row => [row.connection_id, row.generated_title, row.label_redacted]),
      [[neighbor.connection_id, true, true]]);
    await manage('rename-neighbor', 'rename', { ...neighborTarget, new_label: 'Batch smoke manual neighbor' },
      { generated_title: false });
    const resetAll = await manage('reset-all', 'batch_reset_label', { all: true });
    assert.deepEqual(new Set(resetAll.connections.map(row => row.connection_id)),
      new Set([...pair.connection_ids, neighbor.connection_id]));
    assert.ok(resetAll.connections.every(row => row.generated_title));
    assert.equal(resetAll.connections.find(row => row.connection_id === neighbor.connection_id).status, 'untested');

    await manage('make-public', 'set_access', { ...target, access_modifier: 'public' }, { access_modifier: 'public' });
    const access = await manage('read-public', 'read_access', target, { ...target, access_modifier: 'public' });
    assert.ok(access.visibility_description);
    const named = { ...target, access_modifier: 'public', public_name: 'BatchSmokePublic' };
    if (access.public_name_available) {
      await manage('name-public', 'set_access', named, { public_name: named.public_name });
      await manage('clear-public-name', 'set_access', { ...named, public_name: '' }, { public_name: '' });
    } else {
      await manage('refuse-unavailable-name', 'set_access', named, {}, 'CONNECTION_PUBLIC_NAME_UNAVAILABLE');
    }

    await manage('rename-first-for-reference', 'rename', { ...target, new_label: 'Batch smoke first ref' }, { generated_title: false });
    const reference = await card('reference', 'add_reference', target, { port: 'Output_Connection-0' });
    await manage('refuse-consumed-pair', 'batch_delete', { ...pair, confirm_delete: true }, {}, 'CONNECTION_HAS_CONSUMERS');
    const deleted = await manage('force-delete-pair', 'batch_delete', { ...pair, confirm_delete: true, force_delete: true },
      { deleted: true, affected_consumer_ids: [reference.node_id], package_saved: false });
    assert.deepEqual(new Set(deleted.deleted_ids), new Set(pair.connection_ids));
    const remaining = await manage('remaining-inventory', 'list', {});
    assert.deepEqual(remaining.connections.map(row => row.connection_id), [neighbor.connection_id]);
    await manage('delete-neighbor-after-force-delete', 'delete', { ...neighborTarget, confirm_delete: true },
      { ...neighborTarget, deleted: true, package_saved: false });
    return passed;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await smokeConnectionManagement()));
