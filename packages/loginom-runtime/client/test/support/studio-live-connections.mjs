import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createActionRuntime } from '../../lib/executor.mjs';
import { createStorageBinding } from '../../lib/storage-policy.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// Run via run-cli-attempt.sh with the standard studio-live environment.
// Optional STUDIO_XSD_PATH identifies a synthetic standalone schema in a personal Studio inputs directory.
export async function smokeConnections(xsdPath = process.env.STUDIO_XSD_PATH) {
  if (xsdPath) assert.ok(xsdPath.startsWith('/') && xsdPath.endsWith('.xsd'), 'Supply a synthetic Studio XSD fixture');
  return runLive(async ({ page, state, execute }) => {
    const url = new URL(page.url()), sessionId = 'live';
    const metadata = { sessionId, workspaceReady: true, workflowRef: state.workflow_ref,
      workspacePreparation: { operation_id: 'prepare', state } };
    const inputs = xsdPath && posix.dirname(xsdPath);
    const storage = inputs ? createStorageBinding({ sessionId, origin: url.origin, build: '7.4.2',
      documentId: state.document_id, account: state.loginom_account,
      directories: { inputs, packages: inputs, exports: inputs } }) : undefined;
    const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: url.href },
      pinned: { actions: new Map(), selectors: new Map() }, execute, getStorageBinding: () => storage });
    const passed = [];
    const step = async (id, tool, args, expected, code) => {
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
    const sqlite = await card('create-sqlite', 'create', { mode: 'memory', label: 'SmokeSQLite', database: 'ManageSmoke' }, { active: false });
    const second = await card('create-second-sqlite', 'create',
      { mode: 'memory', label: 'SmokeSQLiteTwo', database: 'ManageSmokeTwo' }, { active: false });
    const rest = await card('create-rest', 'create_rest',
      { label: 'SmokeREST', base_url: 'http://example.invalid/api', authentication: 'none' }, { provider: 'rest', active: false });
    const originalIds = new Set([sqlite.connection_id, second.connection_id, rest.connection_id]);
    const xsd = xsdPath ? await card('create-xsd', 'create_xsd', { label: 'SmokeXSD', xsd_path: xsdPath }, { active: false }) : null;
    if (xsd) originalIds.add(xsd.connection_id);
    const target = { connection_id: sqlite.connection_id };
    const first = await manage('initial-list', 'list', {}, { package_saved: false });
    assert.deepEqual(new Set(first.connections.map(row => row.connection_id)), originalIds);
    await manage('rename', 'rename', { ...target, new_label: 'SQLite smoke label' }, { label: 'SQLite smoke label', generated_title: false });
    await manage('reset', 'reset_label', target, { generated_title: true });
    for (const access_modifier of ['internal', 'public', 'private', 'protected'])
      await manage('access-' + access_modifier, 'set_access', { ...target, access_modifier }, { access_modifier });
    await manage('test', 'test', target, { test_passed: true, status: 'off' });
    await manage('refuse-rest-test', 'test', { connection_id: rest.connection_id }, {}, 'CONNECTION_EXTERNAL_TEST_BLOCKED');
    if (xsd) await manage('test-xsd', 'test', { connection_id: xsd.connection_id }, { test_passed: true, status: 'off' });
    await card('activate', 'set_active', { ...target, active: true }, { active: true });
    await manage('refuse-active-test', 'test', target, {}, 'CONNECTION_TEST_UNAVAILABLE');
    const copy = await manage('clone-active', 'clone', target, { source_connection_id: sqlite.connection_id,
      access_modifier: 'protected', status: 'untested', active: false });
    assert.ok(!originalIds.has(copy.connection_id));
    await card('activate-second', 'set_active', { connection_id: second.connection_id, active: true }, { active: true });
    await manage('deactivate', 'deactivate_all', { confirm_deactivate_all: true }, { deactivated_count: 2, active_after: 0 });
    await manage('deactivate-empty', 'deactivate_all', { confirm_deactivate_all: true }, { deactivated_count: 0, active_after: 0 });
    await card('reference', 'add_reference', target, { port: 'Output_Connection-0' });
    await manage('refuse-consumed', 'delete', { ...target, confirm_delete: true }, {}, 'CONNECTION_HAS_CONSUMERS');
    await manage('delete-copy', 'delete', { connection_id: copy.connection_id, confirm_delete: true }, { deleted: true });
    const last = await manage('final-list', 'list', {}, { package_saved: false });
    assert.deepEqual(new Set(last.connections.map(row => row.connection_id)), originalIds);
    return passed;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await smokeConnections()));
