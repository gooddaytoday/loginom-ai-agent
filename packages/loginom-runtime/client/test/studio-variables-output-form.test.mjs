import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = {
  operation_id: 'inspect-form', document_id: 'doc-1', workflow_id: 'wf-1',
  node_id: 'node-1', port: 0, port_guid: 'port-1', name: 'Result',
};
const base = 'MF;TF-1;WizrdMCF';
const formTid = base + ';DerivedVariablesOutputSocketWizard';
const gridTid = formTid + ';grdTargetColumns';
const inspectGestures = ['port menu', 'configure', 'add', 'cancel', 'close', 'confirm close'];

test('Dock description directs the model to confirm success without reopening the wizard', () => {
  const { description } = findStudioOp('dock_variables_output_form').tool;
  assert.match(description, /SUCCEEDED receipt already confirms/i);
  assert.match(description, /report from the receipt/i);
  assert.match(description, /\bdefinitions_unchanged:\s*true\b/);
  assert.match(description, /\breturned_to_graph:\s*true\b/);
  assert.match(description, /\bpackage_saved:\s*false\b/);
  assert.match(description, /after SUCCEEDED, do not reopen the wizard via dock_variables_mapping/i);
  assert.match(description, /kind:\s*derived_output and change:\s*inspect/i);
  assert.match(description, /only beforehand if the exact row name is unknown/i);
  assert.match(description, /or for a separate mapping request/i);
});

test('Dock reads the selected output row commands and Add form, then cancels and returns to the graph', async () => {
  const ui = outputFixture();
  const result = await runOperation(ui);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {
    document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'node-1', port: 0,
    port_guid: 'port-1', name: 'Result',
    commands: { edit: true, clone: true, move_up: false, move_down: true },
    form: {
      name: 'VAR1', display_name: 'VAR1', data_type: 5, usage_type: 0, description: '',
      value_present: false, null_present: false,
    },
    definitions_unchanged: true, returned_to_graph: true, package_saved: false,
  });
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.deepEqual(ui.records.map(row => row.data.Name), ['Result', 'Other']);
});

for (const missingIndex of [undefined, null]) {
  test(`Dock inspects a reopened output with FPortIndex=${missingIndex} and cancels without changes`, async () => {
    const ui = reopenedOutputFixture();
    if (missingIndex === null) ui.port.FPortIndex = null;
    const definitions = structuredClone(ui.records.map(row => row.data));

    const result = await runOperation(ui);

    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.output.definitions_unchanged, true);
    assert.equal(result.output.returned_to_graph, true);
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(ui.gestures, inspectGestures);
    assert.equal(ui.controller.Node.data.node, ui.workflow);
    assert.deepEqual(ui.records.map(row => row.data), definitions);
  });
}

for (const [reloads, scenario] of [[0, 'without a reload'], [1, 'after one reload']]) {
  test(`Dock verifies all three definitions with the stale Add total ${scenario}`, async () => {
    const ui = outputFixture({
      staleAddTotal: true,
      afterCancel: (_, store) => { store.loadCount += reloads; },
    });
    const result = await runOperation(ui);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.definitions_unchanged, true);
    assert.equal(result.output.package_saved, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, inspectGestures);
    assert.deepEqual(ui.records.map(row => row.data.Name), ['Result', 'Other', 'Last']);
    assert.equal(ui.store.getTotalCount(), 4);
  });
}

test('Dock verifies all rows when the output table mask clears before the form deadline', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  let loading = false;
  let mask, closedAt;
  const ui = outputFixture({
    staleAddTotal: true,
    afterCancel: (_, store, grid) => {
      loading = true;
      store.isLoading = () => loading;
      mask = addTableLoadMask(ui, grid);
    },
    afterClose() { closedAt = Date.now(); },
  });
  ui.page.waitForTimeout = async ms => {
    t.mock.timers.tick(ms);
    if (Date.now() === start + 80) {
      loading = false;
      ui.store.loadCount++;
    }
    if (Date.now() === start + 160) mask.remove();
  };
  const result = await runOperation(ui);
  assert.equal(closedAt, start + 160);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.definitions_unchanged, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(ui.records.map(row => row.data.Name), ['Result', 'Other', 'Last']);
  assert.deepEqual(ui.gestures, inspectGestures);
});

test('Dock waits for cancellation after the unlocked graph returns', async () => {
  const end = Promise.withResolvers();
  const ui = outputFixture({ endOperation: end.promise, staleAddTotal: true });
  let waitedForCancellation = false;
  ui.page.waitForTimeout = async () => {
    assert.deepEqual(ui.gestures, inspectGestures);
    assert.equal(ui.controller.Node.data.node, ui.workflow);
    assert.equal(ui.node.FLocked, false);
    waitedForCancellation = true;
    end.resolve();
  };
  const result = await runOperation(ui);
  assert.equal(waitedForCancellation, true, 'An unlocked graph is insufficient to confirm cleanup');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
});

test('Dock reports ambiguous cleanup when Studio rejects cancellation', async () => {
  const end = Promise.withResolvers();
  const ui = outputFixture({ endOperation: end.promise, staleAddTotal: true });
  ui.page.waitForTimeout = async () => end.reject(Error('Studio rejected cancellation'));
  const result = await runOperation(ui);
  assertUnconfirmedCleanup(ui, result);
});

for (const invokeEndOperation of [true, false]) {
  const reason = invokeEndOperation ? 'cancellation stays pending' : 'cancellation is never observed';
  test('Dock reports ambiguous cleanup at the original deadline when ' + reason, async t => {
    const start = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now: start });
    const end = Promise.withResolvers();
    const ui = outputFixture({ endOperation: end.promise, invokeEndOperation });
    ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
    const result = await runOperation(ui);
    assert.equal(Date.now(), start + 2000);
    assertUnconfirmedCleanup(ui, result);
    end.resolve();
    await end.promise;
    assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
  });
}

test('accept_observed_state releases the original inspection only after late cancellation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const end = Promise.withResolvers();
  const ui = outputFixture({ endOperation: end.promise });
  const { runtime, run, recover } = outputRuntime(ui, t);
  const result = await run();
  assertUnconfirmedCleanup(ui, result);
  assert.equal(runtime.hasUnsettledWork(), true);
  await assert.rejects(run('next-inspection'), /pending Dock operation/);

  await assert.rejects(recover('foreign-operation'), /pending operation of this session/);
  await assert.rejects(recover(), /does not prove/);
  assert.deepEqual(ui.gestures, inspectGestures);

  end.resolve();
  const proof = await recover();
  assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof));
  assert.equal(proof.operation_id, request.operation_id);
  assert.equal(proof.effect_possible, false);
  assert.equal(proof.cleanup_complete, true);
  assert.deepEqual(proof.output.commands, { edit: true, clone: true, move_up: false, move_down: true });
  assert.equal(proof.output.form.name, 'VAR1');
  assert.equal(proof.output.definitions_unchanged, true);
  assert.equal(proof.output.returned_to_graph, true);
  assert.equal(proof.output.package_saved, false);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.equal((await run('next-inspection')).status, 'SUCCEEDED');
});

test('accept_observed_state releases cleanup after Configure leaves the original graph', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  let open = false;
  const ui = outputFixture({ configureOutput: openWizard => { if (open) openWizard(); } });
  const { runtime, run, recover } = outputRuntime(ui, t);

  const result = await run();
  assert.equal(Date.now(), start + 30_000);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  assert.equal(runtime.hasUnsettledWork(), true);
  await assert.rejects(run('next-inspection'), /pending Dock operation/);

  const proof = await recover();
  assert.equal(proof.status, 'NOT_APPLIED', JSON.stringify(proof));
  assert.equal(proof.operation_id, request.operation_id);
  assert.equal(proof.effect_possible, false);
  assert.equal(proof.cleanup_complete, true);
  assert.deepEqual(proof.error, result.error);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
  assert.equal(runtime.hasUnsettledWork(), false);

  open = true;
  assert.equal((await run('next-inspection')).status, 'SUCCEEDED');
});

test('pre-wizard verification rechecks the reopened output after reading status', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = reopenedOutputFixture({ configureOutput() {} });
  const { runtime, run, recover } = outputRuntime(ui, t);

  const result = await run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);

  Object.defineProperty(ui.node.data, 'Status', {
    get() {
      return Promise.resolve().then(() => {
        ui.outputs.unshift({ FType: 1, FSubType: 0 });
        return 2;
      });
    },
  });
  await assert.rejects(recover(), /does not prove/);
  assert.equal(runtime.hasUnsettledWork(), true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);
});

test('a cleanup error before the deadline does not enable pre-wizard recovery', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const ui = outputFixture({ configureOutput() {} });
  const evaluate = ui.page.evaluate;
  ui.page.evaluate = async code => {
    if (code.includes('"stage":"cleanup"')) throw Error('Could not inspect Studio');
    return evaluate(code);
  };
  const { runtime, run, recover } = outputRuntime(ui, t);

  const result = await run();
  assert.ok(Date.now() < start + 30_000);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  await assert.rejects(recover(), /does not prove/);
  assert.equal(runtime.hasUnsettledWork(), true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);
});

test('release rechecks the target at the cleanup deadline', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const ui = outputFixture({ configureOutput() {} });
  const { runtime, run, recover } = outputRuntime(ui, t);
  const wait = ui.page.waitForTimeout;
  ui.page.waitForTimeout = async ms => {
    await wait(ms);
    if (Date.now() === start + 30_000) ui.node.FPorts[0].FCollection[0].FPortIndex++;
  };

  const result = await run();
  assert.equal(Date.now(), start + 30_000);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  await assert.rejects(recover(), /does not prove/);
  assert.equal(runtime.hasUnsettledWork(), true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);
});

for (const [reason, change, timing, nodeStatus = 2] of [
  ['a wizard opened', (_ui, openWizard) => openWizard(), 'before'],
  ['a wizard appears while reading status', ui => ui.addWizard()],
  ['a dialog appears while reading status', ui => ui.addElement(ui.document.body, 'div', { className: 'x-window' })],
  ['a menu appears while reading status', ui => ui.addElement(ui.document.body, 'div', { className: 'x-menu' })],
  ['a mask appears while reading status', ui => ui.addElement(ui.document.body, 'div', { className: 'x-mask' })],
  ['the port changed while reading status', ui => { ui.node.FPorts[0].FCollection[0].FPortIndex++; }],
  ['the graph changed while reading status', ui => { ui.controller.FController.FDiagram.FmxGraph = {}; }],
  ['the node started running while reading status', ui => { ui.node.FRunning = true; }],
  ['Studio reports an active node', () => {}, 'during', 4],
]) {
  test('pre-wizard verification keeps Dock blocked when ' + reason, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let openWizard;
    const ui = outputFixture({ configureOutput: open => { openWizard = open; } });
    const { runtime, run, recover } = outputRuntime(ui, t);
    const result = await run();
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, false);

    const changedBeforeVerify = timing === 'before';
    let statusReads = 0;
    Object.defineProperty(ui.node.data, 'Status', {
      get() {
        statusReads++;
        return Promise.resolve().then(() => {
          change(ui, openWizard);
          return nodeStatus;
        });
      },
    });
    if (changedBeforeVerify) change(ui, openWizard);
    await assert.rejects(recover(), /does not prove/);
    assert.equal(statusReads, changedBeforeVerify ? 0 : 1);
    assert.equal(runtime.hasUnsettledWork(), true);
    await assert.rejects(run('next-inspection'), /pending Dock operation/);
    assert.deepEqual(ui.gestures, ['port menu', 'configure']);
    assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
  });
}

test('verification outside cleanup mode cannot settle pre-wizard recovery', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({ configureOutput() {} });
  const { runtime, run, recover } = outputRuntime(ui, t);
  const result = await run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);

  const op = findStudioOp('dock_variables_output_form');
  const prepared = op.prepare(request, ui.workspaceContext);
  const code = op.verifyCode({
    ...prepared.browserTask, operationId: request.operation_id, deadline: Date.now() + 5000, verifyCleanupOnly: false,
  });
  let statusReads = 0;
  Object.defineProperty(ui.node.data, 'Status', { get() { statusReads++; return 2; } });
  const proof = await Function('return ' + code)()(ui.page);
  assert.equal(statusReads, 0);
  assert.equal(proof.status, 'AMBIGUOUS', JSON.stringify(proof));
  assert.equal(proof.cleanup_complete, false);
  assert.equal(runtime.hasUnsettledWork(), true);
  await assert.rejects(run('next-inspection'), /pending Dock operation/);
  assert.deepEqual(ui.gestures, ['port menu', 'configure']);

  assert.equal((await recover()).cleanup_complete, true);
  assert.equal(statusReads, 1);
});

test('accept_observed_state waits for the wizard cancellation after a different cookie finishes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const end = Promise.withResolvers();
  const foreign = Promise.withResolvers();
  const ui = outputFixture({
    endOperation: end.promise,
    foreignEndOperation: foreign.promise,
    beforeWizardCancellation: () => ui.cancelForeignOperation(),
  });
  const { runtime, run, recover } = outputRuntime(ui, t);
  assertUnconfirmedCleanup(ui, await run());

  foreign.resolve();
  await assert.rejects(recover(), /does not prove/);
  assert.equal(runtime.hasUnsettledWork(), true);
  await assert.rejects(run('next-inspection'), /pending Dock operation/);

  end.resolve();
  const proof = await recover();
  assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof));
  assert.equal(proof.cleanup_complete, true);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
});

for (const [scenario, timing, loseReply] of [
  ['1A: before Close confirmation', 'afterClose', false],
  ['1B: before Close confirmation with a lost reply', 'afterClose', true],
  ['after confirmation on the original graph', 'beforeWizardCancellation', false],
]) {
  test('Dock keeps cleanup pending when a foreign cancellation finishes ' + scenario, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const end = Promise.withResolvers();
    const ui = outputFixture({
      endOperation: end.promise,
      [timing]() {
        ui.cancelForeignOperation();
        assert.notEqual(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
      },
    });
    const { runtime, run, recover } = outputRuntime(ui, t, { loseReply });
    assertUnconfirmedCleanup(ui, await run());
    if (loseReply) {
      const inspected = await runtime.inspect({ operationId: request.operation_id });
      assert.equal(inspected.output.outcome.status, 'AMBIGUOUS');
    }
    assert.equal(runtime.hasUnsettledWork(), true);
    await assert.rejects(recover(), /does not prove/);

    end.resolve();
    assert.equal((await recover()).status, 'SUCCEEDED');
    assert.equal(runtime.hasUnsettledWork(), false);
    assert.deepEqual(ui.gestures, inspectGestures);
  });
}

test('1C: Dock ignores a cancellation notification in a different model', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({
    beforeWizardCancellation() {
      const graphModel = ui.controller.FController;
      ui.controller.FController = {};
      queueMicrotask(() => { ui.controller.FController = graphModel; });
    },
  });
  const { runtime, run, recover } = outputRuntime(ui, t);
  assertUnconfirmedCleanup(ui, await run());
  await assert.rejects(recover(), /does not prove/);
  assert.equal(runtime.hasUnsettledWork(), true);
  assert.deepEqual(ui.gestures, inspectGestures);
});

test('accept_observed_state settles cleanup without promoting an unread form to success', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const end = Promise.withResolvers();
  const ui = outputFixture({ endOperation: end.promise, readableForm: false });
  const { runtime, run, recover } = outputRuntime(ui, t);
  const result = await run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  await assert.rejects(recover(), /does not prove/);

  end.resolve();
  const proof = await recover();
  assert.equal(proof.status, 'NOT_APPLIED', JSON.stringify(proof));
  assert.equal(proof.effect_possible, false);
  assert.equal(proof.cleanup_complete, true);
  assert.deepEqual(proof.error, result.error);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
});

for (const [reason, fixtureOptions, change, reject] of [
  ['Studio rejects cancellation', {}, () => {}, true],
  ['no native cancellation was observed', { invokeEndOperation: false }, () => {}],
  ['the definitions changed', { afterCancel: records => { records[0].data.DisplayName = 'Changed'; } }, () => {}],
  ['the output target changed', {}, ui => { ui.node.FPorts[0].FCollection[0].FPortIndex++; }],
  ['the native session changed', {}, ui => { ui.main.FMapTree.FServerConnection.Session = {}; }],
  ['the graph changed', {}, ui => { ui.controller.FController.FDiagram.FmxGraph = {}; }],
]) {
  test('accept_observed_state keeps Dock blocked when ' + reason, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const end = Promise.withResolvers();
    const ui = outputFixture({ endOperation: end.promise, ...fixtureOptions });
    const { runtime, run, recover } = outputRuntime(ui, t);
    assertUnconfirmedCleanup(ui, await run());

    change(ui);
    if (reject) end.reject(Error('Studio rejected cancellation'));
    else end.resolve();
    await assert.rejects(recover(), /does not prove/);
    assert.equal(runtime.hasUnsettledWork(), true);
    await assert.rejects(run('next-inspection'), /pending Dock operation/);
    assert.deepEqual(ui.gestures, inspectGestures);
    assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
  });
}

test('accept_observed_state settles late cancellation for a reopened output', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const end = Promise.withResolvers();
  const ui = reopenedOutputFixture({ endOperation: end.promise });
  const { runtime, run, recover } = outputRuntime(ui, t);
  assertUnconfirmedCleanup(ui, await run());

  end.resolve();
  const proof = await recover();

  assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof));
  assert.equal(proof.cleanup_complete, true);
  assert.equal(proof.output.definitions_unchanged, true);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.deepEqual(ui.gestures, inspectGestures);
});

for (const [reason, change, originallyExplicit = false] of [
  ['moves in the output group', ui => { ui.outputs.unshift({ FType: 1, FSubType: 0 }); }],
  ['is replaced by a lookalike', ui => { ui.outputs[0] = { ...ui.port }; }],
  ['gains an explicit index', ui => { ui.port.FPortIndex = 0; }],
  ['loses its explicit index', ui => { delete ui.port.FPortIndex; }, true],
]) {
  test('Dock leaves the inspection unsettled when the reopened output ' + reason, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const ui = reopenedOutputFixture({
      configureOutput(openWizard) {
        openWizard();
        change(ui);
      },
    });
    if (originallyExplicit) ui.port.FPortIndex = 0;
    const { runtime, run } = outputRuntime(ui, t);

    const result = await run();

    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.cleanup_complete, false);
    assert.equal(runtime.hasUnsettledWork(), true);
    assert.deepEqual(ui.gestures, ['port menu', 'configure']);
  });

  test('accept_observed_state keeps Dock blocked when the reopened output ' + reason, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const end = Promise.withResolvers();
    const ui = reopenedOutputFixture({ endOperation: end.promise });
    if (originallyExplicit) ui.port.FPortIndex = 0;
    const { runtime, run, recover } = outputRuntime(ui, t);
    assertUnconfirmedCleanup(ui, await run());

    change(ui);
    end.resolve();

    await assert.rejects(recover(), /does not prove/);
    assert.equal(runtime.hasUnsettledWork(), true);
    await assert.rejects(run('next-inspection'), /pending Dock operation/);
    assert.deepEqual(ui.gestures, inspectGestures);
  });
}

test('inspection reconciles a lost reply after on-time cancellation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture();
  const { runtime, run } = outputRuntime(ui, t, { loseReply: true });
  assertUnconfirmedCleanup(ui, await run());

  const inspected = await runtime.inspect({ operationId: request.operation_id });
  const proof = inspected.output.outcome;
  assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof));
  assert.equal(proof.cleanup_complete, true);
  assert.equal(proof.output.form.name, 'VAR1');
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.deepEqual(ui.gestures, inspectGestures);
});

function outputRuntime(ui, t, { loseReply = false } = {}) {
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const { studioWorkspace } = ui.workspaceContext;
  const runtime = createActionRuntime({
    studioWorkspace, now: Date.now, pinned: { actions: new Map(), selectors: new Map() },
    async execute(code, { studioConnection } = {}) {
      if (code.includes('function workspaceUiCapability(')) {
        return {
          status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
          phase: 'observed', effect_possible: false, error: null, trace: [],
          output: {
            authenticated: true, origin: ui.globals.location.origin, loginom_build: ui.globals.bg.app.Version,
            workflow_ref: studioWorkspace.metadata.workflowRef, ui: { elements: [] },
          },
        };
      }
      const result = await Function('return ' + code)()(ui.page);
      if (loseReply && studioConnection === 'in-receipt') {
        loseReply = false;
        throw Error('Lost browser reply');
      }
      return result;
    },
  });
  return {
    runtime,
    run(operationId = request.operation_id) {
      return runtime.runStudioOp(findStudioOp('dock_variables_output_form'), { ...request, operation_id: operationId });
    },
    async recover(operationId = request.operation_id) {
      const observed = await runtime.observe({ scope: 'all' });
      return runtime.recover(operationId, {
        strategy: 'accept_observed_state', recoveryOperationId: 'recover-output-form',
        observationId: observed.output.observation_id,
      });
    },
  };
}

function assertUnconfirmedCleanup(ui, result) {
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'VARIABLES_OUTPUT_FORM_UNCONFIRMED');
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
}

for (const [reason, change] of [
  ['a different explicit index', ui => { ui.port.FPortIndex = 1; }],
  ['a string index', ui => { ui.port.FPortIndex = '0'; }],
  ['a different position in the unfiltered output group', ui => { ui.outputs.unshift({ FType: 1, FSubType: 0 }); }],
  ['the same object in another group', ui => { ui.node.FPorts[0].FCollection.push(ui.port); }],
  ['the same GUID on a non-output port', ui => {
    ui.node.FPorts[0].FCollection.push({ FType: 0, FGuid: ui.port.FGuid });
  }],
  ['a different port claiming the index', ui => {
    ui.node.FPorts[0].FCollection.push({ FType: 0, FGuid: 'other-port', FPortIndex: 0 });
  }],
]) {
  test('Dock refuses a reopened output before any click with ' + reason, async () => {
    const ui = reopenedOutputFixture();
    change(ui);

    const result = await runOperation(ui);

    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'VARIABLES_OUTPUT_FORM_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, []);
  });
}

test('Dock refuses Configure if the reopened output moves during the status read', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = reopenedOutputFixture();
  let statusReads = 0;
  Object.defineProperty(ui.node.data, 'Status', {
    get() {
      const readingMenuStatus = ++statusReads === 2;
      return Promise.resolve().then(() => {
        if (readingMenuStatus) ui.outputs.unshift({ FType: 1, FSubType: 0 });
        return 2;
      });
    },
  });
  const { runtime, run } = outputRuntime(ui, t);

  const result = await run();

  assert.deepEqual(ui.gestures, ['port menu']);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.equal(runtime.hasUnsettledWork(), true);
});

test('Dock refuses an active node before opening its port menu', async () => {
  const ui = outputFixture();
  ui.node.data.Status = 4;
  const result = await runOperation(ui);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(ui.gestures, []);
});

test('Dock refuses ambiguous native output ports before any click', async () => {
  const ui = outputFixture();
  const ports = ui.node.FPorts[0].FCollection;
  ports.push({ ...ports[0], FGuid: 'other-port' });
  const result = await runOperation(ui);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /Ambiguous variable output port/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, []);
});

test('Dock closes the wizard but withholds success if a definition changed after Cancel', async () => {
  const ui = outputFixture({
    afterCancel: records => { records[0].data.DisplayName = 'Changed'; },
  });
  const result = await runOperation(ui);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /definitions could not be verified/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure', 'add', 'cancel', 'close', 'confirm close']);
});

for (const [reason, afterCancel] of [
  ['a row is missing', records => records.pop()],
  ['a row property changed', records => { records[0].data.DisplayName = 'Changed'; }],
  ['rows are reordered', records => records.reverse()],
  ['a row link changed', records => { records[0].data.ConnectedRecord = records[1]; }],
  ['the local collection disagrees with the count', (_, store) => {
    store.getData().items = store.getData().items.slice(1);
  }],
  ['the source contains a filtered-out row', (records, store) => {
    store.getData().getSource().items = [...records, { isModel: true, data: { ID: 4, Name: 'Hidden' } }];
  }],
  ['the store has reloaded twice', (_, store) => { store.loadCount++; }],
  ['the total exceeds the single Add increment', (_, store) => { store.getTotalCount = () => 5; }],
  ['the grid was removed', (_, _store, grid) => grid.remove()],
]) {
  test('Dock withholds success after Cancel when ' + reason, async () => {
    const ui = outputFixture({
      staleAddTotal: true,
      afterCancel(records, store, grid) {
        store.loadCount++;
        afterCancel(records, store, grid);
      },
    });
    const result = await runOperation(ui);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.match(result.error.message, /definitions could not be verified/);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(ui.gestures, inspectGestures);
  });
}

test('Dock closes and withholds success if the store keeps loading after Cancel', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({
    staleAddTotal: true,
    afterCancel: (_, store) => { store.isLoading = () => true; },
  });
  let waitedForLoad = false;
  ui.page.waitForTimeout = async ms => {
    if (ui.gestures.at(-1) === 'cancel') waitedForLoad = true;
    t.mock.timers.tick(ms);
  };
  const result = await runOperation(ui);
  assert.equal(waitedForLoad, true);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /definitions could not be verified/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, inspectGestures);
});

test('Dock reserves time for Close and server rollback when the output table stays masked', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const end = Promise.withResolvers();
  let mask, closedAt, returnedAt;
  const ui = outputFixture({
    endOperation: end.promise,
    staleAddTotal: true,
    afterCancel(_, store, grid) {
      store.isLoading = () => true;
      mask = addTableLoadMask(ui, grid);
    },
    afterClose() {
      closedAt = Date.now();
      mask.remove();
    },
  });
  ui.page.waitForTimeout = async ms => {
    t.mock.timers.tick(ms);
    if (ui.controller.Node.data.node === ui.workflow) {
      returnedAt = Date.now();
      end.resolve();
    }
  };
  const result = await runOperation(ui);
  assert.ok(closedAt >= start + 1000 && closedAt < start + 2000, JSON.stringify(result));
  assert.ok(returnedAt > closedAt && returnedAt < start + 2000);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /definitions could not be verified/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, inspectGestures);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
});

test('Dock confirms the stock Close dialog with the same local table mask still visible', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({
    afterCancel(_, store, grid) {
      store.isLoading = () => true;
      addTableLoadMask(ui, grid);
    },
  });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await runOperation(ui);
  assert.deepEqual(ui.gestures, inspectGestures, JSON.stringify(result));
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(ui.controller.Node.data.node, ui.workflow);
});

test('Dock leaves the wizard alone when a mask with the same table tid belongs to a different grid', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const ui = outputFixture({
    afterCancel(_, store) {
      store.isLoading = () => true;
      const otherGrid = ui.addElement(ui.document.body, 'div', { tid: 'other-grid' });
      addTableLoadMask(ui, otherGrid);
    },
  });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await runOperation(ui);
  assert.equal(Date.now(), start + 2000);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, inspectGestures.slice(0, 4));
  assert.notEqual(ui.controller.Node.data.node, ui.workflow);
});

test('Dock refuses confirmation if a global mask appears after Close', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({
    afterCancel(_, store, grid) {
      store.isLoading = () => true;
      addTableLoadMask(ui, grid);
    },
    afterClose() {
      ui.addElement(ui.document.body, 'div', { className: 'x-mask' });
    },
  });
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await runOperation(ui);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(ui.gestures, inspectGestures.slice(0, 5));
  assert.notEqual(ui.controller.Node.data.node, ui.workflow);
  assert.equal(ui.globals.bg.EndOperationExNotify, ui.originalEndOperation);
});

function addTableLoadMask(ui, grid) {
  const mask = ui.addElement(grid, 'div', {
    tid: gridTid + ';tbl;loadmask',
    className: 'x-component x-border-box x-mask x-component-default',
    ext: { $className: 'Ext.LoadMask' },
  });
  mask.rect = { ...grid.rect };
  return mask;
}

test('Dock refuses Add if the initial store total indicates missing definitions', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ui = outputFixture({ staleAddTotal: true });
  ui.store.getTotalCount = () => 4;
  ui.page.waitForTimeout = async ms => t.mock.timers.tick(ms);
  const result = await runOperation(ui);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure', 'close', 'confirm close']);
});

test('Dock closes a different wizard for the same port without opening its Add form', async () => {
  const ui = outputFixture({ wizardTid: base + ';DerivedVariablesMappingEngineOutputPortWizard' });
  const result = await runOperation(ui);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(ui.gestures, ['port menu', 'configure', 'close', 'confirm close']);
});

async function runOperation(ui) {
  const op = findStudioOp('dock_variables_output_form');
  assert.ok(op, 'Dock must expose the derived output Add-form inspection');
  const prepared = op.prepare(request, ui.workspaceContext);
  const code = op.browserCode({
    ...prepared.browserTask, operationId: request.operation_id, deadline: Date.now() + 2000,
  });
  const result = await Function('page', 'return ' + code)(ui.page);
  op.validateReceipt(prepared, result);
  return result;
}

function reopenedOutputFixture(options) {
  const ui = outputFixture(options);
  const [outputs] = ui.node.FPorts;
  const [port] = outputs.FCollection;
  delete port.FPortIndex;
  ui.node.FPorts = [{ FCollection: [] }, outputs];
  return { ...ui, outputs: outputs.FCollection, port };
}

function outputFixture({
  afterCancel = () => {}, wizardTid = formTid, endOperation = Promise.resolve(), invokeEndOperation = true,
  staleAddTotal = false, afterClose = () => {}, readableForm = true,
  foreignEndOperation = Promise.resolve(), beforeWizardCancellation = () => {},
  configureOutput = openWizard => openWizard(),
} = {}) {
  const ui = createStudioFixture();
  ui.globals.Date = Date;
  ui.page.evaluate = async code => structuredClone(await runInNewContext(code, ui.globals));
  const { document, controller, workflow } = ui;
  const bg = ui.globals.bg;
  const app = bg.app;
  const nativeResult = Object.assign(endOperation, { done() { endOperation.catch(() => {}); } });
  let wizardCookie;
  const originalEndOperation = bg.EndOperationExNotify = function (assist, cookie, delegate, cancel) {
    assert.equal(this, bg);
    assert.deepEqual([assist, delegate, cancel], ['assist', 'delegate', true]);
    const result = cookie === wizardCookie ? nativeResult : foreignEndOperation;
    cookie.value = null;
    return result;
  };
  const cancelForeignOperation = () => {
    const cookie = { value: {} };
    const completion = bg.EndOperationExNotify('assist', cookie, 'delegate', true);
    assert.equal(completion, foreignEndOperation);
    assert.equal(cookie.value, null);
  };
  const model = controller.FController;
  const canvas = ui.addElement(document.body, 'div', { tid: 'MF;TF-1;ModelForm;cmpDiagram' });
  canvas.rect = { x: 200, y: 120, width: 400, height: 300 };
  canvas.scrollLeft = canvas.scrollTop = 0;
  const nodeTid = 'MF;TF-1;ModelForm;cmpDiagram;Graph;Calc';
  const body = ui.addElement(canvas, 'div', { tid: nodeTid });
  body.rect = { x: 300, y: 170, width: 80, height: 30 };
  const drawing = ui.addElement(canvas, 'div', { tid: nodeTid + ';Output_Var-0' });
  drawing.rect = { x: 375, y: 181, width: 10, height: 10 };
  const node = { FGuid: 'node-1', FLocked: false, FCell: {}, data: { Status: 2 } };
  const port = {
    FGuid: 'port-1', FPortIndex: 0, FType: 1, FSubType: 3, parent: node,
    FCell: { parent: node.FCell }, data: {},
  };
  node.FPorts = [{ FCollection: [port] }];
  const graph = {
    container: canvas,
    view: { getState: cell => ({ shape: { node: cell === node.FCell ? body : drawing } }) },
    getCellAt: (x, y) => x === 180 && y === 66 ? port.FCell : null,
  };
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: [node] } };
  const gadgets = new Map();
  const gestures = [];
  const names = staleAddTotal ? ['Result', 'Other', 'Last'] : ['Result', 'Other'];
  const records = names.map((Name, ID) => ({
    isModel: true, data: { ID, Name, DisplayName: Name, DataType: 5, UsageType: 0, GroupField: '' },
  }));
  const store = ui.makeStore(records);
  store.getData().items = store.getData().getSource().items = records;
  let totalCount = records.length;
  store.getTotalCount = () => totalCount;
  let selected = [];
  let root, form, grid;
  const button = (parent, tid, gesture, click, ext = {}) => {
    const el = ui.addElement(parent, 'button', { tid, ext });
    el.rect = { x: 450, y: 500 + gadgets.size * 26, width: 90, height: 24 };
    gadgets.set(el, () => {
      gestures.push(gesture);
      click();
    });
    return el;
  };
  const openEditor = () => {
    if (staleAddTotal) {
      records.push({ isModel: true, data: { ID: 3, Name: 'VAR4' } });
      totalCount = records.length;
    }
    const editor = ui.addElement(document.body, 'div', {
      tid: 'EditVariableForm', className: 'x-window', ext: { $className: 'bg.wizards.variables.view.EditVariableForm' },
    });
    for (const [field, value] of Object.entries({
      edtName: readableForm ? 'VAR1' : null, edtDisplayName: 'VAR1', cbxDataType: 5, cbxUsageType: 0, edtDescription: '',
    })) ui.addElement(editor, 'div', { tid: 'EditVariableForm;' + field, ext: { getValue: () => value } });
    button(editor, 'EditVariableForm;btnCancel', 'cancel', () => {
      editor.remove();
      if (staleAddTotal) records.pop();
      afterCancel(records, store, grid);
    });
    button(editor, 'EditVariableForm;btnApply', 'apply', () => assert.fail('Unexpected Apply'));
  };
  const closeWizard = () => {
    const confirm = ui.showCloseConfirm(root);
    afterClose(confirm);
    const yes = confirm.yesButton;
    yes.rect = { x: 780, y: 320, width: 60, height: 26 };
    gadgets.set(yes, () => {
      gestures.push('confirm close');
      confirm.dialog.remove();
      confirm.mask.remove();
      root.remove();
      controller.Node.data.node = workflow;
      controller.FController = model;
      canvas.style.display = '';
      node.FLocked = false;
      beforeWizardCancellation();
      if (invokeEndOperation) {
        const completion = bg.EndOperationExNotify('assist', wizardCookie, 'delegate', true);
        assert.equal(completion, nativeResult);
        completion.done();
      }
    });
  };
  const openWizard = () => {
    canvas.style.display = 'none';
    node.FLocked = true;
    root = ui.addWizard();
    form = ui.addElement(root, 'div', { tid: wizardTid });
    const nodeTree = { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data };
    const portTree = { ParentNode: { ParentNode: nodeTree }, FModelNodePort: port.data };
    controller.Node.data.node = Object.assign(new app.WizardTreeNode(), { ParentNode: portTree });
    wizardCookie = { value: {} };
    const configureCookie = wizardCookie.value;
    class WizardModelComponentForm {
      get ConfigureCookie() { return configureCookie; }
    }
    controller.FController = Object.assign(new WizardModelComponentForm(), {
      FView: { el: { dom: root } }, FModelSocket: {},
    });
    grid = ui.addElement(form, 'div', {
      tid: gridTid,
      ext: { getStore: () => store, getSelectionModel: () => selection },
    });
    button(form, formTid + ';btnAddMappingColumn', 'add', openEditor);
    for (const [suffix, disabled] of [['Edit', false], ['Clone', false], ['MoveUp', true], ['MoveDown', false]]) {
      const tid = suffix.startsWith('Move') ? 'btnMoveMappingColumn' + suffix.slice(4) : 'btn' + suffix + 'MappingColumn';
      ui.addElement(form, 'button', { tid: formTid + ';' + tid, ext: { isDisabled: () => disabled || !selected.length } });
    }
    button(root, base + ';btnClose', 'close', closeWizard);
    button(root, base + ';btnDone', 'done', () => assert.fail('Unexpected Done'));
  };
  const selection = {
    select: record => { selected = [record]; },
    getSelection: () => selected,
  };
  ui.page.mouse = { click(x, y, options) {
    const target = document.elementFromPoint(x, y);
    if (target === drawing && options?.button === 'right') {
      gestures.push('port menu');
      const menu = ui.addElement(document.body, 'div', { tid: 'mn', className: 'x-menu', ext: {} });
      model.FPortContextMenu = ui.components.get(menu.id);
      model.FCurrentPortMenu = port;
      button(menu, 'mn;mniConfigurePort', 'configure', () => {
        menu.remove();
        configureOutput(openWizard);
      });
      return;
    }
    assert.ok(gadgets.has(target), 'Unexpected Studio click');
    gadgets.get(target)();
  } };
  return { ...ui, gestures, records, store, node, originalEndOperation, cancelForeignOperation };
}
