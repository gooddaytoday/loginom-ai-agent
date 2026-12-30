import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  makeStudioBrowserCode,
  makeStudioReceipt,
  prepareStudioScenario,
  studioBrowserRuntime,
} from '../lib/studio-ops/shared-browser.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

function buildTask(fixture, overrides = {}) {
  const prepared = prepareStudioScenario(
    { operation_id: 'op-1', document_id: 'doc-1', workflow_id: 'wf-1' },
    fixture.workspaceContext,
    overrides,
  );
  return { ...prepared.browserTask, operationId: 'op-1', deadline: Date.now() + 30_000 };
}

function createRuntime(fixture, overrides = {}) {
  const task = buildTask(fixture, overrides);
  return {
    task,
    studio: runInNewContext(`(${studioBrowserRuntime.toString()})(${JSON.stringify(task)})`, fixture.globals),
  };
}

test('prepareStudioScenario validates writable headless workspaces and builds checkpoint', () => {
  const fixture = createStudioFixture();
  const prepared = prepareStudioScenario(
    { operation_id: 'op-1', document_id: 'doc-1', workflow_id: 'wf-1', extra: 'ok' },
    fixture.workspaceContext,
    { headlessOnly: true },
  );
  assert.deepEqual(prepared.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', extra: 'ok' });
  assert.equal(prepared.checkpoint.account, 'analyst');
  assert.equal(prepared.checkpoint.origin, 'https://studio.example.invalid');

  const readOnlyFixture = createStudioFixture({ readOnly: true });
  assert.throws(
    () =>
      prepareStudioScenario(
        { operation_id: 'op-2', document_id: 'doc-1', workflow_id: 'wf-1' },
        readOnlyFixture.workspaceContext,
      ),
    /writable/,
  );
});

test('studioBrowserRuntime accepts dual-masked Studio 7.4.2 wizard close confirmation', () => {
  const fixture = createStudioFixture();
  const wizard = fixture.addWizard();
  fixture.showCloseConfirm(wizard, { dualMask: true });

  const { studio } = createRuntime(fixture);
  studio.requireSession();
  const found = studio.findCloseConfirmDialog({ prep: fixture.prep, ownedWizard: wizard });
  assert.ok(found, 'dual-masked native Close confirmation must be accepted');
  assert.equal(studio.text(found.yesButton), 'Да');
});

test('studioBrowserRuntime treats non-modal info toasts as non-blocking and blocks on error dialogs', () => {
  const fixture = createStudioFixture();
  const wizard = fixture.addWizard();
  fixture.showInfoToast('Скопировано переменных: 3');

  const { studio } = createRuntime(fixture);
  const withToast = studio.classifyOverlays({ prep: fixture.prep, ownedWizard: wizard });
  assert.equal(withToast.infoToasts.length, 1);
  assert.equal(withToast.dialogs.length, 0);
  assert.equal(withToast.hasBlockingOverlay, false);

  fixture.showErrorDialog('Недопустимая операция');
  const withError = studio.classifyOverlays({ prep: fixture.prep, ownedWizard: wizard });
  assert.equal(withError.errorDialogs.length, 1);
  assert.equal(withError.hasBlockingOverlay, true);
});

test('studioBrowserRuntime normalizes multiline ExtJS MessageBox text cleanly', () => {
  const fixture = createStudioFixture();
  const wizard = fixture.addWizard();
  fixture.showCloseConfirm(wizard, {
    dualMask: true,
    message: 'Вы действительно хотите\n\nзакрыть   мастер настройки?',
  });

  const { studio } = createRuntime(fixture);
  const found = studio.findCloseConfirmDialog({ prep: fixture.prep, ownedWizard: wizard });
  assert.ok(found, 'multiline confirmation text must match after whitespace normalization');
});

test('readCompleteStoreRows accepts Studio empty DisplayName filter and rejects partial filters', () => {
  const fixture = createStudioFixture();
  const { studio } = createRuntime(fixture);
  const rows = [{ Name: 'A' }, { Name: 'B' }, { Name: 'C' }];

  const emptyFilterStore = fixture.makeStore(rows, { visibleRows: rows, filtered: true });
  const complete = studio.readCompleteStoreRows(emptyFilterStore, { maxItems: 128 });
  assert.equal(complete.complete, true);
  assert.equal(complete.items.length, 3);

  const partialFilterStore = fixture.makeStore(rows, { visibleRows: rows.slice(0, 2), filtered: true });
  const incomplete = studio.readCompleteStoreRows(partialFilterStore, { maxItems: 128 });
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.reason, 'store_filtered');

  const unloadedEmptyStore = fixture.makeStore([], { loaded: false, loadCount: 0 });
  const unloaded = studio.readCompleteStoreRows(unloadedEmptyStore, { maxItems: 128 });
  assert.equal(unloaded.complete, false);
  assert.equal(unloaded.reason, 'store_not_loaded');

  const loadedEmptyStore = fixture.makeStore([], { loaded: true, loadCount: 1 });
  const loadedEmpty = studio.readCompleteStoreRows(loadedEmptyStore, { maxItems: 128 });
  assert.equal(loadedEmpty.complete, true);
  assert.equal(loadedEmpty.items.length, 0);

  const pagedStore = fixture.makeStore(rows, { totalCount: 10 });
  assert.equal(studio.readCompleteStoreRows(pagedStore, { maxItems: 128 }).complete, false);

  const bufferedStore = fixture.makeStore(rows, { buffered: true });
  assert.equal(studio.readCompleteStoreRows(bufferedStore, { maxItems: 128 }).complete, false);
});

test('classifyOverlays ignores hidden owned OpenDialogForm and flags foreign busy masks', () => {
  const fixture = createStudioFixture();
  const picker = fixture.addElement(fixture.document.body, 'div', {
    tid: 'OpenDialogForm',
    className: 'x-window',
  });
  fixture.prepReceipt.openDialogElement = picker;
  fixture.prepReceipt.openDialog = { hidden: true };

  const { studio } = createRuntime(fixture);
  assert.equal(studio.classifyOverlays({ prep: fixture.prep }).hasBlockingOverlay, false);

  fixture.addElement(fixture.document.body, 'div', { className: 'x-mask-msg', text: 'Загрузка...' });
  const blocked = studio.classifyOverlays({ prep: fixture.prep });
  assert.equal(blocked.hasBlockingOverlay, true);
  assert.equal(blocked.blockingMasks.length, 1);
});

test('makeStudioBrowserCode serializes shared runtime cleanly and enforces package_saved false', async () => {
  const fixture = createStudioFixture();
  const task = buildTask(fixture);

  function demoSurface(studio, payload) {
    studio.requireSession();
    return {
      ok: true,
      label: payload.label,
      overlayFree: !studio.classifyOverlays().hasBlockingOverlay,
    };
  }

  async function sampleRunner(page, t, runtimeFn, pollFn, evalStudio, surfaceFn) {
    return pollFn(page, t.deadline, () => evalStudio(page, t, runtimeFn, surfaceFn, { label: 'chart' }));
  }

  const code = makeStudioBrowserCode(sampleRunner, task, demoSurface);
  const res = await runInNewContext(code, { page: fixture.page });
  assert.deepEqual(res, { ok: true, label: 'chart', overlayFree: true });

  const receipt = makeStudioReceipt(task, {
    actionKey: 'component.demo',
    status: 'SUCCEEDED',
    output: { updated: true },
    effectPossible: true,
  });
  assert.equal(receipt.output.package_saved, false);
  assert.equal(receipt.phase, 'verified');
});

test('requireSession binds the workflow tab to the active workspace card and enforces allowNested', () => {
  const fixture = createStudioFixture();
  const otherTab = fixture.addElement(fixture.document.body, 'div', {
    tid: 'MF;Workspace;t.br;tb-2',
    text: 'Scenario 2',
    className: 'x-tab x-tab-active',
  });
  const otherCard = { Controller: fixture.controller, tab: { el: { dom: otherTab } } };

  // Switching to another workspace card while the original tab stays in the DOM must fail closed.
  fixture.tab.classList.remove('x-tab-active');
  fixture.main.Items.Workspace.getActiveTab = () => otherCard;
  let runtime = createRuntime(fixture);
  assert.throws(() => runtime.studio.requireSession(), /session is unavailable/);

  // Even if x-tab-active is forged on the original tab, active card tab mismatch must fail closed.
  fixture.tab.classList.add('x-tab-active');
  assert.throws(() => runtime.studio.requireSession(), /session is unavailable/);

  // Restore original card and verify allowNested distinguishes nested vs unrelated workflows.
  fixture.main.Items.Workspace.getActiveTab = () => fixture.card;
  const nestedSubmodel = { ParentNode: fixture.workflow };
  fixture.controller.Node.data.node = nestedSubmodel;
  runtime = createRuntime(fixture);
  assert.throws(() => runtime.studio.requireSession({ allowNested: false }), /workflow changed/);
  assert.equal(runtime.studio.requireSession({ allowNested: true }).active, nestedSubmodel);

  const unrelatedWorkflow = { ParentNode: null };
  fixture.controller.Node.data.node = unrelatedWorkflow;
  assert.throws(() => runtime.studio.requireSession({ allowNested: true }), /workflow changed/);
});

test('makeStudioReceipt fails closed instead of overwriting conflicting package_saved', () => {
  const fixture = createStudioFixture();
  const task = buildTask(fixture);

  for (const conflictingValue of [true, 1, 'yes', null]) {
    const receipt = makeStudioReceipt(task, {
      actionKey: 'component.demo',
      status: 'SUCCEEDED',
      output: { updated: true, package_saved: conflictingValue },
      effectPossible: true,
      cleanupComplete: true,
    });
    assert.equal(receipt.status, 'AMBIGUOUS');
    assert.equal(receipt.output.package_saved, conflictingValue);
    assert.equal(receipt.phase, 'unverified');
    assert.equal(receipt.effect_possible, true);
    assert.equal(receipt.cleanup_complete, false);
    assert.equal(receipt.error?.code, 'UNEXPECTED_PACKAGE_SAVE');
  }

  for (const okOutput of [{ updated: true }, { updated: true, package_saved: false }]) {
    const receipt = makeStudioReceipt(task, {
      actionKey: 'component.demo',
      status: 'SUCCEEDED',
      output: okOutput,
    });
    assert.equal(receipt.status, 'SUCCEEDED');
    assert.equal(receipt.output.package_saved, false);
    assert.equal(receipt.phase, 'verified');
    assert.equal(receipt.error, null);
  }

  for (const nonSuccess of ['FAILED', 'AMBIGUOUS']) {
    const receipt = makeStudioReceipt(task, {
      actionKey: 'component.demo',
      status: nonSuccess,
      output: { package_saved: true },
      effectPossible: true,
    });
    assert.equal(receipt.status, nonSuccess);
    assert.equal(receipt.output.package_saved, true);
  }

  const allowedSaved = makeStudioReceipt(task, {
    actionKey: 'collaboration.workspace',
    status: 'SUCCEEDED',
    output: { updated: true, package_saved: true },
    allowPackageSaved: true,
  });
  assert.equal(allowedSaved.status, 'SUCCEEDED');
  assert.equal(allowedSaved.output.package_saved, true);
  assert.equal(allowedSaved.phase, 'verified');
  assert.equal(allowedSaved.cleanup_complete, true);
  assert.equal(allowedSaved.error, null);

  const allowedFalse = makeStudioReceipt(task, {
    actionKey: 'collaboration.workspace',
    status: 'SUCCEEDED',
    output: { updated: true, package_saved: false },
    allowPackageSaved: true,
  });
  assert.equal(allowedFalse.status, 'SUCCEEDED');
  assert.equal(allowedFalse.output.package_saved, false);

  for (const conflictingValue of [1, 'yes', null]) {
    const receipt = makeStudioReceipt(task, {
      actionKey: 'collaboration.workspace',
      status: 'SUCCEEDED',
      output: { updated: true, package_saved: conflictingValue },
      allowPackageSaved: true,
    });
    assert.equal(receipt.status, 'AMBIGUOUS');
    assert.equal(receipt.output.package_saved, conflictingValue);
    assert.equal(receipt.error?.code, 'UNEXPECTED_PACKAGE_SAVE');
  }
});
