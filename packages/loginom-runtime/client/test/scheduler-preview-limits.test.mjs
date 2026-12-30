import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const guid = '11111111-2222-4333-8444-000000000001';
const job = {user_name: 'analyst', guid};
const panelTid = 'MF;TF-2;SchedulerForm';
const windowTid = 'MF;ModalWindow_JobEditor';
const editorTid = windowTid + ';JobEditor';
const wantedMessage = 'Значение тайм-аута остановки должно быть положительным';

function fixture({stopEnabled = false, teach = false, readOnly = false, dialogMessage = wantedMessage,
  cancelChangesHistory = false, mutateSaveOnInput = false, autoZero = true, enableApply = true,
  fieldError = wantedMessage} = {}) {
  const fx = createStudioFixture({packagePath: '/analyst/example.lgp', readOnly});
  const {document, addElement, components, makeStore, card} = fx;
  const panel = addElement(document.body, 'div', {tid: panelTid, ext: {$className: 'bg.app.scheduler.view.SchedulerForm'}});
  card.el = {dom: panel};
  const counts = {open: 0, cancel: 0, apply: 0, run: 0};
  const acknowledgements = [];
  const entered = [];
  let selection = [];
  let position = 0;
  let advanceStudio;
  fx.page.waitForTimeout = async ms => {
    if (advanceStudio) advanceStudio();
    else await new Promise(resolve => setTimeout(resolve, ms));
  };
  function element(parent, tag, props) {
    const el = addElement(parent, tag, props);
    const i = position++ % 60;
    el.rect = {x: 150 + 125 * Math.floor(i / 18), y: 55 + 30 * (i % 18), width: 110, height: 24};
    return el;
  }
  function button(parent, tid, click, text) {
    const el = element(parent, 'button', {tid, text, ext: {}});
    el.click = click;
    return el;
  }

  const record = {data: {Guid: guid, UserName: job.user_name, Caption: 'Example task', PackageFileName: 'analyst/example.lgp',
    NodeKey: '', Enabled: true, leaf: true}};
  const root = {isRoot: () => true, childNodes: [record], data: {loaded: true}};
  element(panel, 'div', {tid: panelTid + ';trpJobs', ext: {
    getStore: () => ({...makeStore([]), getRoot: () => root}),
    getSelectionModel: () => ({getSelection: () => selection, select: records => { selection = records; }}),
  }});
  button(panel, panelTid + ';btnRun', () => { counts.run++; });
  button(panel, panelTid + ';btnEdit', () => {
    counts.open++;
    const modal = element(document.body, 'div', {tid: windowTid, className: 'x-window',
      ext: {$className: 'bg.ext.view.ModalWindow'}});
    const editor = element(modal, 'div', {tid: editorTid, ext: {$className: 'bg.app.scheduler.view.JobEditor'}});
    for (const id of ['t.br;tb', 'tabTriggers', 'tabSchedule', 'pnlTriggers;t.br;tb',
      'tabStartOnServerStartup', 't.br;tb-1', 't.br;tb-2']) button(editor, editorTid + ';' + id, () => {});
    const values = {cbxPackageFileName: record.data.PackageFileName, edtNodeKey: record.data.NodeKey,
      edtCaption: record.data.Caption, edtDescription: 'Example', chkEnabled: true,
      edtStartTime: null, edtEndTime: null, chkRepeat: false, chkStartIfMissedSchedule: false, edtPeriodCount: 1,
      cbbPeriodType: 5, chkStartOnServerStartup: false, chkSkipOverlappedExecution: true, chkTeach: teach,
      chkSavePackage: true, chkStopTimeout: stopEnabled, edtStopTimeoutCount: stopEnabled ? 5 : 1,
      cbbStopTimeoutUnit: stopEnabled ? 3 : 4,
      cbxDeactivateUpstreamOnCompletion: 0};
    let applyReady = false;
    let blankError;
    function numberField(id, minimum) {
      const field = element(editor, 'input', {tid: editorTid + ';' + id, ext: {}});
      field.value = String(values[id]);
      field.focus = () => { document.activeElement = field; };
      field.blur = () => {
        if (id === 'edtStopTimeoutCount' && /[,.]/.test(field.value))
          field.value = String(Math.round(Number.parseFloat(field.value)));
        values[id] = field.value === '' ? null : Number(field.value);
        document.activeElement = null;
        if (id === 'edtStopTimeoutCount' && field.value === '' && autoZero) {
          advanceStudio = () => {
            field.value = '0';
            values[id] = 0;
            blankError = fieldError;
            advanceStudio = () => {
              applyReady = enableApply;
              advanceStudio = undefined;
            };
          };
        }
      };
      field.dispatchEvent = event => {
        assert.equal(event.type, 'input');
        assert.equal(document.activeElement, field);
        entered.push(field.value);
        if (mutateSaveOnInput) values.chkSavePackage = false;
      };
      Object.assign(components.get(field.id), {inputEl: {dom: field}, getRawValue: () => field.value,
        ...(id === 'edtStopTimeoutCount' ? {decimalSeparator: '.', allowDecimals: false, decimalPrecision: 2} : {}),
        getValue: () => values[id], isDisabled: () => minimum === 1 && !values.chkStopTimeout,
        getErrors: () => field.value === '' ? minimum === 0 ? ['Обязательное поле'] : [] :
          id === 'edtStopTimeoutCount' && blankError ? [blankError] :
            values[id] < minimum || values[id] > 2147483647 ? ['За пределами диапазона'] : []});
    }
    values.edtHistoryCount = cancelChangesHistory && counts.cancel ? 999 : 1000;
    for (const id of Object.keys(values)) {
      if (id === 'edtHistoryCount' || id === 'edtStopTimeoutCount') {
        numberField(id, id === 'edtHistoryCount' ? 0 : 1);
        continue;
      }
      const field = element(editor, 'input', {tid: editorTid + ';' + id, ext: {getValue: () => values[id]}});
      const component = components.get(field.id);
      if (id === 'chkStopTimeout') component.setValue = value => { values[id] = value; };
      if (id === 'cbbStopTimeoutUnit') {
        const labels = {2: 'секунд', 3: 'минут', 4: 'часов', 5: 'дней'};
        const options = Object.entries(labels).map(([code, text]) => ({data: {Value: Number(code), text}}));
        const nodes = new Map();
        const picker = {getStore: () => ({getRange: () => options}), getNode: record => nodes.get(record),
          getRecord: node => [...nodes].find(([, el]) => el === node)?.[0]};
        Object.assign(component, {isDisabled: () => !values.chkStopTimeout, getPicker: () => picker,
          getRawValue: () => labels[values[id]]});
        button(editor, editorTid + ';' + id + ';trg_picker', () => {
          component.isExpanded = true;
          const list = element(document.body, 'div', {tid: editorTid + ';' + id + ';boundlist'});
          for (const option of options) nodes.set(option, button(list, undefined, () => {
            values[id] = option.data.Value;
            component.isExpanded = false;
            list.remove();
          }, option.data.text));
        });
      }
    }
    for (const id of ['grdStartAfterJobs', 'grdVariables'])
      element(editor, 'div', {tid: editorTid + ';' + id, ext: {getStore: () => makeStore([])}});

    const apply = button(modal, windowTid + ';btnApply', () => {
      counts.apply++;
      assert.equal(applyReady, true);
      assert.equal(values.chkStopTimeout, true);
      assert.equal(values.edtStopTimeoutCount, 0);
      if (!dialogMessage) return;
      const box = element(document.body, 'div', {tid: 'msgbox-12', className: 'x-window x-message-box',
        ext: {xtype: 'messagebox'}});
      element(box, 'div', {tid: 'msgbox-12;p.h;p.t', text: 'Loginom 7.4.2'});
      element(box, 'div', {tid: 'msgbox-12;cnt;cnt;MessagesView', text: dialogMessage});
      button(box, 'msgbox-12;tlb;ok', () => {
        acknowledgements.push(dialogMessage);
        box.remove();
      }, 'OK');
    });
    components.get(apply.id).isDisabled = () => !applyReady;
    button(modal, windowTid + ';btnCancel', () => {
      counts.cancel++;
      advanceStudio = undefined;
      modal.remove();
    });
  });

  fx.globals.Event = Event;
  const runtime = createActionRuntime({...fx.workspaceContext, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, fx.globals)(fx.page)});
  let requestNo = 0;
  async function run(parameters) {
    const op = findStudioOp('dock_scheduler_preview_limits');
    assert.ok(op, 'The preview must be available from the scheduler registry');
    try {
      return await runtime.runStudioOp(op, {operation_id: 'limits-' + ++requestNo, document_id: 'doc-1',
        workflow_id: 'wf-1', job, ...parameters});
    } catch (error) {
      return runtime.requestFailure(error);
    }
  }
  return {run, counts, entered, acknowledgements};
}

function success(result) {
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.restored, true);
  return result.output;
}

test('SCHED-155 sends literal history input to Studio, reports blur validation and discards every draft', async () => {
  const f = fixture();
  for (const [input, value, errors] of [
    ['0', 0, []],
    ['2147483647', 2147483647, []],
    ['', null, ['Обязательное поле']],
    ['-1', -1, ['За пределами диапазона']],
    ['2147483648', 2147483648, ['За пределами диапазона']],
  ]) {
    const output = success(await f.run({mode: 'history_count', input}));
    assert.equal(output.original.history_count, 1000);
    assert.deepEqual(output.number, {input, raw: input, value, errors, valid: errors.length === 0});
  }
  assert.deepEqual(f.entered, ['0', '2147483647', '', '-1', '2147483648']);
  assert.deepEqual(f.counts, {open: 10, cancel: 10, apply: 0, run: 0});
});

test('SCHED-163/167 observes both dependent controls and retains five minutes during a draft-only toggle', async () => {
  const state = (enabled, count, unit) => ({enabled, count, unit, count_available: enabled, unit_available: enabled});
  const off = fixture();
  const enabled = success(await off.run({mode: 'timeout_toggle'}));
  assert.deepEqual(enabled.timeout, {before: state(false, 1, 4), enabled: state(true, 1, 4)});
  const on = fixture({stopEnabled: true});
  const cycled = success(await on.run({mode: 'timeout_toggle'}));
  assert.deepEqual(cycled.timeout, {before: state(true, 5, 3), disabled: state(false, 5, 3), reenabled: state(true, 5, 3)});
  for (const f of [off, on]) assert.deepEqual(f.counts, {open: 2, cancel: 2, apply: 0, run: 0});
});

test('SCHED-165 returns Studio rounding and errors with picker values selected by code', async () => {
  const f = fixture();
  for (const [input, unit, value, valid] of [
    ['1', 2, 1, true], ['2147483647', 5, 2147483647, true], ['1,5', 3, 2, true],
    ['1.5', undefined, 2, true], ['0', 4, 0, false], ['-1', undefined, -1, false],
    ['2147483648', undefined, 2147483648, false],
  ]) {
    const output = success(await f.run({mode: 'timeout_count', input, ...(unit ? {unit} : {})}));
    assert.equal(output.timeout.draft.unit, unit ?? 4);
    assert.deepEqual(output.number, {input, raw: String(value), value, valid,
      errors: valid ? [] : ['За пределами диапазона']});
  }
  assert.deepEqual(f.entered, ['1', '2147483647', '1.5', '1.5', '0', '-1', '2147483648']);
  assert.deepEqual(f.counts, {open: 14, cancel: 14, apply: 0, run: 0});
});

test('SCHED-166 waits for Studio to set zero and enable Apply before probing rejection once', async () => {
  const f = fixture({stopEnabled: true});
  const output = success(await f.run({mode: 'blank_timeout_refusal'}));
  assert.deepEqual(output.number, {input: '', raw: '', value: null, valid: true, errors: []});
  assert.deepEqual(output.refusal, {message: wantedMessage, after_ack_count: 0, editor_remained_open: true, apply_clicks: 1});
  assert.equal(output.original.stop_timeout_count, 5);
  assert.deepEqual(f.entered, ['']);
  assert.deepEqual(f.acknowledgements, [wantedMessage]);
  assert.deepEqual(f.counts, {open: 2, cancel: 2, apply: 1, run: 0});
});

test('SCHED-166 refuses Apply when an original neighboring execution setting is unreadable', async () => {
  const f = fixture({stopEnabled: true, teach: null});
  const result = await f.run({mode: 'blank_timeout_refusal'});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /original scheduler settings/i);
  assert.equal(f.counts.apply, 0);
  assert.equal(f.counts.cancel, 2);
});

test('SCHED-166 cancels without Apply if Studio never reaches the exact ready state', async () => {
  await Promise.all([{autoZero: false}, {enableApply: false}, {fieldError: wantedMessage + '.'}]
    .map(async setup => {
      const f = fixture({stopEnabled: true, ...setup});
      const result = await f.run({mode: 'blank_timeout_refusal'});
      assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.match(result.error?.message, /timed out waiting for Studio to set an invalid zero timeout and enable Apply/i);
      assert.deepEqual(f.entered, ['']);
      assert.deepEqual(f.counts, {open: 2, cancel: 2, apply: 0, run: 0});
    }));
});

test('SCHED-166 refuses read-only, foreign and disabled tasks or an adjacent setting changed during input', async () => {
  const cases = [
    {setup: {readOnly: true}, problem: /writable prepared/i, opens: 0},
    {setup: {}, parameters: {job: {...job, user_name: 'other'}}, problem: /owned by the signed-in user/i, opens: 0},
    {setup: {}, problem: /originally enabled timeout/i, opens: 2},
    {setup: {stopEnabled: true, mutateSaveOnInput: true}, problem: /the editor changed/i, opens: 2},
  ];
  for (const {setup, parameters, problem, opens} of cases) {
    const f = fixture(setup);
    const result = await f.run({mode: 'blank_timeout_refusal', ...parameters});
    assert.notEqual(result.status, 'SUCCEEDED');
    assert.match(result.error?.message, problem);
    assert.deepEqual(f.counts, {open: opens, cancel: opens, apply: 0, run: 0});
  }
});

test('ordinary empty timeout preview stays draft-only and a different Apply message is left open', async () => {
  const f = fixture({stopEnabled: true, dialogMessage: wantedMessage + '. Другая ошибка'});
  const ordinary = success(await f.run({mode: 'timeout_count', input: ''}));
  assert.deepEqual(ordinary.number, {input: '', raw: '', value: null, valid: true, errors: []});
  assert.equal(f.counts.apply, 0);

  const unexpected = await f.run({mode: 'blank_timeout_refusal'});
  assert.equal(unexpected.status, 'AMBIGUOUS');
  assert.equal(unexpected.effect_possible, true);
  assert.equal(unexpected.cleanup_complete, false);
  assert.match(unexpected.error.message, /another Studio message/i);
  assert.deepEqual(f.acknowledgements, []);
  assert.deepEqual(f.counts, {open: 3, cancel: 2, apply: 1, run: 0});
});

test('SCHED-166 reports uncertainty when Apply leaves only the inline error', async () => {
  const f = fixture({stopEnabled: true, dialogMessage: ''});
  const result = await f.run({mode: 'blank_timeout_refusal'});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(f.acknowledgements, []);
  assert.deepEqual(f.counts, {open: 1, cancel: 0, apply: 1, run: 0});
});

test('the preview refuses success when reopened adjacent settings differ after Cancel', async () => {
  const f = fixture({stopEnabled: true, cancelChangesHistory: true});
  const result = await f.run({mode: 'timeout_count', input: '1,5'});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /reopened scheduler settings differ/i);
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(f.counts, {open: 2, cancel: 2, apply: 0, run: 0});
});
