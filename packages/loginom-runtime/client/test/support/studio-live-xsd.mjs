import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createActionRuntime } from '../../lib/executor.mjs';
import { findStudioOp } from '../../lib/studio-ops/registry.mjs';
import { runLive } from './studio-live.mjs';

// A saved-package harness can supply the same prepared scope as runLive for relative path conversion.
export async function smokeXsd(first = process.env.STUDIO_XSD_PATH, second = process.env.STUDIO_XSD_SECOND_PATH,
  { third = process.env.STUDIO_XSD_THIRD_PATH, run = runLive } = {}) {
  const files = first || second || third ? [first, second, ...(third ? [third] : [])] : [];
  assert.ok(files.every(path => /^\/(?!\/).+\.xsd$/i.test(path ?? '')) && new Set(files).size === files.length,
    'Supply two or three distinct standalone Studio schema fixtures, or omit all paths');
  return run(async ({ page, state, execute }) => {
    const tool = findStudioOp('dock_connection_xsd');
    const metadata = { sessionId: 'live', workspaceReady: true, workflowRef: state.workflow_ref,
      workspacePreparation: { operation_id: 'prepare', state } };
    const runtime = createActionRuntime({ studioWorkspace: { metadata, loginomUrl: page.url() },
      pinned: { actions: new Map(), selectors: new Map() }, execute });
    const passed = [];
    const step = async (id, action, args, expected, code) => {
      const result = await runtime.runStudioOp(tool, { ...args, action, operation_id: id,
        document_id: state.document_id, workflow_id: state.workflow_ref.workflow_id });
      assert.equal(result.error?.code, code, id);
      assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED', id);
      assert.equal(result.cleanup_complete, true, id);
      assert.equal(result.output.package_saved, false, id);
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map(name => [name, result.output[name]])), expected, id);
      passed.push(id);
      return result.output;
    };
    const absoluteFiles = files.map(path => ({ path, path_mode: 'absolute' }));
    const firstCard = await step('create-xsd', 'create',
      { settings: { title: 'XSD smoke', files: absoluteFiles } }, { active: false });
    const secondCard = await step('create-empty-xsd', 'create', { settings: { title: 'XSD empty' } }, { active: false });
    const target = { connection_id: firstCard.connection_id };
    const group = { connection_ids: [secondCard.connection_id, firstCard.connection_id] };
    const read = await step('read-original', 'read', target, {});
    assert.deepEqual(read.settings.files, files);
    const packageDirectory = state.package_ref.path?.replace(/[^/]+$/, '');
    if (files.length && !packageDirectory) {
      await step('xsd-161-relative-disabled', 'update', { ...target,
        file_ops: [{ op: 'add', path: first, path_mode: 'relative' }] }, {}, 'XSD_EDIT_UNAVAILABLE');
      await step('xsd-161-absolute', 'read', target, { settings: read.settings });
      await step('draft-expression-refused', 'update', { ...target,
        file_ops: [{ op: 'add', path: '%PackageFilePath%/first.xsd', path_mode: 'absolute' }] }, {},
      'XSD_EXPRESSION_UNAVAILABLE');
      await step('draft-original-files-after-refusal', 'read', target, { settings: read.settings });
    }
    if (files.length && packageDirectory) {
      const index = files.findIndex(path => path.startsWith(packageDirectory) &&
        !path.slice(packageDirectory.length).includes('/'));
      assert.ok(index >= 0, 'Supply a standalone schema in the saved disposable package directory');
      const path = '%PackageFilePath%/' + files[index].slice(packageDirectory.length);
      const expressed = await step('xsd-166-relative-expression', 'update', { ...target,
        file_ops: [{ op: 'edit', index, path, path_mode: 'relative' }] }, {});
      const expected = [...files];
      expected[index] = path;
      assert.deepEqual(expressed.settings.files, expected);
      await step('xsd-166-reopen', 'read', target, { settings: expressed.settings });
      await step('xsd-166-restore', 'update', { ...target,
        file_ops: [{ op: 'edit', index, ...absoluteFiles[index] }] }, { settings: read.settings });
    }
    if (files.length) {
      const moved = await step('move-down', 'update', { ...target, file_ops: [{ op: 'move_down', index: 0 }] }, {});
      assert.deepEqual(moved.settings.files, [second, first, ...files.slice(2)]);
      await step('refuse-duplicate', 'update',
        { ...target, file_ops: [{ op: 'add', ...absoluteFiles[1] }] }, {}, 'XSD_DUPLICATE_PATH');
      const removed = await step('remove-last-file', 'update', { ...target,
        file_ops: [{ op: 'remove', index: files.length - 1 }] }, {});
      assert.deepEqual(removed.settings.files, moved.settings.files.slice(0, -1));
      const nested = files.find(path => packageDirectory && path.startsWith(packageDirectory) &&
        path.slice(packageDirectory.length).includes('/'));
      if (packageDirectory) assert.ok(nested, 'Supply a schema in a subdirectory of the saved QA package');
      const schema = nested ?? first;
      const editPath = async (id, path_mode, expected) => {
        const updated = await step(id, 'update', { ...target, file_ops: [{ op: 'clear_all' },
          { op: 'add', path: schema, path_mode }] }, {});
        assert.deepEqual(updated.settings.files, [expected]);
      };
      if (nested) {
        await editPath('xsd-164-relative', 'relative', nested.slice(packageDirectory.length));
        const absolute = await step('xsd-164-absolute', 'update', { ...target,
          file_ops: [{ op: 'edit', index: 0, path: nested, path_mode: 'absolute' }] }, {});
        assert.deepEqual(absolute.settings.files, [nested]);
      } else {
        await editPath('verify-full-absolute-path', 'absolute', schema);
      }
      const cleared = await step('clear-all-files', 'update', { ...target, file_ops: [{ op: 'clear_all' }] }, {});
      assert.deepEqual(cleared.settings.files, []);
      const restored = await step('restore-fixture-files', 'update',
        { ...target, settings: { files: absoluteFiles } }, {});
      assert.deepEqual(restored.settings.files, files);
    }
    const before = await step('read-before-cancel', 'read', target, {});
    await step('cancel-trial', 'cancel', { ...target, verify_stay_open: true, allow_empty_title: true, settings: { title: '', files: [] } },
      { settings: before.settings, cancelled: true });
    const tested = await step('test-both', 'test', group, { test_passed: true });
    assert.deepEqual(tested.cards.map(card => card.connection_id), group.connection_ids);
    await step('connect-wizard', 'connect', { ...target, from_wizard: true }, { active: true });
    await step('refuse-active-read', 'read', target, {}, 'XSD_ACTIVE_DEACTIVATE_REQUIRED');
    await step('allow-active-read', 'read', { ...target, allow_deactivate: true }, { active: false });
    const connected = await step('connect-both', 'connect', group, {});
    assert.ok(connected.cards.every(card => card.active));
    const disconnected = await step('disconnect-both', 'disconnect', group, {});
    assert.ok(disconnected.cards.every(card => !card.active));
    if (files.length) {
      const missing = first.replace(/[^/]+$/, 'missing-directory/schema.xsd');
      const makeMissing = async id => {
        const card = await step(id, 'create', { settings: { files: [{ path: missing, path_mode: 'absolute' }] } }, {});
        return { connection_id: card.connection_id };
      };
      const missingTest = await makeMissing('create-missing-test');
      await step('xsd-72-unchecked', 'connect', { ...missingTest, from_wizard: true },
        { status: 'untested', active: false });
      const testFailed = await step('test-missing-file', 'test',
        { connection_ids: [missingTest.connection_id, firstCard.connection_id] }, { test_passed: false });
      assert.deepEqual(testFailed.cards.map(card => card.status), ['error', 'off']);
      assert.ok(testFailed.diagnostic && !testFailed.diagnostic.includes(missing));
      await step('delete-missing-test', 'delete', { ...missingTest, confirm_delete: true }, { deleted: true });
      const missingConnect = await makeMissing('create-missing-connect');
      const mixedGroup = { connection_ids: [missingConnect.connection_id, firstCard.connection_id] };
      const partial = await step('partial-connect', 'connect', mixedGroup, {});
      assert.deepEqual(partial.cards.map(card => card.status), ['error', 'on']);
      assert.ok(partial.diagnostic && !partial.diagnostic.includes(missing));
      const off = await step('disconnect-with-error-card', 'disconnect', mixedGroup, {});
      assert.deepEqual(off.cards.map(card => card.status), ['error', 'off']);
      await step('delete-missing-connect', 'delete', { ...missingConnect, confirm_delete: true }, { deleted: true });
    }
    const singleLabel = await step('reset-one-label', 'reset_labels', { connection_ids: [secondCard.connection_id] }, {});
    assert.equal(singleLabel.cards[0].generated_title, true);
    const mixedLabels = await step('reset-mixed-labels', 'reset_labels', group, {});
    assert.ok(mixedLabels.cards.every(card => card.generated_title));
    await step('restore-first-manual-label', 'update', { ...target, settings: { title: 'XSD smoke' } }, { label: 'XSD smoke' });
    await step('restore-manual-label', 'update', { connection_id: secondCard.connection_id,
      settings: { title: 'XSD empty' } }, { label: 'XSD empty' });
    const labels = await step('reset-both-labels', 'reset_labels', group, {});
    assert.ok(labels.cards.every(card => card.generated_title));
    await step('decline-delete', 'delete', { ...group, cancel: true }, { deleted: false });
    await step('delete-both', 'delete', { ...group, confirm_delete: true }, { deleted: true });
    return passed;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await smokeXsd()));
