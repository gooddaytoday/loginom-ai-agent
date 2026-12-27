import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {schedulerDestination} from '../lib/studio-ops/scheduler-jobs-navigation.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const prefix = 'MF;TF-2;SchedulerForm';
const ownGuid = '{6F6F1F1E-AA11-4033-9856-000000000001}';
const emptyGuid = '00000000-0000-0000-0000-000000000000';
const otherGuid = '{6F6F1F1E-AA11-4033-9856-000000000002}';

function job(Guid, UserName = 'analyst') {
  return {data: {Guid, UserName, Caption: 'Same label', leaf: true, Enabled: false,
    PackageFileName: '/analyst/example.lgp', NodeKey: '', NodeGuid: '', NodeName: '',
    LastStartTime: new Date(0), NextStartTime: new Date(NaN), Missing: false}};
}

function scheduler(records, {loaded = true, packagePath = null} = {}) {
  const fixture = createStudioFixture({packagePath});
  const evaluate = fixture.page.evaluate;
  fixture.page.evaluate = async (code, arg) => typeof code === 'string'
    ? structuredClone(await runInNewContext(code, fixture.globals))
    : evaluate(code, arg);
  const {addElement, document, main, card, makeStore, tab} = fixture;
  const panel = addElement(document.body, 'div', {tid: prefix,
    ext: {$className: 'bg.app.scheduler.view.SchedulerForm'}});
  const schedulerCard = {el: {dom: panel}};
  const root = {isRoot: () => true, childNodes: records, data: {loaded, expanded: false}};
  const selected = [];
  const store = {...makeStore([]), getRoot: () => root};
  const tree = addElement(panel, 'div', {tid: prefix + ';trpJobs', ext: {
    $className: 'Ext.tree.Panel', getStore: () => store,
    getSelectionModel: () => ({getSelection: () => selected}),
  }});
  const tabButton = addElement(document.body, 'button', {tid: 'MF;Workspace;t.br;tb-2'});
  tabButton.rect.x = 1140;
  Object.assign(schedulerCard, {tab: {el: {dom: tabButton}}});
  function activateScheduler() {
    tab.classList.remove('x-tab-active');
    tabButton.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => schedulerCard;
  }
  tabButton.click = activateScheduler;
  activateScheduler();
  tab.click = () => {
    tabButton.classList.remove('x-tab-active');
    tab.classList.add('x-tab-active');
    main.Items.Workspace.getActiveTab = () => card;
  };
  return {...fixture, panel, root, selected, store, tree, activateScheduler};
}

async function runWholePackage(fixture, command, params, execute = code => runInNewContext(code, fixture.globals)(fixture.page)) {
  const runtime = createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()}, execute,
  });
  try {
    return await runtime.runStudioOp(findStudioOp('dock_scheduler_jobs'), {
      operation_id: 'whole-package', document_id: 'doc-1', workflow_id: 'wf-1',
      command, whole_package: true, ...params,
    });
  } catch (error) {
    return runtime.requestFailure(error);
  }
}

async function run(fixture, command = 'list', params = {}) {
  const op = findStudioOp('dock_scheduler_jobs');
  assert.ok(op?.enabled({userProfile: true}));
  assert.equal(op.mutates_package, false);
  const {browserTask} = op.prepare({
    operation_id: 'jobs-1', document_id: 'doc-1', workflow_id: 'wf-1', command, ...params,
  }, fixture.workspaceContext);
  const code = op.browserCode({...browserTask, operationId: 'jobs-1', deadline: Date.now() + 1200});
  const receipt = await Function('page', 'return ' + code)(fixture.page);
  op.validateReceipt({parameters: browserTask.parameters, checkpoint: browserTask}, receipt);
  return receipt;
}

test('entry_source is documented for job creation and rejected on open and list', async () => {
  const op = findStudioOp('dock_scheduler_jobs');
  const fixture = scheduler([]);
  let browserCalls = 0;
  const runtime = createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()}, execute: () => { browserCalls++; }});
  for (const command of ['open', 'list']) {
    const result = await runtime.runStudioOp(op, {operation_id: 'jobs-' + command, document_id: 'doc-1',
      workflow_id: 'wf-1', command, entry_source: 'scheduler'}).catch(error => runtime.requestFailure(error));
    assert.equal(result.error?.code, 'REQUEST_REJECTED');
    assert.equal(result.effect_possible, false);
  }
  assert.equal(browserCalls, 0);
  assert.match(op.tool.inputSchema.properties.entry_source.description ?? '',
    /only for create or cancel_add; omit on open, list/i);
});

test('reads distinct task addresses in a collapsed, loaded tree', async () => {
  const {output, status} = await run(scheduler([job(ownGuid), job(otherGuid, 'other')]));
  assert.equal(status, 'SUCCEEDED');
  assert.equal(output.complete, true);
  assert.equal(output.expanded, false);
  assert.deepEqual(output.items.map(({guid, user_name}) => [guid, user_name]),
    [[ownGuid, 'analyst'], [otherGuid, 'other']]);
  assert.equal(output.items[0].last_start_time, null);
  assert.equal(output.items[0].next_start_time, null);
});

for (const [command, covered] of [['collapse', false], ['expand', false], ['collapse', true]]) {
  test(`LAB-6874 ${command} scrolls to the root expander${covered ? ' and refuses an overlay' : ''}`, async () => {
    const records = [job(ownGuid), job(otherGuid)];
    const fixture = scheduler(records);
    const {addElement, document, root, components, tree} = fixture;
    const startedExpanded = command === 'collapse';
    root.data.expanded = startedExpanded;
    const expander = addElement(tree, 'span', {tid: prefix + ';colCaption_Все_задачи;TreeExpander'});
    expander.rect = {x: 150, y: -89, width: 18, height: 18};
    const visibleRect = {...expander.rect, y: 30};
    const hit = document.elementFromPoint.bind(document);
    document.elementFromPoint = (x, y) => y < 0 ? null : hit(x, y);
    let ensured;
    components.get(tree.id).getView = () => ({ensureVisible: record => { ensured = record; }});
    expander.scrollIntoView = () => { expander.rect = visibleRect; };
    if (covered) addElement(document.body, 'div').rect = {...visibleRect};
    let clicks = 0;
    expander.click = () => {
      clicks++;
      root.data.expanded = !root.data.expanded;
    };
    const receipt = await run(fixture, command);
    if (covered) {
      assert.match(receipt.error?.message ?? '', /The scheduler control is blocked/);
      assert.equal(clicks, 0);
      assert.equal(root.data.expanded, startedExpanded);
    } else {
      assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
      assert.equal(clicks, 1);
      assert.equal(receipt.output.expanded, !startedExpanded);
      assert.deepEqual(receipt.output.items.map(({guid}) => guid), records.map(record => record.data.Guid));
    }
    assert.ok(ensured === root, 'The tree view must reveal the root record');
    assert.equal(expander.rect.y, visibleRect.y);
  });
}

function enterModelNode(fixture, parent = fixture.card.Controller.Node.data.node) {
  class ModelNodeTreeNode {}
  fixture.card.Controller.Node.data.node = Object.assign(new ModelNodeTreeNode(), {ParentNode: parent});
}

test('LAB-6860.3 opens the scheduler from a nested node and reports an unavailable entry separately', async () => {
  const fixture = scheduler([job(ownGuid)]);
  fixture.tab.click();
  const unavailable = await run(fixture, 'open');
  assert.equal(unavailable.status, 'NOT_APPLIED');
  assert.equal(unavailable.error.code, 'SCHEDULER_ENTRY_UNAVAILABLE');
  const button = fixture.addElement(fixture.document.body, 'button', {
    tid: 'MF;cntMain;tlbMainToolbar;btnScheduler', ext: {}, text: 'Планировщик',
  });
  button.rect = {x: 400, y: 30, width: 120, height: 28};
  fixture.page.mouse = {click: async () => fixture.activateScheduler()};
  enterModelNode(fixture);
  const opened = await run(fixture, 'open');
  assert.equal(opened.status, 'SUCCEEDED');
  assert.equal(opened.output.items[0].guid, ownGuid);
});

test('refuses to infer absence from an unloaded group', async () => {
  const outcome = await run(scheduler([], {loaded: false}));
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.equal(outcome.effect_possible, false);
  assert.match(outcome.error.message, /unloaded scheduler branch/);
});

function bindRows(fixture) {
  const rows = new Map();
  const component = fixture.components.get(fixture.tree.id);
  component.getView = () => ({
    getNode: record => rows.get(record),
    getRecord: row => [...rows].find(([, el]) => el === row)?.[0],
  });
  component.getSelectionModel = () => ({
    select(records) {
      fixture.selected.splice(0, fixture.selected.length, ...records);
      for (const [record, row] of rows) {
        row.className = records.includes(record) ? 'x-grid-item-selected' : '';
      }
    },
    getSelection: () => fixture.selected,
  });
  return record => {
    const row = fixture.addElement(fixture.tree, 'div');
    row.rect = {x: 150, y: 30 + 35 * rows.size, width: 120, height: 28};
    rows.set(record, row);
    return row;
  };
}

test('selects by owner and GUID and refuses foreign changes before selecting', async () => {
  const own = job(ownGuid);
  const other = job(otherGuid, 'other');
  const fixture = scheduler([own, other]);
  [own, other].forEach(bindRows(fixture));
  const result = await run(fixture, 'select', {jobs: [{user_name: 'analyst', guid: ownGuid}]});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.selection, [{user_name: 'analyst', guid: ownGuid}]);
  const refusal = await run(fixture, 'disable', {jobs: [{user_name: 'other', guid: otherGuid}]});
  assert.equal(refusal.status, 'NOT_APPLIED');
  assert.equal(refusal.error.code, 'SCHEDULER_ADDRESS_REFUSED');
  assert.deepEqual(fixture.selected, [own]);
});

function mockEditor(fixture, onApply, overrides = {}, buttonName = 'Add', {nodeKeyDisabled = false} = {}) {
  const {addElement, document, panel} = fixture;
  const clickAt = (button, action) => {
    button.rect = {x: 700, y: 30, width: 120, height: 28};
    button.click = action;
  };
  const button = addElement(panel, 'button', {tid: prefix + ';btn' + buttonName, ext: {}});
  const opened = [];
  let applied = 0;
  clickAt(button, () => {
    const win = 'MF;ModalWindow_JobEditor';
    const j = win + ';JobEditor';
    const modal = addElement(document.body, 'div', {tid: win, className: 'x-window', ext: {
      $className: 'bg.ext.view.ModalWindow', modal: true,
    }});
    const editor = addElement(modal, 'div', {tid: j, ext: {$className: 'bg.app.scheduler.view.JobEditor'}});
    const tabs = [
      ['t.br;tb', {cbxPackageFileName: '', edtNodeKey: '', edtCaption: '', edtDescription: '', chkEnabled: true}],
      ['tabTriggers', {edtStartTime: null, edtEndTime: null, chkRepeat: true, chkStartIfMissedSchedule: false,
        edtPeriodCount: 1, cbbPeriodType: 5, chkStartOnServerStartup: false}],
      ['t.br;tb-1', {}],
      ['t.br;tb-2', {chkSkipOverlappedExecution: false, chkTeach: false, chkSavePackage: false, chkStopTimeout: false,
        edtStopTimeoutCount: 1, cbbStopTimeoutUnit: 4, edtHistoryCount: 1000, cbxDeactivateUpstreamOnCompletion: 0}],
      ['tabSchedule', {}], ['pnlTriggers;t.br;tb', {}], ['tabStartOnServerStartup', {}],
    ];
    for (const [tab, fields] of tabs) {
      const control = addElement(editor, 'button', {tid: j + ';' + tab, ext: {}});
      clickAt(control, () => opened.push(tab));
      // Distinct positions keep hit testing independent of markup order.
      control.rect.y += (opened.length + tabs.findIndex(([id]) => id === tab) + 1) * 35;
      for (const [name, value] of Object.entries(fields)) {
        const cmp = {value: overrides[name] ?? value, getValue() { return this.value; }, setValue(value) { this.value = value; }, isValid: () => true};
        if (name === 'edtNodeKey') cmp.disabled = nodeKeyDisabled;
        const field = addElement(editor, 'input', {tid: j + ';' + name, ext: cmp});
        if (overrides.chkRepeat === false && ['edtEndTime', 'edtPeriodCount', 'cbbPeriodType'].includes(name))
          field.style.display = 'none';
      }
    }
    for (const grid of ['grdVariables', 'grdStartAfterJobs']) {
      addElement(editor, 'div', {tid: j + ';' + grid, ext: {getStore: () => fixture.makeStore(overrides[grid] ?? [])}});
    }
    if (overrides.scheduleFilters) {
      addElement(editor, 'div', {tid: j + ';pnlScheduleFilters', ext: {}});
      for (const id of ['edtTimeFilterStart', 'edtTimeFilterEnd']) {
        addElement(editor, 'input', {tid: j + ';' + id, ext: {getValue: () => null}});
      }
      const buttons = [
        ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => 'btn' + day),
        ...Array.from({length: 31}, (_, i) => 'btnDay' + (i + 1)), 'btnLastDayOfMonth',
        ...['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
          'September', 'October', 'November', 'December'].map(month => 'btn' + month),
      ];
      for (const id of buttons) {
        addElement(editor, 'button', {tid: j + ';' + id, ext: {getPressed: () => overrides.scheduleFilters.includes(id)}});
      }
    }
    clickAt(addElement(modal, 'button', {tid: win + ';btnApply', ext: {}}), () => { applied++; onApply?.(modal); });
    const cancel = addElement(modal, 'button', {tid: win + ';btnCancel', ext: {}});
    clickAt(cancel, () => modal.remove());
    cancel.rect.y += 400;
  });
  return {opened, applied: () => applied};
}

test('can cancel a new task after reading all four editor tabs without applying it', async () => {
  const fixture = scheduler([job(ownGuid)]);
  const editor = mockEditor(fixture);
  const result = await run(fixture, 'cancel_add');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.properties.execution.edtHistoryCount, 1000);
  assert.ok(editor.opened.includes('t.br;tb-1'));
  assert.equal(editor.applied(), 0);
  assert.equal(fixture.root.childNodes.length, 1);
});

const editorTid = 'MF;ModalWindow_JobEditor';

for (const regression of ['none', 'draft variable changed', 'saved variable changed', 'saved schedule filter changed', 'saved next start cleared',
  'cancel', 'cancel changed next start']) {
  test('scheduled task metadata and cancellation: ' + regression, async () => {
    const path = '/analyst/example.lgp';
    const record = job(ownGuid);
    const start = '2037-01-19T13:40:00.000Z';
    record.data.NextStartTime = new Date(start);
    const fixture = scheduler([record], {packagePath: path});
    bindRows(fixture)(record);
    const variable = {Name: 'BatchSize', DataType: 4, Value: 12};
    const fields = {
      cbxPackageFileName: path, edtCaption: record.data.Caption,
      edtDescription: 'Original', chkEnabled: false, edtStartTime: start,
      chkStartOnServerStartup: true, chkSavePackage: true, chkStopTimeout: true,
      grdVariables: [{data: variable}],
      grdStartAfterJobs: [{data: {JobGuid: otherGuid, StatusesArray: [3]}}],
      scheduleFilters: ['btnMonday'],
    };
    const editor = mockEditor(fixture, modal => {
      fields.edtDescription = 'Updated';
      if (regression === 'saved variable changed') variable.Value = 13;
      if (regression === 'saved schedule filter changed') fields.scheduleFilters = ['btnTuesday'];
      if (regression === 'saved next start cleared') record.data.NextStartTime = null;
      modal.remove();
    }, fields, 'Edit');
    if (regression === 'draft variable changed') {
      observeStage(fixture, 'editor:set', () => { variable.Value = 13; });
    }
    if (regression === 'cancel changed next start') {
      observeStage(fixture, 'editor:cancel', () => { record.data.NextStartTime = new Date('2030-01-04T10:00:00.000Z'); });
    }
    const command = regression.startsWith('cancel') ? 'cancel_edit' : 'edit';
    const result = await run(fixture, command, {jobs: addresses([record]), description: 'Updated'});
    const status = {
      'draft variable changed': 'NOT_APPLIED', 'saved variable changed': 'AMBIGUOUS', 'saved schedule filter changed': 'AMBIGUOUS',
      'saved next start cleared': 'AMBIGUOUS',
      'cancel changed next start': 'AMBIGUOUS',
    }[regression] ?? 'SUCCEEDED';
    assert.equal(result.status, status, JSON.stringify(result.error));
    assert.equal(editor.applied(), Number(regression === 'none' || regression.startsWith('saved')));
    assert.equal(editorElement(fixture), undefined);
    if (regression === 'saved next start cleared') {
      assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
      assert.match(result.error.message, /next start time/i);
    }
    if (regression === 'cancel') {
      assert.equal(result.output.items[0].next_start_time, start);
      assert.equal(result.output.properties.main.description, 'Original');
      assert.equal(result.output.draft.main.description, 'Updated');
    }
  });
}

function editorElement(fixture, suffix = '') {
  return fixture.document.querySelectorAll(`[data-tid="${editorTid}${suffix}"]`)[0];
}

test('one-time schedule survives inspect, cancel_edit and metadata-only edit', async () => {
  const record = job(ownGuid);
  const start = '2037-01-19T13:40:00.000Z';
  record.data.NextStartTime = new Date(start);
  const fixture = scheduler([record], {packagePath: record.data.PackageFileName});
  bindRows(fixture)(record);
  const fields = {
    cbxPackageFileName: record.data.PackageFileName, edtCaption: record.data.Caption,
    edtDescription: 'Original', chkEnabled: false, edtStartTime: new Date(start), chkRepeat: false,
    chkStartOnServerStartup: true, chkStopTimeout: true,
    grdVariables: [{data: {Name: 'BatchSize', DataType: 4, Value: 12}}],
    grdStartAfterJobs: [{data: {JobGuid: otherGuid, StatusesArray: [3]}}],
    scheduleFilters: ['btnMonday'],
  };
  const editor = mockEditor(fixture, modal => {
    for (const id of ['edtCaption', 'edtDescription']) {
      const field = editorElement(fixture, ';JobEditor;' + id);
      fields[id] = fixture.components.get(field.id).getValue();
    }
    record.data.Caption = fields.edtCaption;
    modal.remove();
  }, fields, 'Edit');
  const jobs = addresses([record]);
  const original = await run(fixture, 'inspect', {jobs});
  assert.equal(original.status, 'SUCCEEDED', JSON.stringify(original.error));
  const {properties} = original.output;
  assert.deepEqual(properties.schedule, {
    edtStartTime: start, edtEndTime: null, chkRepeat: false,
    chkStartIfMissedSchedule: false, edtPeriodCount: 1, cbbPeriodType: 5,
  });
  assert.equal(properties.variables[0].Name, 'BatchSize');
  assert.equal(properties.dependencies[0].JobGuid, otherGuid);
  assert.equal(properties.startup, true);
  assert.equal(properties.execution.chkStopTimeout, true);

  const changes = {caption: 'Updated caption', description: 'Updated description'};
  const changed = {...properties, main: {...properties.main, ...changes}};
  const cancelled = await run(fixture, 'cancel_edit', {jobs, ...changes});
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled.error));
  assert.deepEqual(cancelled.output.properties, properties);
  assert.deepEqual(cancelled.output.draft, changed);
  assert.equal(cancelled.output.items[0].next_start_time, start);
  assert.equal(editor.applied(), 0);

  const edited = await run(fixture, 'edit', {jobs, ...changes});
  assert.equal(edited.status, 'SUCCEEDED', JSON.stringify(edited.error));
  assert.deepEqual(edited.output.properties, changed);
  assert.equal(edited.output.affected[0].next_start_time, start);
  assert.equal(editor.applied(), 1);
  assert.equal(editorElement(fixture), undefined);
});

function coverEditorControl(fixture, control, options) {
  const overlay = fixture.addElement(fixture.document.body, 'div', options);
  overlay.rect = {...control.rect};
  return overlay;
}

function observeStage(fixture, stage, before = () => {}) {
  const attempts = [];
  const evaluate = fixture.page.evaluate;
  fixture.page.evaluate = async (code, arg) => {
    if (!code.includes(`"stage":"${stage}"`)) return evaluate(code, arg);
    before();
    const attempt = {};
    attempts.push(attempt);
    attempt.result = await evaluate(code, arg);
    return attempt.result;
  };
  return attempts;
}

function clipPickerRow(fixture, grid, row, control) {
  const {document} = fixture;
  const hit = document.elementFromPoint.bind(document);
  grid.rect.y = 160;
  grid.rect.height = 40;
  row.rect.y = control.rect.y = 216;
  document.elementFromPoint = (x, y) => {
    const element = hit(x, y);
    return row.contains(element) && y >= grid.rect.y + grid.rect.height ? grid : element;
  };
  control.scrollIntoView = () => { row.rect.y = control.rect.y = grid.rect.y; };
}

for (const mode of [
  'dialog', 'create with dialog', 'nested package', 'sibling folder', 'space and comma', 'clipped row',
  'cancel', 'foreign path', 'incomplete store',
]) {
  test('package picker: ' + mode, async () => {
    const file = mode === 'space and comma' ? 'Example, Package.lgp' : 'example.lgp';
    const folders = mode === 'nested package' || mode === 'sibling folder';
    const path = (folders ? '/analyst/Nested/' : '/analyst/') + file;
    const fixture = scheduler([], {packagePath: path});
    const bind = bindRows(fixture);
    const editor = mockEditor(fixture, modal => {
      const created = job(ownGuid);
      created.data.Enabled = true;
      fixture.root.childNodes.push(created);
      bind(created);
      modal.remove();
    });
    if (mode === 'create with dialog') {
      mockEditor(fixture, undefined, {cbxPackageFileName: path}, 'Edit');
      fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 493;
    }
    const tid = 'OpenDialogForm';
    const record = {data: {FilePath: mode === 'foreign path' ? '/other/example.lgp' : path,
      FileName: file, Type: 0}};
    let opens = 0;
    let cancels = 0;
    fixture.page.mouse = {click: async (x, y) => fixture.document.elementFromPoint(x, y).click()};
    let folderOpens = 0;
    const waits = observeStage(fixture, 'editor:wait', () => {
      if (waits.length) return;
      const modal = editorElement(fixture);
      const input = editorElement(fixture, ';JobEditor;cbxPackageFileName');
      const trigger = fixture.addElement(modal, 'button', {tid: input.getAttribute('data-tid') + ';trg_trgSelectPackage'});
      trigger.rect.x = 950;
      trigger.rect.y = 500;
      trigger.click = () => {
        const dialog = fixture.addElement(fixture.document.body, 'div', {tid, className: 'x-window',
          ext: {modal: true, $className: 'bg.filedialog.view.OpenDialogForm'}});
        const panel = fixture.addElement(dialog, 'div', {tid: tid + ';pnlFileStorage'});
        const folder = {data: {Type: 1, FilePath: '/analyst/Nested/', FileName: 'Nested'}};
        const parent = {data: {Type: 2, FilePath: '/analyst/', FileName: '..'}};
        const steps = [...(mode === 'sibling folder' ? [parent] : []), ...(folders ? [folder] : []), record];
        let current = steps[0];
        let selection = [];
        const grid = fixture.addElement(panel, 'div', {tid: tid + ';pnlFileStorage;tbl', ext: {
          getStore: () => {
            const items = current === parent ? [parent, {data: {Type: 0, FileName: file, FilePath: '/analyst/Sibling/' + file}}]
              : [current];
            return fixture.makeStore(items, {totalCount: mode === 'incomplete store' ? 2 : items.length});
          },
          getSelectionModel: () => ({getSelection: () => selection}),
          getView: () => ({getNode: entry => entry === current ? row : null, getRecord: () => current}),
        }});
        const row = fixture.addElement(grid, 'div', {className: 'x-grid-item'});
        const name = fixture.addElement(row, 'span', {
          tid: tid + ';colName_' + (mode === 'space and comma' ? 'Example_Package.lgp' : current.data.FileName),
          text: current.data.FileName,
        });
        name.rect.x = 500;
        if (mode === 'clipped row') clipPickerRow(fixture, grid, row, name);
        if (folders) {
          fixture.globals.MouseEvent = class { constructor(type) { this.type = type; } };
          name.dispatchEvent = event => {
            assert.equal(event.type, 'dblclick');
            current = steps[++folderOpens];
            name.setAttribute('data-tid', tid + ';colName_' + current.data.FileName);
            name.textContent = current.data.FileName;
          };
        }
        const fileName = {value: '', getValue() { return this.value; }};
        const fileField = fixture.addElement(dialog, 'input', {tid: tid + ';edtFileName', ext: fileName});
        name.click = () => {
          selection = [record];
          fixture.components.get(fileField.id).value = record.data.FileName;
        };
        const open = fixture.addElement(dialog, 'button', {tid: tid + ';btnOpen', ext: {}});
        open.rect.x = 800;
        open.click = () => {
          opens++;
          assert.deepEqual(selection, [record]);
          fixture.components.get(input.id).setValue(record.data.FilePath);
          dialog.remove();
        };
        const cancel = fixture.addElement(dialog, 'button', {tid: tid + ';btnCancel', ext: {}});
        cancel.rect.x = 920;
        cancel.click = () => { cancels++; dialog.remove(); };
      };
    });
    const creates = mode === 'create with dialog';
    const picks = folders || ['dialog', 'create with dialog', 'space and comma', 'clipped row'].includes(mode);
    const parameters = {package_picker: mode === 'cancel' ? mode : 'dialog'};
    const result = creates ? await runWholePackage(fixture, 'create', parameters) : await run(fixture, 'cancel_add', parameters);
    assert.equal(result.status, picks || mode === 'cancel' ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(opens, Number(picks));
    assert.equal(cancels, Number(!picks));
    assert.equal(editor.applied(), Number(creates));
    assert.equal(folderOpens, Number(folders) + Number(mode === 'sibling folder'));
    assert.equal(editorElement(fixture), undefined);
    if (creates) assert.equal(result.output.affected[0].package_path, path);
    else if (picks || mode === 'cancel') {
      assert.equal(result.output.properties.main.package_path, '');
      assert.equal(result.output.draft.main.package_path, picks ? path : '');
    }
  });
}

for (const state of ['missing main tab', 'masked main tab', 'masked Cancel']) {
  test(`LAB-6916 editor waits for ${state}`, async () => {
    const fixture = scheduler([]);
    const editor = mockEditor(fixture);
    const attempts = observeStage(fixture, 'editor:wait', () => {
      if (attempts.length) return;
      const control = editorElement(fixture, state === 'masked Cancel' ? ';btnCancel' : ';JobEditor;t.br;tb');
      if (state === 'missing main tab') {
        const parent = control.parentElement;
        control.remove();
        fixture.page.waitForTimeout = async () => { parent.appendChild(control); };
      } else {
        const mask = coverEditorControl(fixture, control, {className: 'x-mask'});
        fixture.page.waitForTimeout = async () => { mask.remove(); };
      }
    });
    const result = await run(fixture, 'cancel_add');
    assert.deepEqual(attempts.map(attempt => attempt.result), [null, true]);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(editor.applied(), 0);
    assert.equal(editorElement(fixture), undefined);
  });
}

for (const transition of ['hidden layout', 'empty mask', 'info toast']) {
  test(`LAB-6916 waits for Schedule after Triggers during ${transition}`, async () => {
    const fixture = scheduler([]);
    const editor = mockEditor(fixture);
    const attempts = observeStage(fixture, 'editor:tab:schedule', () => {
      if (attempts.length) return;
      assert.equal(editor.opened.at(-1), 'tabTriggers');
      const tab = editorElement(fixture, ';JobEditor;tabSchedule');
      if (transition === 'hidden layout') {
        tab.style.display = 'none';
        fixture.page.waitForTimeout = async () => { tab.style.display = ''; };
      } else {
        const overlay = coverEditorControl(fixture, tab, {
          className: transition === 'empty mask' ? 'x-mask' : 'x-window bg-notify-msg-color-info',
        });
        fixture.page.waitForTimeout = async () => { overlay.remove(); };
      }
    });
    const result = await run(fixture, 'cancel_add');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(attempts.map(attempt => attempt.result), [null, true]);
    assert.equal(result.output.properties.schedule.edtPeriodCount, 1);
    assert.equal(editor.applied(), 0);
  });
}

for (const blockage of ['foreign element', 'disabled tab']) {
  test(`LAB-6916 refuses a Schedule tab blocked by a ${blockage} immediately`, async () => {
    const fixture = scheduler([]);
    const editor = mockEditor(fixture);
    const attempts = observeStage(fixture, 'editor:tab:schedule', () => {
      const tab = editorElement(fixture, ';JobEditor;tabSchedule');
      if (blockage === 'disabled tab') {
        fixture.components.get(tab.id).isDisabled = () => true;
      } else {
        coverEditorControl(fixture, tab, {className: 'unrelated-panel'});
      }
    });
    let waits = 0;
    fixture.page.waitForTimeout = async () => { waits++; throw Error('Unexpected wait for a blocked tab'); };
    const result = await run(fixture, 'cancel_add');
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
    assert.equal(result.error.message, 'The scheduler editor control is blocked');
    assert.deepEqual(attempts, [{}]);
    assert.equal(waits, 0);
    assert.equal(editor.applied(), 0);
    assert.equal(editorElement(fixture), undefined);
  });
}

for (const stage of ['cancel', 'check', 'apply']) {
  test(`LAB-6916 refuses masked editor:${stage} immediately`, async () => {
    const packagePath = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath});
    const editor = mockEditor(fixture);
    const attempts = observeStage(fixture, 'editor:' + stage, () => {
      const control = editorElement(fixture, stage === 'cancel' ? ';btnCancel' : ';btnApply');
      const mask = coverEditorControl(fixture, control, {className: 'x-mask'});
      editorElement(fixture).appendChild(mask);
    });
    let waits = 0;
    fixture.page.waitForTimeout = async () => { waits++; throw Error('Unexpected wait for a blocked control'); };
    const result = await run(fixture, stage === 'cancel' ? 'cancel_add' : 'create', {package_path: packagePath});
    assert.equal(result.error?.message, stage === 'cancel' ? 'The scheduler editor control is blocked' : 'Apply is blocked');
    assert.deepEqual(attempts, stage === 'cancel' ? [{}, {}] : [{}]);
    assert.equal(waits, 0);
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

test('LAB-6810.2 reads schedule through the disabled filters panel mask', async () => {
  const fixture = scheduler([]);
  const editor = mockEditor(fixture);
  const win = 'MF;ModalWindow_JobEditor;JobEditor';
  const add = fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnAdd"]')[0];
  const open = add.click;
  add.click = () => {
    open();
    const body = fixture.document.querySelectorAll('[data-tid="' + win + '"]')[0];
    const tab = body.querySelectorAll('[data-tid="' + win + ';tabSchedule"]')[0];
    const select = tab.click;
    tab.click = () => {
      select();
      const filters = fixture.addElement(body, 'div', {tid: win + ';pnlScheduleFilters', ext: {disabled: true}});
      fixture.addElement(filters, 'div', {className: 'x-mask x-border-box'});
    };
  };
  const result = await run(fixture, 'cancel_add');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.properties.schedule.edtPeriodCount, 1);
  assert.equal(editor.applied(), 0);
});

test('refuses to create a task if startup can trigger it', async () => {
  const fixture = scheduler([job(ownGuid)], {packagePath: '/analyst/example.lgp'});
  const editor = mockEditor(fixture, undefined, {chkStartOnServerStartup: true});
  const result = await run(fixture, 'create', {package_path: '/analyst/example.lgp'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
  assert.equal(result.effect_possible, false);
  assert.equal(editor.applied(), 0);
});

test('refresh waits for a new load before using a replacement record', async () => {
  const fixture = scheduler([job(ownGuid)]);
  fixture.store.loadCount = 1;
  const refresh = fixture.addElement(fixture.panel, 'button', {tid: prefix + ';btnRefresh', ext: {}});
  refresh.rect = {x: 400, y: 30, width: 120, height: 28};
  refresh.click = () => {
    fixture.root.childNodes = [job(otherGuid)];
    fixture.store.loadCount++;
  };
  const result = await run(fixture, 'refresh');
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.items.map(row => row.guid), [otherGuid]);
});

test('actionRuntime validates and replays the same scheduler editor receipt', async () => {
  const fixture = scheduler([job(ownGuid)]);
  const editor = mockEditor(fixture);
  const runtime = createActionRuntime({
    ...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, fixture.globals)(fixture.page),
  });
  const op = findStudioOp('dock_scheduler_jobs');
  const request = {operation_id: 'jobs-editor', document_id: 'doc-1', workflow_id: 'wf-1', command: 'cancel_add'};
  const result = await runtime.runStudioOp(op, request);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(await runtime.runStudioOp(op, request), result);
  assert.equal(editor.opened.filter(tab => tab === 't.br;tb-2').length, 1);
});

test('LAB-6823.5 creates a whole-package definition with GUID_NULL and reopens its exact task GUID', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  const bind = bindRows(fixture);
  const editor = mockEditor(fixture, modal => {
    const row = job(ownGuid);
    row.data.Caption = 'Added';
    row.data.NodeGuid = emptyGuid;
    row.data.Enabled = true;
    fixture.root.childNodes.push(row);
    bind(row);
    modal.remove();
  });
  const edit = mockEditor(fixture, undefined, {cbxPackageFileName: packagePath, edtCaption: 'Added',
    edtDescription: 'Two\nlines'}, 'Edit');
  // Give Add and Edit separate hit regions.
  fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnAdd"]')[0].rect.x = 550;
  const result = await run(fixture, 'create', {package_path: packagePath, caption: 'Added', description: 'Two\nlines'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.affected[0].guid, ownGuid);
  assert.equal(result.output.affected[0].node_guid, emptyGuid);
  assert.equal(result.output.properties.main.description, 'Two\nlines');
  assert.equal(editor.applied(), 1);
  assert.equal(edit.applied(), 0);
});

test('refuses a node target when the editor cannot verify its picker', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  const editor = mockEditor(fixture);
  const result = await run(fixture, 'create', {package_path: packagePath, node_guid: otherGuid, node_name: ''});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
  assert.equal(editor.applied(), 0);
});

for (const command of ['disable', 'enable']) {
  for (const genericTid of [false, true]) {
    test(`${genericTid ? 'LAB-6810.7 ' : ''}${command} changes both addressed tasks from the exact selected menu (${genericTid ? 'Studio 7.4.2' : 'named item'})`, async () => {
      const enabling = command === 'enable';
      const own = job(ownGuid);
      const other = job(otherGuid);
      const foreign = job(otherGuid, 'other');
      [own, other, foreign].forEach(record => { record.data.Enabled = !enabling; });
      const fixture = scheduler([own, other, foreign]);
      const bind = bindRows(fixture);
      for (const record of [own, other, foreign]) {
        const row = bind(record);
        const tid = prefix + ';trpJobs;colCaption_Все_задачи>' + record.data.Caption;
        const caption = fixture.addElement(row, 'td', {tid});
        caption.rect = {...row.rect, x: row.rect.x + 120};
        const label = fixture.addElement(caption, 'span', {tid: tid + ';TreeText'});
        label.rect = {...caption.rect};
      }
      if (enabling) {
        mockEditor(fixture, undefined, {cbxPackageFileName: own.data.PackageFileName, chkEnabled: false}, 'Edit');
        fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 630;
      }
      fixture.page.mouse = {click: async (x, y, options) => {
        assert.equal(options.button, 'right');
        assert.match(fixture.document.elementFromPoint(x, y).getAttribute('data-tid'), /;colCaption_/);
        const menu = fixture.addElement(fixture.document.body, 'div', {className: 'x-menu'});
        const disable = fixture.addElement(menu, 'button', {
          tid: genericTid ? (enabling ? 'mn;mn.i-3' : 'mn;mn.i-4') :
            (enabling ? 'SchedulerForm;mniEnable' : 'SchedulerForm;mniDisable'),
          text: (enabling ? 'Разрешить' : 'Запретить') + (genericTid ? ' выполнение' : ''), ext: {},
        });
        disable.rect = {x: 450, y: 30, width: 120, height: 28};
        disable.click = () => {
          for (const row of fixture.selected) row.data.Enabled = enabling;
          menu.remove();
        };
      }};
      const result = await run(fixture, command, {jobs: [ownGuid, otherGuid].map(guid => ({user_name: 'analyst', guid}))});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.effect_possible, true);
      assert.deepEqual(result.output.items.map(row => row.enabled), [enabling, enabling]);
      assert.equal(foreign.data.Enabled, !enabling);
    });
  }
}

function mockDelete(fixture, sessions = [], {
  foreignLoad = false, onDialog, rootTid = 'msgbox-1', detailsMask = false, confirmationMask = '',
  groupLoad = 'loadData', ownLoadData = false,
} = {}) {
  const {addElement, document, panel} = fixture;
  const details = addElement(panel, 'div', {tid: prefix + ';pnlDetails'});
  addElement(details, 'button', {tid: prefix + ';pnlDetails;p.h;t.br;tb', className: 'x-tab-active', ext: {}});
  const listeners = {load: new Set(), beforeload: new Set(), clear: new Set()};
  const methods = {
    loadData(rows) { Object.assign(this, fixture.makeStore(rows)); },
    removeAll() {
      Object.assign(this, fixture.makeStore([]));
      for (const listener of listeners.clear) listener(this);
    },
  };
  const activeStore = {
    ...fixture.makeStore(sessions),
    loadCount: 1,
    on(event, fn) { listeners[event].add(fn); },
    un(event, fn) { listeners[event].delete(fn); },
  };
  Object.setPrototypeOf(activeStore, methods);
  if (ownLoadData) activeStore.loadData = methods.loadData;
  addElement(details, 'div', {tid: prefix + ';ActiveSessions', ext: {getStore: () => activeStore}});
  const model = fixture.components.get(fixture.tree.id);
  const old = model.getSelectionModel;
  model.getSelectionModel = () => ({
    ...old(),
    select(rows) {
      old().select(rows);
      activeStore.loadCount++;
      if (rows.length > 1) {
        if (groupLoad === 'clear') {
          activeStore.removeAll();
        } else if (groupLoad === 'foreign') {
          const last = fixture.selected.pop();
          activeStore.loadData(sessions);
          fixture.selected.push(last);
        } else {
          activeStore.loadData(sessions);
        }
        return;
      }
      const operation = {};
      for (const listener of listeners.beforeload) listener(activeStore, operation);
      for (const listener of listeners.load) listener(activeStore, sessions, true, foreignLoad ? {} : operation);
    },
  });
  if (detailsMask) {
    details.remove();
    const button = addElement(panel, 'button', {tid: prefix + ';btnDetails', ext: {}});
    button.rect.x = 540;
    button.click = () => {
      panel.appendChild(details);
      panel.classList.add('bg-mask-message');
      fixture.page.waitForTimeout = async () => { panel.classList.remove('bg-mask-message'); };
    };
  }
  const refresh = addElement(panel, 'button', {tid: prefix + ';btnRefresh', ext: {}});
  refresh.rect.x = 700;
  fixture.store.loadCount = 1;
  refresh.click = () => fixture.store.loadCount++;

  const clicked = [];
  const trigger = addElement(panel, 'button', {tid: prefix + ';btnDelete', ext: {}});
  trigger.rect.x = 400;
  trigger.click = () => {
    clicked.push('open');
    if (confirmationMask) panel.classList.add(...confirmationMask.split(' '));
    onDialog?.(activeStore);
    const box = addElement(document.body, 'div', {tid: rootTid, className: 'x-message-box x-window',
      ext: {$className: 'Ext.window.MessageBox', xtype: 'messagebox', modal: true}});
    const one = fixture.selected.length === 1;
    addElement(box, 'div', {tid: 'msgbox-1;p.h;p.t', text: one ? 'Удаление задачи' : 'Удаление выбранных задач'});
    addElement(box, 'div', {tid: 'msgbox-1;cnt;cnt;cmp',
      text: one ? 'Удалить задачу и остановить активные сессии?' : 'Удалить выбранные задачи и остановить активные сессии?'});
    for (const [suffix, text, x] of [
      ['yes', 'Удалить и остановить', 400], ['no', 'Только удалить', 540], ['cancel', 'Отмена', 680],
    ]) {
      const button = addElement(box, 'button', {tid: 'msgbox-1;tlb;' + suffix, text, ext: {}});
      button.rect.x = x;
      button.click = () => {
        clicked.push(suffix);
        if (confirmationMask) panel.classList.remove(...confirmationMask.split(' '));
        if (suffix === 'no') fixture.root.childNodes = fixture.root.childNodes.filter(record => !fixture.selected.includes(record));
        box.remove();
      };
    }
  };
  return clicked;
}

const addresses = records => records.map(({data}) => ({user_name: data.UserName, guid: data.Guid}));

test('LAB-6823.7 cancels deletion from the masked SchedulerForm with an owned untagged dialog', async () => {
  const records = [job(ownGuid), job(otherGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, [], {rootTid: null, confirmationMask: 'bg-mask-message'});
  const result = await run(fixture, 'cancel_delete', {jobs: addresses(records)});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.deletion_cancelled, true);
  assert.deepEqual(fixture.root.childNodes, records);
  assert.deepEqual(clicked, ['open', 'cancel']);
});

test('LAB-6860.4 waits for Details to unblock, deletes the idle pair after loadData and refreshes survivors', async () => {
  const records = [job(ownGuid), job(otherGuid), job('{6F6F1F1E-AA11-4033-9856-000000000003}')];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  let dispose;
  const clicked = mockDelete(fixture, [], {detailsMask: true, confirmationMask: 'bg-mask-message', onDialog() {
    dispose = fixture.prep.schedulerJobs.dispose;
  }});
  const result = await run(fixture, 'delete', {jobs: addresses(records.slice(0, 2))});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output.affected.map(item => item.guid), [ownGuid, otherGuid]);
  assert.deepEqual(fixture.root.childNodes, [records[2]]);
  assert.deepEqual(clicked, ['open', 'no']);
  assert.equal(fixture.store.loadCount, 2);
  const activeStore = activeSessionsStore(fixture);
  assert.equal(Object.hasOwn(activeStore, 'loadData'), false);
  dispose();
  assert.equal(Object.hasOwn(activeStore, 'loadData'), false);
});

test('LAB-6837.4 waits for SchedulerForm loading masks during repeat deletion', async () => {
  const records = [job(ownGuid), job(otherGuid), job('{6F6F1F1E-AA11-4033-9856-000000000003}')];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture);
  const first = await run(fixture, 'delete', {jobs: addresses(records.slice(0, 1))});
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first.error));

  const {document, addElement, page} = fixture;
  const activeSessions = document.querySelectorAll('[data-tid="' + prefix + ';ActiveSessions"]')[0];
  const pending = new Set(['details', 'select', 'selection']);
  const waited = [];
  const evaluate = page.evaluate;
  let mask;
  let stage;
  page.evaluate = (code, arg) => {
    stage = code.match(/"stage":"(details|select|selection)"/)?.[1];
    if (pending.delete(stage)) mask = addElement(activeSessions, 'div', {className: 'x-mask'});
    return evaluate(code, arg);
  };
  page.waitForTimeout = async () => {
    waited.push(stage);
    mask.remove();
  };
  const result = await run(fixture, 'delete', {jobs: addresses(records.slice(1))});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(waited, ['details', 'select', 'selection']);
  assert.deepEqual(result.output.affected.map(item => item.guid), records.slice(1).map(record => record.data.Guid));
  assert.deepEqual(clicked, ['open', 'no', 'open', 'no']);
  assert.deepEqual(fixture.root.childNodes, []);
});

for (const stage of ['details', 'select', 'selection']) {
  for (const overlay of ['x-window', 'x-menu', 'x-mask']) {
    test(`LAB-6837.4 immediately refuses ${overlay} outside SchedulerForm at ${stage}`, async () => {
      const records = [job(ownGuid)];
      const fixture = scheduler(records);
      records.forEach(bindRows(fixture));
      const clicked = mockDelete(fixture);
      const {document, addElement, panel, page} = fixture;
      const evaluate = page.evaluate;
      let waits = 0;
      page.evaluate = (code, arg) => {
        if (code.includes('"stage":"' + stage + '"')) {
          addElement(panel, 'div', {className: 'x-mask'});
          addElement(document.body, 'div', {className: overlay});
        }
        return evaluate(code, arg);
      };
      page.waitForTimeout = async () => { waits++; throw Error('Unexpected wait for a foreign overlay'); };
      const result = await run(fixture, 'delete', {jobs: addresses(records)});
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
      assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
      assert.match(result.error.message, /Studio is busy or another dialog is open/);
      assert.equal(waits, 0);
      assert.deepEqual(clicked, []);
      assert.deepEqual(fixture.root.childNodes, records);
    });
  }
}

for (const mask of ['x-mask', 'x-mask-msg']) {
  test('refuses the delete confirmation while the SchedulerForm carries ' + mask, async () => {
    const records = [job(ownGuid)];
    const fixture = scheduler(records);
    bindRows(fixture)(records[0]);
    const clicked = mockDelete(fixture, [], {confirmationMask: 'bg-mask-message ' + mask});
    const result = await run(fixture, 'delete', {jobs: addresses(records)});
    assert.match(result.error?.message ?? '', /Studio is busy or another dialog is open/);
    assert.deepEqual(clicked, ['open']);
    assert.deepEqual(fixture.root.childNodes, records);
  });
}

test('LAB-6860.4 refuses group deletion when loadData shows an active session', async () => {
  const records = [job(ownGuid), job(otherGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, [{data: {JobGuid: ownGuid, SessionID: 32}}]);
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.match(result.error.message, /A selected task has an active session/);
  assert.deepEqual(clicked, []);
});

function activeSessionsStore({document, components}) {
  const [grid] = document.querySelectorAll('[data-tid="' + prefix + ';ActiveSessions"]');
  return components.get(grid.id).getStore();
}

for (const mode of ['clear', 'foreign', 'clear before confirmation']) {
  test(`LAB-6860.4 refuses group deletion after ${mode}`, async () => {
    const records = [job(ownGuid), job(otherGuid)];
    const fixture = scheduler(records);
    records.forEach(bindRows(fixture));
    const beforeConfirmation = mode === 'clear before confirmation';
    const clicked = mockDelete(fixture, [], {
      groupLoad: beforeConfirmation ? 'loadData' : mode,
      ownLoadData: mode === 'foreign',
      onDialog: beforeConfirmation ? store => store.removeAll() : undefined,
    });
    const store = activeSessionsStore(fixture);
    const original = store.loadData;
    const hadOwnLoadData = Object.hasOwn(store, 'loadData');
    const result = await run(fixture, 'delete', {jobs: addresses(records)});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
    assert.match(result.error.message, beforeConfirmation ?
      /current idle state could not be verified/ : /fresh complete active-session read/);
    assert.deepEqual(clicked, beforeConfirmation ? ['open', 'cancel'] : []);
    assert.deepEqual(fixture.root.childNodes, records);
    assert.equal(Object.hasOwn(store, 'loadData'), hadOwnLoadData);
    assert.equal(store.loadData, original);
    assert.ok(!fixture.prep.schedulerJobs, 'The operation released its watcher');
  });
}

test('never confirms deletion when the active store reports a load for another scope', async () => {
  const records = [job(ownGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const clicked = mockDelete(fixture, [], {foreignLoad: true});
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.match(result.error.message, /fresh complete active-session read/);
  assert.deepEqual(clicked, []);
});

test('cancels the owned dialog when a selected task becomes active before confirmation', async () => {
  const records = [job(ownGuid)];
  const fixture = scheduler(records);
  records.forEach(bindRows(fixture));
  const sessions = [];
  const clicked = mockDelete(fixture, sessions, {onDialog(store) {
    Object.assign(store, fixture.makeStore([{data: {JobGuid: ownGuid, SessionID: 8}}]));
  }});
  const result = await run(fixture, 'delete', {jobs: addresses(records)});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_DELETE_REFUSED');
  assert.deepEqual(clicked, ['open', 'cancel']);
  assert.deepEqual(fixture.root.childNodes, records);
});

test('LAB-6860.3 returns to the prepared tab with a nested node without reading the scheduler tree', async () => {
  const fixture = scheduler([], {loaded: false});
  fixture.tab.click();
  enterModelNode(fixture);
  const destination = fixture.addElement(fixture.document.body, 'button', {className: 'x-tab-active'});
  destination.rect.x = 500;
  fixture.tab.rect.x = 300;
  fixture.tab.classList.remove('x-tab-active');
  fixture.main.Items.Workspace.getActiveTab = () => ({tab: {el: {dom: destination}}});
  fixture.page.mouse = {click: async () => {
    destination.classList.remove('x-tab-active');
    fixture.tab.click();
  }};
  const result = await run(fixture, 'return');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.command, 'return');
  assert.equal(fixture.main.Items.Workspace.getActiveTab(), fixture.card);
});

for (const [command, label, modelNode] of [
  ['open_package', 'Открыть пакет'],
  ['open_node', 'Открыть узел в пакете'],
  ['show_file', 'Показать пакет в папке'],
  ['open_node', 'Открыть узел в пакете', 'matching node'],
  ['open_node', 'Открыть узел в пакете', 'missing workflow'],
  ['open_node', 'Открыть узел в пакете', 'foreign package'],
  ['open_node', 'Открыть узел в пакете', 'missing diagram node'],
  ['open_package', 'Открыть пакет', 'matching node'],
]) {
  test(modelNode ? `LAB-6837.2 ${command} with ModelNodeTreeNode: ${modelNode}` :
    `${command} verifies its destination and return activates the prepared tab`, async () => {
    const record = job(ownGuid);
    const path = record.data.PackageFileName;
    record.data.NodeGuid = otherGuid;
    const fixture = scheduler([record], {packagePath: path});
    bindRows(fixture)(record);
    const {addElement, document, tab, card, main} = fixture;
    tab.rect.x = 300;
    const destinationTab = addElement(document.body, 'button');
    destinationTab.rect.x = 520;
    const diagram = addElement(document.body, 'div', {tid: 'MF;TF-3;ModelForm;cmpDiagram'});
    const shape = addElement(diagram, 'rect', {tid: 'Graph;JavaScript'});
    const cell = {};
    card.Controller.FController.FDiagram = {
      FNodes: {FCollection: [{FGuid: otherGuid, FCell: cell}]},
      FmxGraph: {container: diagram, getSelectionCells: () => [],
        view: {getState: target => target === cell ? {shape: {node: shape}} : null}},
    };
    class FileStorageForm {}
    class FileSenderManager {}
    const files = Object.assign(new FileStorageForm(), {
      FView: {el: {dom: document.body}},
      FFileSenderManager: Object.assign(new FileSenderManager(), {CurrentDirectory: '/analyst/'}),
    });
    const file = {data: {FilePath: path, FileName: 'example.lgp', id: path}};
    const row = addElement(document.body, 'div');
    addElement(document.body, 'div', {tid: 'MF;TF-3;FileStorageForm;pnlFileStorage;tbl', ext: {
      ownerGrid: {
        getStore: () => ({$className: 'bg.filedialog.FileStore', isLoading: () => false}),
        getSelectionModel: () => ({getSelection: () => [file]}),
      },
      getNode: () => row, getRecord: el => el === row ? file : null,
    }});
    const destination = {...card, tab: {el: {dom: destinationTab}},
      ...(command === 'show_file' && {Controller: {FController: files}})};
    if (modelNode) {
      const app = fixture.globals.bg.app;
      class ModelNodeTreeNode {}
      app.ModelNodeTreeNode = ModelNodeTreeNode;
      const workflow = card.Controller.Node.data.node;
      const foreign = Object.assign(new app.PackageTreeNode(), {PackageFileName: '/analyst/foreign.lgp'});
      const parent = modelNode === 'missing workflow' ? fixture.pkg :
        modelNode === 'foreign package' ? Object.assign(new app.WorkFlowTreeNode(), {ParentNode: foreign}) : workflow;
      const node = Object.assign(new ModelNodeTreeNode(), {ParentNode: parent});
      destination.Controller = {...card.Controller, Node: {data: {node}}};
      if (modelNode === 'missing diagram node') card.Controller.FController.FDiagram.FNodes.FCollection = [];
      if (modelNode !== 'matching node' || command === 'open_package') {
        assert.equal(schedulerDestination({need: assert.ok, visible: el => el?.checkVisibility()}, {
          card: destination, app, overlays: {dialogs: [], hasBlockingOverlay: false},
          target: {package_path: path, node_guid: otherGuid}, request: {command},
        }), null);
        return;
      }
    }
    fixture.page.mouse = {click: async (_x, _y, options) => {
      if (!options) {
        destinationTab.classList.remove('x-tab-active');
        tab.click();
        return;
      }
      assert.equal(options.button, 'right');
      const menu = addElement(document.body, 'div', {className: 'x-menu'});
      const item = addElement(menu, 'button', {tid: 'mn;mn.i', text: label, ext: {}});
      item.rect.x = 650;
      item.click = () => {
        main.Items.Workspace.getActiveTab().tab.el.dom.classList.remove('x-tab-active');
        destinationTab.classList.add('x-tab-active');
        main.Items.Workspace.getActiveTab = () => destination;
        menu.remove();
      };
    }};
    const result = await run(fixture, command, {jobs: addresses([record])});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(result.output.destination, {package_path: path,
      ...(command === 'open_node' && {node_guid: otherGuid}),
      ...(command === 'show_file' && {directory: '/analyst/'})});
    assert.equal((await run(fixture, 'return')).status, 'SUCCEEDED');
    assert.equal(main.Items.Workspace.getActiveTab(), card);
  });
}

test('LAB-6823.5 refuses opening GUID_NULL as a node before showing the context menu', async () => {
  const record = job(ownGuid);
  record.data.NodeGuid = emptyGuid;
  const fixture = scheduler([record]);
  bindRows(fixture)(record);
  let clicks = 0;
  fixture.page.mouse = {click: async () => { clicks++; }};
  const result = await run(fixture, 'open_node', {jobs: addresses([record])});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_DESTINATION_UNAVAILABLE');
  assert.equal(clicks, 0);
});

function schedulerMessage(fixture, message, {warning = false, warningIcon = false, tid = 'msgbox', rootTid = tid} = {}) {
  const box = fixture.addElement(fixture.document.body, 'div', {tid: rootTid,
    className: 'x-window x-message-box' + (warning ? ' x-message-box-warning' : ''),
    ext: {xtype: 'messagebox', modal: true}});
  if (warningIcon) fixture.addElement(box, 'div', {tid: tid + ';cnt;cmp', className: 'x-message-box-warning'});
  fixture.addElement(box, 'div', {tid: tid + ';p.h;p.t', text: 'Loginom 7.4.2'});
  fixture.addElement(box, 'div', {tid: tid + ';cnt;cnt;MessagesView', text: message});
  const ok = fixture.addElement(box, 'button', {tid: tid + ';tlb;ok', text: 'OK', ext: {}});
  ok.rect.x = 920;
  let clicks = 0;
  ok.click = () => { clicks++; box.remove(); };
  return () => clicks;
}

test('LAB-6810.8 dismisses the untagged Apply refusal and releases the runtime', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  let dialogClicks;
  const editor = mockEditor(fixture, () => {
    dialogClicks = schedulerMessage(fixture, 'Не удалось найти запускаемый пакет', {tid: 'msgbox-1', rootTid: null});
  });
  const runtime = createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code, fixture.globals)(fixture.page),
  });
  const op = findStudioOp('dock_scheduler_jobs');
  const result = await runtime.runStudioOp(op, {operation_id: 'refused', document_id: 'doc-1',
    workflow_id: 'wf-1', command: 'create', package_path: packagePath});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.match(result.error.message, /Не удалось найти запускаемый пакет/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(editor.applied(), 1);
  assert.equal(dialogClicks(), 1);
  assert.equal(fixture.document.querySelectorAll('[data-tid="MF;ModalWindow_JobEditor"]').length, 0);
  assert.equal(fixture.root.childNodes.length, 0);
  assert.equal(runtime.hasUnsettledWork(), false);
});

test('accepts a fresh observation after an ambiguous Apply without replaying it', async () => {
  const packagePath = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath});
  const editor = mockEditor(fixture, modal => {
    fixture.root.childNodes.push(job(ownGuid), job(otherGuid));
    modal.remove();
  });
  const runtime = createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => code.includes('function workspaceUiCapability(')
      ? {action_key: 'workspace.observe', action_revision: '1', operation_id: 'observe',
        phase: 'observed', status: 'SUCCEEDED', effect_possible: false, error: null, trace: [],
        output: {origin: fixture.globals.location.origin, loginom_build: '7.4.2', authenticated: true,
          workflow_ref: fixture.workspaceContext.studioWorkspace.metadata.workflowRef, ui: {elements: []}}}
      : runInNewContext(code, fixture.globals)(fixture.page),
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_scheduler_jobs'), {
    operation_id: 'uncertain', document_id: 'doc-1', workflow_id: 'wf-1', command: 'create', package_path: packagePath,
  });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  const pending = await runtime.inspect({operationId: 'uncertain'});
  assert.deepEqual(pending.output.recovery_options, ['accept_observed_state']);
  fixture.tab.click();
  const observation = await runtime.observe({scope: 'all'});
  assert.equal(observation.status, 'SUCCEEDED', JSON.stringify(observation.error));
  const recovered = await runtime.recover('uncertain', {strategy: 'accept_observed_state',
    recoveryOperationId: 'accept-jobs', observationId: observation.output.observation_id});
  assert.equal(recovered.phase, 'observed_state_accepted');
  assert.equal(recovered.output.total_observed, 2);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.equal(editor.applied(), 1);
});

for (const startup of [false, true]) {
  test(`inspects enabled clone source with startup=${startup} before cloning`, async () => {
    const source = job(ownGuid);
    source.data.Enabled = true;
    const fixture = scheduler([source]);
    const bind = bindRows(fixture);
    bind(source);
    const editor = mockEditor(fixture, undefined, {cbxPackageFileName: source.data.PackageFileName,
      chkStartOnServerStartup: startup, edtCaption: source.data.Caption}, 'Edit');
    const clone = fixture.addElement(fixture.panel, 'button', {tid: prefix + ';btnClone', ext: {}});
    clone.rect.x = 920;
    let clicks = 0;
    clone.click = () => {
      clicks++;
      const copy = job(otherGuid);
      copy.data.Enabled = true;
      fixture.root.childNodes.push(copy);
      bind(copy);
    };
    const result = await run(fixture, 'clone', {jobs: addresses([source])});
    assert.ok(editor.opened.includes('t.br;tb-2'));
    assert.equal(clicks, startup ? 0 : 1);
    if (startup) {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'SCHEDULER_TRIGGER_REFUSED');
    } else {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.affected[0].enabled, true);
      assert.equal(result.output.affected[0].guid, otherGuid);
    }
  });
}

test('LAB-6823.3 opens Add from the exact selected Files table view row', async () => {
  const path = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath: path});
  const {fired} = mockContext(fixture, 'storage', 'mn;btnAddSchedulerJob', {
    outcome: 'editor', path, storageView: true,
  });
  const result = await run(fixture, 'cancel_add', {entry_source: 'storage', package_path: path});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.properties.main.package_path, path);
  assert.deepEqual(fired, ['mn;btnAddSchedulerJob']);
});

const entryCases = [
  ['storage', 'mn;btnAddSchedulerJob'],
  ['package_tree', 'mn;btnAddSchedulerJob'],
  ['packages_list', 'mn;btnAddSchedulerJob'],
  ['canvas_node', 'mn;mniAddSchedulerJobByNode'],
];

function mockContext(fixture, source, itemTid, {
  outcome, path, nodeGuid, nodeName = 'Node', nodeLabel = 'Node', treeGuidField = 'Guid', treeView = false,
  navigatorMask, canvasHit, canvasMask = '', storageView = false, messageBox, onOpen, onApply, nodeKey = nodeGuid,
  nodeKeyDisabled, onInvoke,
}) {
  const {document, addElement, card, main, pkg, components} = fixture;
  const nodeModel = {Name: Promise.resolve(nodeName)};
  fixture.tab.click();
  const nativeRow = (container, data, {cellTid} = {}) => {
    const record = {data};
    const row = addElement(container, 'div', {className: 'x-grid-item'});
    row.rect.x = 280;
    const target = cellTid ? addElement(row, 'span', {tid: cellTid}) : row;
    target.rect.x = 280;
    const grid = components.get(container.id);
    let selected = [];
    grid.getStore = () => fixture.makeStore([record]);
    grid.getView = () => ({getNode: () => row, getRecord: el => el === row ? record : null});
    grid.getSelectionModel = () => ({select: value => { selected = [value]; }, getSelection: () => selected});
    return target;
  };
  if (source === 'storage') {
    class FileStorageForm {}
    class FileSenderManager {}
    card.Controller.FController = Object.assign(new FileStorageForm(), {
      FView: {el: {dom: document.body}},
      FFileSenderManager: Object.assign(new FileSenderManager(), {CurrentDirectory: '/analyst/'}),
    });
    const grid = addElement(document.body, 'div', {tid: 'MF;TF-1;FileStorageForm;pnlFileStorage;tbl', ext: {}});
    nativeRow(grid, {FilePath: path, FileName: 'example.lgp', id: path},
      {cellTid: 'MF;TF-1;FileStorageForm;colName_example.lgp'});
    if (storageView) {
      const component = components.get(grid.id);
      component.ownerGrid = {getStore: component.getStore, getSelectionModel: component.getSelectionModel};
      Object.assign(component, component.getView(), {getView: undefined, getStore: undefined, getSelectionModel: undefined});
    }
  }
  let navigator;
  if (source === 'package_tree') {
    const form = addElement(document.body, 'div', {tid: 'MF;MapTreeForm',
      ext: {$className: 'bg.app.view.MapTreeForm'}});
    navigator = form;
    const tree = addElement(form, 'div', {tid: 'MF;MapTreeForm;tree', ext: {}});
    const node = nodeGuid ? {[treeGuidField]: nodeGuid, ParentNode: pkg, ModelNode: Promise.resolve(nodeModel)} : pkg;
    const label = nodeGuid ? nodeLabel : 'example';
    const target = nativeRow(tree, {node}, {
      cellTid: 'MF;MapTreeForm;colNavigation_Сервер>Пакеты>example' + (nodeGuid ? '>' + label : '') + ';TreeText',
    });
    if (treeView) {
      const component = components.get(tree.id);
      component.ownerGrid = {getStore: component.getStore, getSelectionModel: component.getSelectionModel};
      Object.assign(component, component.getView(), {getView: undefined, getStore: undefined, getSelectionModel: undefined});
      delete node[treeGuidField];
      nodeModel.GlobalNodeID = Promise.resolve(nodeGuid);
    }
    target.textContent = label;
    if (navigatorMask) {
      form.remove();
      form.rect = {x: 48, y: 0, width: 350, height: 800};
      tree.rect = {...form.rect};
      form.className = 'x-window';
      const mask = addElement(document.body, 'div', {className: navigatorMask});
      mask.rect = {x: 48, y: 0, width: 1232, height: 800};
      mask.remove();
      fixture.WindowManager.mask = {dom: mask};
      const toggle = addElement(document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnNavigator', ext: {}});
      toggle.rect = {x: 4, y: 30, width: 40, height: 28};
      toggle.click = () => {
        if (form.isConnected) {
          form.remove();
          mask.remove();
          return;
        }
        document.body.appendChild(mask);
        document.body.appendChild(form);
      };
    }
  }
  if (source === 'packages_list') {
    const grid = addElement(document.body, 'div', {tid: 'MF;TF-1;PackagesListForm;grdPackagesList', ext: {}});
    nativeRow(grid, {Path: path ?? '', PackageNode: pkg});
  }
  if (source === 'canvas_node') {
    const form = addElement(document.body, 'div', {tid: 'MF;TF-1;ModelForm', className: canvasMask});
    const canvas = addElement(form, 'div', {tid: 'MF;TF-1;ModelForm;cmpDiagram'});
    const svg = addElement(canvas, 'svg');
    const shape = addElement(svg, 'g', {tid: 'MF;TF-1;Graph;JavaScript'});
    const body = addElement(shape, 'rect');
    body.rect.x = 280;
    if (canvasHit) {
      const hit = {
        image: () => addElement(shape, 'image'),
        controls: () => addElement(addElement(svg, 'g', {tid: shape.getAttribute('data-tid') + ';NodesControls'}), 'rect'),
        vertex: () => addElement(svg, 'rect', {tid: shape.getAttribute('data-tid') + ';Vertex'}),
        scrolled: () => addElement(svg, 'rect'),
        svg: () => addElement(svg, 'rect'),
        foreign: () => addElement(canvas, 'div'),
        otherNode: () => addElement(svg, 'rect', {tid: 'MF;TF-1;Graph;DifferentNode'}),
      }[canvasHit]();
      hit.rect = {...body.rect};
    }
    const cell = {};
    if (canvasHit === 'scrolled') {
      canvas.scrollLeft = 100;
      canvas.scrollTop = 200;
    }
    const rect = body.getBoundingClientRect();
    const bounds = canvas.getBoundingClientRect();
    let selected = [cell];
    const graph = {container: canvas, getSelectionCells: () => selected, clearSelection: () => { selected = []; },
      getCellAt: (x, y) => canvasHit !== 'scrolled' ||
        (x === rect.x + rect.width / 2 - bounds.x + canvas.scrollLeft &&
         y === rect.y + rect.height / 2 - bounds.y + canvas.scrollTop) ? cell : null,
      view: {getState: target => target === cell ? {shape: {node: shape}} : null}};
    const node = {FGuid: nodeGuid, FCell: cell, FLabel: {FRawValue: nodeLabel}, data: nodeModel};
    card.Controller.FController.FDiagram = {FmxGraph: graph, FNodes: {FCollection: [node]}};
  }
  const schedulerButton = addElement(document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnScheduler', ext: {}});
  schedulerButton.rect.x = 520;
  schedulerButton.click = fixture.activateScheduler;
  fixture.tab.rect.x = 1000;
  const refresh = addElement(fixture.panel, 'button', {tid: prefix + ';btnRefresh', ext: {}});
  refresh.rect.x = 740;
  refresh.click = () => fixture.store.loadCount++;
  const editor = mockEditor(fixture, onApply,
    {cbxPackageFileName: path ?? '', edtNodeKey: nodeKey ?? ''}, 'Add', {nodeKeyDisabled});
  const add = document.querySelectorAll('[data-tid="' + prefix + ';btnAdd"]')[0];
  add.rect.x = 670;
  const fired = [];
  let contextClicks = 0;
  fixture.page.mouse = {click: async (x, y, options) => {
    if (!options) return document.elementFromPoint(x, y).click();
    assert.equal(options.button, 'right');
    contextClicks++;
    assert.equal(main.Items.Workspace.getActiveTab(), card);
    const menu = addElement(document.body, 'div', {className: 'x-menu'});
    if (outcome === 'missing') {
      fixture.page.keyboard = {press: async key => { assert.equal(key, 'Escape'); menu.remove(); }};
      return;
    }
    const item = addElement(menu, 'button', {tid: itemTid, ext: {}});
    item.rect.x = 440;
    item.click = () => {
      fired.push(itemTid);
      menu.remove();
      if (outcome === 'editor') {
        add.click();
        onOpen?.(nodeModel);
      }
      if (outcome === 'permission') schedulerMessage(fixture, 'У текущего пользователя отсутствуют права на пакетное выполнение');
      if (outcome === 'warning') schedulerMessage(fixture, 'Перед добавлением задачи необходимо сохранить пакет', {warning: true, ...messageBox});
      if (outcome === 'toast') fixture.showInfoToast('Перед добавлением задачи необходимо сохранить пакет');
      onInvoke?.();
    };
  }};
  return {editor, fired, navigator, contextClicks: () => contextClicks};
}

test('LAB-6810.1 closes the Navigator backdrop before returning from a draft refusal', async () => {
  const fixture = scheduler([]);
  const {fired, editor, navigator} = mockContext(fixture, 'package_tree', 'mn;btnAddSchedulerJob', {
    outcome: 'warning', navigatorMask: 'x-mask x-border-box',
  });
  const result = await run(fixture, 'create', {entry_source: 'package_tree'});
  assert.equal(result.error.code, 'SCHEDULER_DRAFT_PACKAGE_REFUSED', JSON.stringify(result.error));
  assert.deepEqual(fired, ['mn;btnAddSchedulerJob']);
  assert.equal(editor.applied(), 0);
  assert.equal(navigator.checkVisibility(), false);
});

test('LAB-6823.1 acknowledges the draft warning on a numbered untagged message box icon', async () => {
  const fixture = scheduler([]);
  const {fired, editor} = mockContext(fixture, 'package_tree', 'mn;btnAddSchedulerJob', {
    outcome: 'warning', messageBox: {tid: 'msgbox-1', rootTid: null, warning: false, warningIcon: true},
  });
  const result = await run(fixture, 'create', {entry_source: 'package_tree'});
  assert.equal(result.error.code, 'SCHEDULER_DRAFT_PACKAGE_REFUSED', JSON.stringify(result.error));
  assert.deepEqual(fired, ['mn;btnAddSchedulerJob']);
  assert.equal(editor.applied(), 0);
});

test('LAB-6810.3 selects an asynchronously identified node in the Navigator tree view', async () => {
  const path = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath: path});
  const {fired} = mockContext(fixture, 'package_tree', 'mn;btnAddSchedulerJobByNode', {
    outcome: 'editor', path, nodeGuid: otherGuid, treeView: true,
  });
  const result = await run(fixture, 'cancel_add', {
    entry_source: 'package_tree', package_path: path, node_guid: otherGuid, node_name: 'Node',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.properties.main.node_key, otherGuid);
  assert.deepEqual(fired, ['mn;btnAddSchedulerJobByNode']);
});

for (const [canvasHit, canvasMask] of [
  ['image', ''], ['controls', ''], ['svg', ''],
  ['image', 'bg-mask-message'], ['vertex', ''], ['scrolled', ''],
]) {
  test(`LAB-6810.4 opens the canvas node menu through its ${canvasHit}${canvasMask ? ' inside ModelForm' : ''}`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {fired} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, canvasHit, canvasMask,
    });
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(fired, ['mn;mniAddSchedulerJobByNode']);
  });
}

for (const foreign of [false, true]) {
  test(`LAB-6860.3 checks canvas entry with a ${foreign ? 'foreign' : 'prepared'} nested node`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    enterModelNode(fixture, foreign ? fixture.pkg : undefined);
    const {contextClicks} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid,
    });
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    if (foreign) {
      assert.match(result.error?.message ?? '', /The active Studio workflow changed/);
      assert.equal(contextClicks(), 0);
    } else {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(contextClicks(), 1);
    }
  });
}

for (const redraw of ['visible', 'hidden', 'missing', 'covered']) {
  test(`LAB-6860.1 checks the ${redraw} canvas shape after clearing selection`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {contextClicks} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid,
    });
    const {card, addElement, document, page} = fixture;
    const {FmxGraph: graph, FNodes} = card.Controller.FController.FDiagram;
    const state = graph.view.getState(FNodes.FCollection[0].FCell);
    graph.view.getState = () => state;
    const oldShape = state.shape.node;
    const svg = oldShape.parentElement;
    const clear = graph.clearSelection;
    let body;
    graph.clearSelection = () => {
      clear();
      oldShape.remove();
      const shape = redraw === 'missing' ? undefined : addElement(svg, 'g');
      state.shape.node = shape;
      if (!shape) return;
      body = addElement(shape, 'rect');
      body.rect.x = 320;
      if (redraw === 'hidden') shape.style.display = 'none';
    };
    const hit = document.elementFromPoint.bind(document);
    const cover = addElement(document.body, 'div', {className: 'overlay'});
    document.elementFromPoint = (x, y) => redraw === 'covered' && body && x === body.rect.x + body.rect.width / 2
      ? cover : hit(x, y);
    const click = page.mouse.click;
    page.mouse.click = (x, y, options) => {
      if (options?.button === 'right') assert.equal(document.elementFromPoint(x, y), body);
      return click(x, y, options);
    };
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    if (redraw === 'visible') {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(contextClicks(), 1);
    } else {
      assert.match(result.error?.message ?? '', redraw === 'covered' ? /entry control is obscured/ : /node is not rendered/);
      assert.equal(contextClicks(), 0);
    }
  });
}

for (const selection of ['redrawn node', 'foreign cell', 'multiple cells', 'replaced cell']) {
  test(`LAB-6874 verifies the canvas menu after right click with ${selection}`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const tid = 'mn;mniAddSchedulerJobByNode';
    const {editor, fired, contextClicks} = mockContext(fixture, 'canvas_node', tid, {
      outcome: 'editor', path, nodeGuid: otherGuid,
    });
    const {FmxGraph: graph, FNodes} = fixture.card.Controller.FController.FDiagram;
    const [node] = FNodes.FCollection;
    const {shape} = graph.view.getState(node.FCell);
    const click = fixture.page.mouse.click;
    const otherCell = {};
    fixture.page.mouse.click = async (x, y, options) => {
      await click(x, y, options);
      if (options?.button !== 'right') return;
      if (selection === 'redrawn node') {
        const oldShape = shape.node;
        shape.node = fixture.addElement(oldShape.parentElement, 'g');
        const replacement = fixture.addElement(shape.node, 'rect');
        replacement.rect.x = 280;
        oldShape.remove();
      }
      if (selection === 'replaced cell') node.FCell = otherCell;
      graph.view.getState = cell => cell === node.FCell ? {shape} : null;
      graph.getSelectionCells = () => selection === 'foreign cell' ? [otherCell] :
        selection === 'multiple cells' ? [node.FCell, otherCell] : [node.FCell];
    };
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    assert.equal(contextClicks(), 1);
    if (selection === 'redrawn node') {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(fired, [tid]);
    } else {
      assert.match(result.error?.message ?? '', /The contextual selection changed before opening the scheduler editor/);
      assert.deepEqual(fired, []);
    }
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

for (const overlay of ['transient', 'persistent', 'x-mask', 'x-window', 'x-menu']) {
  test(`LAB-6837.1 handles ${overlay} over the canvas after switching tabs`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {contextClicks} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, canvasHit: 'image', canvasMask: 'bg-mask-message',
    });
    const {document, addElement, card, tab, page} = fixture;
    const form = document.querySelectorAll('[data-tid="MF;TF-1;ModelForm"]')[0];
    const body = form.querySelectorAll('rect')[0].getBoundingClientRect();
    card.Controller.FController.FView.el.dom = form;
    const activate = tab.click;
    const hit = document.elementFromPoint.bind(document);
    let cover;
    let waits = 0;
    tab.click = () => {
      activate();
      cover = overlay.startsWith('x-') ? addElement(form, 'div', {className: overlay}) : form;
    };
    document.elementFromPoint = (x, y) =>
      cover && x === body.x + body.width / 2 && y === body.y + body.height / 2 ? cover : hit(x, y);
    page.waitForTimeout = async ms => {
      waits++;
      if (overlay === 'transient') cover = null;
      else await new Promise(resolve => setTimeout(resolve, ms + 5));
    };
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    if (overlay === 'transient') {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(waits, 1);
      assert.equal(contextClicks(), 1);
    } else {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
      assert.equal(contextClicks(), 0);
      if (overlay === 'persistent') {
        assert.match(result.error.message, /Timed out waiting for addressed context row or node/);
        assert.ok(waits > 0);
      } else {
        assert.match(result.error.message, /Studio is busy before opening the add-task menu|entry control is obscured/);
        assert.equal(waits, 0);
      }
    }
  });
}

for (const canvasHit of ['foreign', 'otherNode']) {
  test(`refuses the canvas entry when ${canvasHit} covers the exact node`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {contextClicks} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, canvasHit,
    });
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    assert.match(result.error.message, /entry control is obscured/);
    assert.equal(contextClicks(), 0);
  });
}

for (const mask of ['x-mask', 'x-mask-msg']) {
  test('refuses the canvas entry while ModelForm carries ' + mask, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {contextClicks} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, canvasMask: 'bg-mask-message ' + mask,
    });
    const result = await run(fixture, 'cancel_add', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.match(result.error.message, /Studio is busy before scheduler entry/);
    assert.equal(contextClicks(), 0);
  });
}

test('the Navigator loading mask blocks contextual entry', async () => {
  const fixture = scheduler([]);
  const {contextClicks} = mockContext(fixture, 'package_tree', 'mn;btnAddSchedulerJob', {
    outcome: 'warning', navigatorMask: 'x-mask x-mask-msg',
  });
  const result = await run(fixture, 'create', {entry_source: 'package_tree'});
  assert.match(result.error.message, /busy before opening the add-task menu/);
  assert.equal(contextClicks(), 0);
});

for (const [source, tid] of entryCases) {
  test(`cancel_add verifies the prefilled target from ${source}`, async () => {
    const path = '/analyst/example.lgp';
    const nodeGuid = source === 'canvas_node' ? otherGuid : undefined;
    const fixture = scheduler([], {packagePath: path});
    const {editor, fired, navigator} = mockContext(fixture, source, tid, {
      outcome: 'editor', path, nodeGuid, navigatorMask: source === 'package_tree' ? 'x-mask' : undefined,
    });
    const result = await run(fixture, 'cancel_add', {package_path: path, entry_source: source,
      ...(nodeGuid && {node_guid: nodeGuid, node_name: 'Node'})});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.properties.main.package_path, path);
    assert.equal(result.output.properties.main.node_key, nodeGuid ?? '');
    assert.ok(!navigator?.checkVisibility());
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fired, [tid]);
  });
}

for (const [source, tid] of entryCases) {
  test(`returns a clean permission refusal from ${source}`, async () => {
    const path = '/analyst/example.lgp';
    const nodeGuid = source === 'canvas_node' ? otherGuid : undefined;
    const fixture = scheduler([], {packagePath: path});
    const {editor, fired} = mockContext(fixture, source, tid, {
      outcome: source === 'package_tree' ? 'silent' : 'permission', path, nodeGuid,
    });
    const result = await run(fixture, 'create', {package_path: path, entry_source: source,
      ...(nodeGuid && {node_guid: nodeGuid, node_name: 'Node'})});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'SCHEDULER_PERMISSION_REFUSED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fired, [tid]);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

for (const [source, presentation] of [['package_tree', 'warning'], ['packages_list', 'missing'], ['canvas_node', 'toast']]) {
  const itemTid = entryCases.find(([entry]) => entry === source)[1];
  test(`returns a clean draft refusal from ${source} via ${presentation}`, async () => {
    const nodeGuid = source === 'canvas_node' ? otherGuid : undefined;
    const fixture = scheduler([]);
    const {editor, fired} = mockContext(fixture, source, itemTid, {outcome: presentation, nodeGuid});
    const result = await run(fixture, 'create', {entry_source: source,
      ...(nodeGuid && {node_guid: nodeGuid, node_name: 'Node'})});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'SCHEDULER_DRAFT_PACKAGE_REFUSED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fired, presentation === 'missing' ? [] : [itemTid]);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

const draftToastText = 'Перед добавлением задачи необходимо сохранить пакет "Package1"';

function showDraftToast(fixture, tid, {rootTid = tid, color = 'warning', modal = false} = {}) {
  const toast = fixture.addElement(fixture.document.body, 'div', {
    tid: rootTid,
    className: 'x-window bg-notify-msg-color-' + color + (modal ? ' x-message-box' : ''),
    ext: {$className: 'Ext.window.Toast', modal},
  });
  fixture.addElement(toast, 'div', {tid: tid + ';cnt;cnt;cmp', text: draftToastText});
}

for (const {label, existing, invoke, draftRefusal, errorMessage} of [
  {
    label: 'recognizes a second warning with the same text',
    existing: 'toast',
    invoke: fixture => showDraftToast(fixture, 'toast-1'),
    draftRefusal: true,
  },
  {
    label: 'recognizes a numbered warning inside an untagged toast root',
    invoke: fixture => showDraftToast(fixture, 'toast-2', {rootTid: null}),
    draftRefusal: true,
  },
  {
    label: 'ignores an unchanged warning',
    existing: 'toast',
  },
  {
    label: 'ignores an unchanged numbered warning',
    existing: 'toast-1',
  },
  {
    label: 'ignores numbered text outside a toast',
    invoke: fixture => fixture.addElement(fixture.document.body, 'div', {
      tid: 'toast-1;cnt;cnt;cmp', text: draftToastText,
    }),
  },
  {
    label: 'keeps a numbered error toast on the dialog path',
    invoke: fixture => showDraftToast(fixture, 'toast-1', {color: 'error'}),
    errorMessage: /Unknown dialog after scheduler entry/,
  },
  {
    label: 'keeps a modal numbered warning on the dialog path',
    invoke: fixture => showDraftToast(fixture, 'toast-1', {modal: true}),
    errorMessage: /Unknown dialog after scheduler entry/,
  },
]) {
  test(`LAB-6944 draft canvas create ${label}`, async () => {
    const fixture = scheduler([]);
    if (existing) showDraftToast(fixture, existing);
    const itemTid = 'mn;mniAddSchedulerJobByNode';
    const {editor, fired} = mockContext(fixture, 'canvas_node', itemTid, {
      nodeGuid: otherGuid, onInvoke: () => invoke?.(fixture),
    });

    const result = await run(fixture, 'create', {
      entry_source: 'canvas_node', node_guid: otherGuid, node_name: 'Node',
    });

    assert.deepEqual(fired, [itemTid]);
    assert.equal(editor.applied(), 0);
    if (draftRefusal) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
      assert.equal(result.error.code, 'SCHEDULER_DRAFT_PACKAGE_REFUSED');
    } else {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
      assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
      if (errorMessage) assert.match(result.error.message, errorMessage);
    }
  });
}

for (const [source, presentation] of [['package_tree', 'warning'], ['packages_list', 'missing']]) {
  for (const command of ['create', 'cancel_add']) {
    test(`LAB-6901 ${command} whole_package refuses a draft from ${source} without saving`, async () => {
      const fixture = scheduler([]);
      const tid = 'mn;btnAddSchedulerJob';
      const {editor, fired, contextClicks} = mockContext(fixture, source, tid, {outcome: presentation});
      let saves = 0;
      for (const name of ['btnSave', 'btnSaveAs']) {
        const button = fixture.addElement(fixture.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;' + name, ext: {}});
        button.rect.x = name === 'btnSave' ? 100 : 180;
        button.click = () => { saves++; };
      }

      const result = await runWholePackage(fixture, command, {entry_source: source});

      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
      assert.equal(result.error.code, 'SCHEDULER_DRAFT_PACKAGE_REFUSED');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(contextClicks(), 1);
      assert.deepEqual(fired, presentation === 'missing' ? [] : [tid]);
      assert.equal(saves, 0);
      assert.equal(editor.applied(), 0);
      assert.deepEqual(fixture.root.childNodes, []);
      assert.equal(fixture.document.querySelectorAll('.x-window, .x-menu').length, 0);
    });
  }
}

for (const source of ['scheduler', 'package_tree']) {
  for (const command of ['create', 'cancel_add']) {
    test(`LAB-6901 ${command} whole_package from ${source} with a disabled node key`, async () => {
      const path = '/analyst/example.lgp';
      const fixture = scheduler([], {packagePath: path});
      const bind = bindRows(fixture);
      const caption = 'Whole package job';
      const onApply = modal => {
        const row = job(ownGuid);
        Object.assign(row.data, {Caption: caption, Enabled: true, NodeGuid: emptyGuid});
        fixture.root.childNodes.push(row);
        bind(row);
        modal.remove();
      };
      const editor = source === 'scheduler'
        ? mockEditor(fixture, onApply, {}, 'Add', {nodeKeyDisabled: true})
        : mockContext(fixture, source, 'mn;btnAddSchedulerJob', {
          outcome: 'editor', path, nodeKeyDisabled: true, onApply,
        }).editor;
      const persisted = mockEditor(fixture, undefined, {cbxPackageFileName: path, edtCaption: caption}, 'Edit');
      fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 920;

      const result = await runWholePackage(fixture, command, {entry_source: source, package_path: path, caption});

      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      if (command === 'create') {
        assert.equal(result.output.affected[0].node_key, '');
        assert.equal(result.output.affected[0].node_guid, emptyGuid);
        assert.equal(result.output.properties.main.node_key, '');
        assert.equal(result.output.properties.main.caption, caption);
        assert.equal(editor.applied(), 1);
        assert.equal(persisted.applied(), 0);
      } else {
        assert.equal(result.output.draft.main.caption, caption);
        assert.equal(result.output.draft.main.node_key, '');
        assert.equal(editor.applied(), 0);
        assert.deepEqual(fixture.root.childNodes, []);
      }
      assert.equal(fixture.document.querySelectorAll('[data-tid="MF;ModalWindow_JobEditor"]').length, 0);
    });
  }
}

const wholePackageJobs = [{user_name: 'analyst', guid: ownGuid}];
for (const [command, label, params] of [
  ['create', 'with both node fields', {node_guid: otherGuid, node_name: 'Node'}],
  ['create', 'with a node GUID', {node_guid: otherGuid}],
  ['cancel_add', 'with an empty node name', {node_name: ''}],
  ['create', 'from a canvas node', {entry_source: 'canvas_node'}],
  ['list', 'without an editor', {}],
  ['inspect', 'for an existing task', {jobs: wholePackageJobs}],
  ['cancel_edit', 'for an existing task', {jobs: wholePackageJobs}],
  ['delete', 'for an existing task', {jobs: wholePackageJobs}],
  ['edit', 'without a saved path', {jobs: wholePackageJobs}],
  ['create', 'from the scheduler without a saved path', {entry_source: 'scheduler'}],
  ['create', 'from a saved Navigator package without a saved path', {entry_source: 'package_tree'}],
]) {
  test(`LAB-6901 rejects ${command} whole_package ${label} before browser dispatch`, async () => {
    const fixture = scheduler([job(ownGuid)], {packagePath: '/analyst/example.lgp'});
    let browserCalls = 0;
    const result = await runWholePackage(fixture, command, params, () => { browserCalls++; });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.error.code, 'REQUEST_REJECTED');
    assert.equal(result.effect_possible, false);
    assert.equal(browserCalls, 0);
  });
}

for (const [source, tid] of [
  ['canvas_node', 'mn;mniAddSchedulerJobByNode'],
  ['package_tree', 'mn;btnAddSchedulerJobByNode'],
]) {
  for (const [nodeLabel, nodeName, nodeKey = otherGuid] of [
    ['JavaScript', ''], ['JS Label', 'TechNode1'], ['JS Label', 'DiagJS', 'DiagJS'],
  ]) {
    test(`LAB-6860.2 creates from ${source} with technical node name ${JSON.stringify(nodeName)} after switching tabs`, async () => {
      const path = '/analyst/example.lgp';
      const fixture = scheduler([], {packagePath: path});
      const bind = bindRows(fixture);
      const {editor, fired, navigator} = mockContext(fixture, source, tid, {
        outcome: 'editor', path, nodeGuid: otherGuid, nodeLabel, nodeName, nodeKey, treeGuidField: 'FGuid',
        navigatorMask: source === 'package_tree' ? 'x-mask' : undefined,
        onOpen() {
          fixture.activateScheduler();
          const canvas = fixture.card.Controller.FController.FDiagram?.FmxGraph.container;
          if (canvas) canvas.style.display = 'none';
        },
        onApply(modal) {
          const row = job(ownGuid);
          Object.assign(row.data, {Caption: 'Node job', Enabled: true, NodeGuid: otherGuid, NodeKey: nodeKey, NodeName: nodeName});
          fixture.root.childNodes.push(row);
          bind(row);
          modal.remove();
        },
      });
      const persisted = mockEditor(fixture, undefined, {cbxPackageFileName: path, edtCaption: 'Node job',
        edtNodeKey: nodeKey}, 'Edit');
      fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 920;
      const result = await run(fixture, 'create', {entry_source: source, package_path: path,
        node_guid: otherGuid, node_name: nodeName, caption: 'Node job'});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.affected[0].node_guid, otherGuid);
      assert.equal(result.output.affected[0].node_name, nodeName);
      assert.equal(result.output.affected[0].node_key, nodeKey);
      assert.equal(result.output.properties.main.node_key, nodeKey);
      assert.ok(!navigator?.checkVisibility());
      assert.deepEqual(fired, [tid]);
      assert.equal(editor.applied(), 1);
      assert.equal(persisted.applied(), 0);
    });
  }

  for (const [nodeLabel, nodeName] of [['JavaScript', ''], ['JS Label', 'TechNode1'], ['Node', null]]) {
    test(`refuses contextual create from ${source} using the visible label "${nodeLabel}" before the menu`, async () => {
      const path = '/analyst/example.lgp';
      const fixture = scheduler([], {packagePath: path});
      const {editor, contextClicks} = mockContext(fixture, source, tid, {
        outcome: 'editor', path, nodeGuid: otherGuid, nodeLabel, nodeName, onApply(modal) {
          const row = job(ownGuid);
          Object.assign(row.data, {NodeKey: otherGuid, NodeGuid: otherGuid, NodeName: nodeName ?? '', Enabled: true});
          fixture.root.childNodes.push(row);
          modal.remove();
        },
      });
      const receipt = await run(fixture, 'create', {entry_source: source, package_path: path,
        node_guid: otherGuid, node_name: nodeLabel});
      assert.deepEqual({status: receipt.status, possible: receipt.effect_possible, clean: receipt.cleanup_complete,
        clicks: contextClicks(), applies: editor.applied(), jobs: fixture.root.childNodes.length},
      {status: 'NOT_APPLIED', possible: false, clean: true, clicks: 0, applies: 0, jobs: 0});
    });
  }

  test(`LAB-6860.2 cancels the owned editor when the node name from ${source} changes after switching tabs`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {editor, fired, navigator} = mockContext(fixture, source, tid, {
      outcome: 'editor', path, nodeGuid: otherGuid, navigatorMask: source === 'package_tree' ? 'x-mask' : undefined,
      onOpen(model) {
        fixture.activateScheduler();
        model.Name = Promise.resolve('Renamed');
      },
    });
    const receipt = await run(fixture, 'create', {entry_source: source, package_path: path,
      node_guid: otherGuid, node_name: 'Node', caption: 'Node job'});
    assert.equal(editor.applied(), 0);
    assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt.error));
    assert.equal(receipt.error.code, 'SCHEDULER_EDITOR_REFUSED');
    assert.match(receipt.error.message, /The node name does not match the requested GUID/);
    assert.ok(!navigator?.checkVisibility());
    assert.equal(receipt.effect_possible, false);
    assert.equal(receipt.cleanup_complete, true);
    assert.deepEqual(fired, [tid]);
    assert.deepEqual(fixture.root.childNodes, []);
    assert.equal(fixture.document.querySelectorAll('[data-tid="MF;ModalWindow_JobEditor"]').length, 0);
  });
}

for (const [change, message] of [
  ['foreign tab', /contextual scheduler source tab changed/],
  ['missing node', /prepared canvas node is unavailable/],
  ['foreign workflow', /contextual scheduler source workflow changed/],
  ['replaced tab', /contextual scheduler source card changed/],
]) {
  test(`LAB-6860.2 refuses contextual Apply after ${change}`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {card, main, document, addElement} = fixture;
    const {editor} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid,
      onOpen() {
        fixture.activateScheduler();
        if (change === 'foreign tab') {
          const tab = addElement(document.body, 'button', {className: 'x-tab-active'});
          main.Items.Workspace.getActiveTab().tab.el.dom.classList.remove('x-tab-active');
          main.Items.Workspace.getActiveTab = () => ({tab: {el: {dom: tab}}});
        }
        if (change === 'missing node') card.Controller.FController.FDiagram.FNodes.FCollection = [];
        if (change === 'foreign workflow') card.Controller.Node.data.node = {};
        if (change === 'replaced tab') card.tab = null;
      },
    });
    const result = await run(fixture, 'create', {
      entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'Node',
    });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
    assert.match(result.error.message, message);
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

for (const [nodeName, nodeKey] of [['', 'NotAGuid'], ['DiagJS', 'OtherName']]) {
  test(`LAB-6837.3 refuses prefilled key ${nodeKey} for node name "${nodeName}"`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const {editor} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, nodeName, nodeKey,
    });
    const result = await run(fixture, 'create', {entry_source: 'canvas_node', package_path: path,
      node_guid: otherGuid, node_name: nodeName});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'SCHEDULER_EDITOR_REFUSED');
    assert.match(result.error.message, /The new editor already has another target/);
    assert.equal(editor.applied(), 0);
    assert.deepEqual(fixture.root.childNodes, []);
  });
}

test('LAB-6837.3 rejects a persisted name key with a different NodeGuid', async () => {
  const path = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath: path});
  const bind = bindRows(fixture);
  const {editor} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
    outcome: 'editor', path, nodeGuid: otherGuid, nodeName: 'DiagJS', nodeKey: 'DiagJS',
    onApply(modal) {
      const row = job(ownGuid);
      Object.assign(row.data, {Enabled: true, NodeKey: 'DiagJS', NodeName: 'DiagJS', NodeGuid: ownGuid});
      fixture.root.childNodes.push(row);
      bind(row);
      modal.remove();
    },
  });
  const result = await run(fixture, 'create', {entry_source: 'canvas_node', package_path: path,
    node_guid: otherGuid, node_name: 'DiagJS'});
  assert.equal(editor.applied(), 1);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result.error));
  assert.match(result.error.message, /The new scheduler target or caption could not be verified/);
});

test('LAB-6810.6 accepts an empty persisted name for a verified GUID target', async () => {
  const path = '/analyst/example.lgp';
  const fixture = scheduler([], {packagePath: path});
  const bind = bindRows(fixture);
  const normalizedGuid = otherGuid.slice(1, -1).toLowerCase();
  const {editor} = mockContext(fixture, 'canvas_node', 'mn;mniAddSchedulerJobByNode', {
    outcome: 'editor', path, nodeGuid: otherGuid, nodeName: 'DiagJS', onApply(modal) {
      const row = job(ownGuid);
      Object.assign(row.data, {Enabled: true, NodeGuid: normalizedGuid, NodeKey: normalizedGuid});
      fixture.root.childNodes.push(row);
      bind(row);
      modal.remove();
    },
  });
  mockEditor(fixture, undefined, {cbxPackageFileName: path, edtNodeKey: otherGuid}, 'Edit');
  fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 920;
  const result = await run(fixture, 'create', {
    entry_source: 'canvas_node', package_path: path, node_guid: otherGuid, node_name: 'DiagJS',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.affected[0].node_name, '');
  assert.equal(result.output.affected[0].node_guid, normalizedGuid);
  assert.equal(editor.applied(), 1);
});

test('LAB-6823.5 edit waits for the whole-package target with GUID_NULL and caption', async () => {
  const packagePath = '/analyst/example.lgp';
  const record = job(ownGuid);
  Object.assign(record.data, {NodeKey: otherGuid, NodeGuid: otherGuid, NodeName: 'Node'});
  const fixture = scheduler([record], {packagePath});
  bindRows(fixture)(record);
  const fields = {cbxPackageFileName: packagePath, edtCaption: record.data.Caption,
    edtNodeKey: otherGuid, chkEnabled: false};
  const editor = mockEditor(fixture, modal => {
    fixture.page.waitForTimeout = async () => {
      Object.assign(record.data, {Caption: 'Changed', NodeKey: '', NodeGuid: '{' + emptyGuid + '}', NodeName: ''});
      Object.assign(fields, {edtCaption: 'Changed', edtNodeKey: ''});
    };
    modal.remove();
  }, fields, 'Edit');
  const result = await run(fixture, 'edit', {jobs: addresses([record]), package_path: packagePath,
    whole_package: true, caption: 'Changed'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.affected[0].caption, 'Changed');
  assert.equal(result.output.affected[0].node_guid, '{' + emptyGuid + '}');
  assert.equal(editor.applied(), 1);
});

for (const [scenario, draftKey, nodeKey, nodeGuid, nodeName, succeeds] of [
  ['matching name with GUID_NULL', 'DiagJS', 'DiagJS', emptyGuid, 'DiagJS', true],
  ['foreign GUID', 'DiagJS', 'DiagJS', ownGuid, 'DiagJS', false],
  ['empty name', 'DiagJS', 'DiagJS', emptyGuid, '', false],
  ['different name', 'DiagJS', 'DiagJS', emptyGuid, 'Other', false],
  ['different key', 'DiagJS', 'Other', emptyGuid, 'DiagJS', false],
  ['GUID key replacing a name', 'DiagJS', otherGuid, otherGuid, 'DiagJS', false],
  ['name key replacing a GUID', otherGuid, 'DiagJS', otherGuid, 'DiagJS', false],
]) {
  test(`LAB-6874 verifies a contextual node row with ${scenario}`, async () => {
    const path = '/analyst/example.lgp';
    const fixture = scheduler([], {packagePath: path});
    const bind = bindRows(fixture);
    const {editor} = mockContext(fixture, 'package_tree', 'mn;btnAddSchedulerJobByNode', {
      outcome: 'editor', path, nodeGuid: otherGuid, nodeName: 'DiagJS', nodeKey: draftKey,
      onApply(modal) {
        const row = job(ownGuid);
        Object.assign(row.data, {NodeKey: nodeKey, NodeGuid: nodeGuid, NodeName: nodeName, Enabled: true});
        fixture.root.childNodes.push(row);
        bind(row);
        modal.remove();
      },
    });
    mockEditor(fixture, undefined, {cbxPackageFileName: path, edtNodeKey: draftKey}, 'Edit');
    fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 920;
    const result = await run(fixture, 'create', {entry_source: 'package_tree', package_path: path,
      node_guid: otherGuid, node_name: 'DiagJS'});
    assert.equal(editor.applied(), 1);
    if (succeeds) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      const {node_key, node_guid, node_name} = result.output.affected[0];
      assert.deepEqual([node_key, node_guid, node_name], ['DiagJS', emptyGuid, 'DiagJS']);
      assert.equal(result.output.properties.main.node_key, draftKey);
    } else {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.match(result.error?.message ?? '', /The new scheduler target or caption could not be verified/);
    }
  });
}

async function checkNodeSelector(transition, options = {}) {
  const packagePath = '/analyst/example.lgp';
  const existing = options.command === 'cancel_edit' ? job(ownGuid) : null;
  if (existing) Object.assign(existing.data, {NodeKey: ownGuid, NodeGuid: ownGuid});
  const fixture = scheduler(existing ? [existing] : [], {packagePath});
  const bind = bindRows(fixture);
  if (existing) bind(existing);
  const win = 'MF;ModalWindow_JobEditor';
  const keyTid = win + ';JobEditor;edtNodeKey';
  const editor = mockEditor(fixture, modal => {
    const row = job(ownGuid);
    Object.assign(row.data, {NodeKey: otherGuid, NodeGuid: transition === 'GUID_NULL' ? emptyGuid : otherGuid,
      NodeName: 'Node', Enabled: true});
    fixture.root.childNodes.push(row);
    bind(row);
    modal.remove();
  }, existing ? {cbxPackageFileName: packagePath, edtNodeKey: ownGuid, chkEnabled: false} : {},
    existing ? 'Edit' : 'Add');
  const add = fixture.document.querySelectorAll('[data-tid="' + prefix + (existing ? ';btnEdit' : ';btnAdd') + '"]')[0];
  const open = add.click;
  let picks = 0;
  const closed = observeStage(fixture, 'node:closed');
  add.click = () => {
    open();
    const modal = fixture.document.querySelectorAll('[data-tid="' + win + '"]')[0];
    const trigger = fixture.addElement(modal, 'button', {tid: keyTid + ';trg_trgSelectNode', ext: {}});
    trigger.rect.x = 950;
    if (transition === 'trigger') {
      trigger.classList.add('bg-select-node-trigger-disabled');
      fixture.page.waitForTimeout = async () => { trigger.classList.remove('bg-select-node-trigger-disabled'); };
    }
    trigger.click = () => {
      const tid = 'MF;ModalWindow_NodeSelector';
      const selector = fixture.addElement(fixture.document.body, 'div', {tid, className: 'x-window', ext: {modal: true}});
      const body = fixture.addElement(selector, 'div', {tid: tid + ';NodeSelector',
        ext: {$className: 'bg.app.scheduler.view.NodeSelector'}});
      const bodyTid = tid + ';NodeSelector;';
      const treeMode = fixture.addElement(body, 'button', {tid: bodyTid + 'btnTreeMode', ext: {}, className: 'x-btn-pressed'});
      const tableMode = fixture.addElement(body, 'button', {tid: bodyTid + 'btnTableMode', ext: {}});
      const named = fixture.addElement(body, 'button', {tid: bodyTid + 'btnNamedOnly', ext: {}});
      [treeMode, tableMode, named].forEach((el, i) => { el.rect.x = 150 + 130 * i; });
      named.click = () => named.classList.add('x-btn-pressed');
      const input = fixture.addElement(body, 'input', {tid: bodyTid + 'edtNodeFilter', ext: {
        value: transition === 'clear filter' ? 'missing' : '',
        getValue() { return this.value; },
        setValue(value) { this.value = value; },
      }});
      const filter = fixture.components.get(input.id);
      const clear = fixture.addElement(body, 'button', {tid: bodyTid + 'edtNodeFilter;trg_ClearFilterTrigger'});
      clear.rect.x = 520;
      clear.click = () => filter.setValue('');
      const data = [
        {GlobalNodeID: ownGuid, Name: '', DisplayName: 'Duplicate caption', Path: 'Top'},
        {GlobalNodeID: otherGuid, Name: 'Node', DisplayName: 'Duplicate caption', Path: 'Nested'},
      ];
      if (options.fullTable) {
        for (let index = 3; index <= 24; index++) {
          data.push({
            GlobalNodeID: ownGuid.replace(/001}$/, String(index).padStart(3, '0') + '}'),
            Name: index % 2 === 0 ? 'Item' + index : '',
            DisplayName: index === 3 ? 'Unnamed Node' : 'Item ' + index,
            Path: 'Top',
          });
        }
      }
      if (transition === 'duplicate GUID') data[0].GlobalNodeID = otherGuid;
      if (transition === 'duplicate name') data[0].Name = 'Node';
      const records = data.map(fields => ({data: fields, isLeaf: () => true}));
      const root = {childNodes: records, isLoaded: () => true, isRoot: () => true};
      const grids = {};
      let direction;
      let checked = false;
      const apply = fixture.addElement(selector, 'button', {tid: tid + ';btnApply', ext: {disabled: true}});
      for (const mode of ['tree', 'table']) {
        const table = mode === 'table';
        const columns = [];
        const shown = () => records.filter(({data}) =>
          (!filter.value || [data.Name, data.DisplayName].some(value => value.includes(filter.value))) &&
          (!named.classList.contains('x-btn-pressed') || data.Name));
        const store = () => {
          const visibleRows = shown();
          if (table && direction === 'DESC') visibleRows.reverse();
          return fixture.makeStore(records, {
            visibleRows, filtered: visibleRows.length !== records.length, loaded: !table,
            totalCount: transition === 'incomplete store' || !table && options.treeProjection ?
              records.length + 1 : table ? 0 : visibleRows.length,
          });
        };
        const rows = new Map();
        const gridName = table ? 'GridNodeSelector' : 'TreeNodeSelector';
        const grid = fixture.addElement(body, 'div', {tid: bodyTid + gridName, ext: {
          $className: 'bg.app.scheduler.view.' + gridName, getColumns: () => columns,
          getStore: () => ({...store(), getRoot: () => table ? null : root,
            getModel: () => table ? {$className: 'bg.app.scheduler.ModelItemFlatNodeModel'} : null,
            sort: (_field, value) => { direction = value; },
            getSorters: () => ({first: () => ({getProperty: () => 'GlobalNodeID', getDirection: () => direction})}),
          }),
          getView: () => ({
            getRecord: row => [...rows].find(([, candidate]) => candidate === row)?.[0],
            getNode: record => shown().includes(record) ? rows.get(record) : null,
          }),
        }});
        const names = table ? ['DisplayName', 'Guid', 'Name', 'Path'] : ['DisplayName', 'Guid', 'Name'];
        const col = key => 'col' + (table ? '' : 'Tree') + key;
        for (const key of names) {
          const el = fixture.addElement(grid, 'div', {tid: bodyTid + col(key)});
          columns.push({dataIndex: key === 'Guid' ? 'GlobalNodeID' : key, el: {dom: el}});
        }
        for (const [index, record] of records.entries()) {
          const row = fixture.addElement(grid, 'div', {className: 'x-grid-item'});
          rows.set(record, row);
          for (const key of names) {
            const cell = fixture.addElement(row, 'span', {
              tid: tid + ';' + col(key), text: record.data[key === 'Guid' ? 'GlobalNodeID' : key],
            });
            if (key !== 'Guid') continue;
            const icon = fixture.addElement(cell, 'img', {
              className: 'x-action-col-icon bg-node-unchecked', attrs: {role: 'button'},
            });
            icon.rect = {x: 650, y: 180 + index * 36, width: 50, height: 28};
            if (index !== 1) continue;
            if (transition === 'clipped row') clipPickerRow(fixture, grid, row, icon);
            icon.click = () => {
              picks++;
              fixture.page.waitForTimeout = async () => {
                checked = true;
                icon.className = 'x-action-col-icon bg-node-checked';
                fixture.page.waitForTimeout = async () => { fixture.components.get(apply.id).disabled = false; };
              };
            };
            grids[mode] = {grid, icon};
          }
        }
      }
      const setMode = mode => {
        for (const [key, button] of [['tree', treeMode], ['table', tableMode]]) {
          button.classList[key === mode ? 'add' : 'remove']('x-btn-pressed');
          const {grid, icon} = grids[key];
          grid.style.display = key === mode ? '' : 'none';
          icon.className = 'x-action-col-icon ' + (checked && transition !== 'lost selection' ?
            'bg-node-checked' : 'bg-node-unchecked');
          // The fixture only attaches the active view, like the live picker swaps its tabs.
          if (key === mode) body.appendChild(grid);
          else grid.remove();
        }
      };
      treeMode.click = () => setMode('tree');
      tableMode.click = () => setMode('table');
      setMode('tree');
      const cancel = fixture.addElement(selector, 'button', {tid: tid + ';btnCancel', ext: {}});
      cancel.rect.x = 925;
      cancel.click = () => selector.remove();
      if (['mask', 'foreign dialog', 'foreign menu'].includes(transition)) {
        const mask = fixture.addElement(selector, 'div', {className: 'x-mask-msg'});
        fixture.page.waitForTimeout = async () => { mask.remove(); };
        if (transition === 'foreign dialog')
          fixture.addElement(fixture.document.body, 'div', {className: 'x-window'});
        if (transition === 'foreign menu')
          fixture.addElement(fixture.document.body, 'div', {className: 'x-menu'});
      }
      apply.rect.x = 780;
      apply.click = () => {
        const field = fixture.document.querySelectorAll('[data-tid="' + keyTid + '"]')[0];
        fixture.components.get(field.id).setValue(otherGuid);
        selector.remove();
        if (transition.startsWith('residual mask')) {
          const suffix = transition.endsWith('Cancel') ? ';btnCancel' : ';JobEditor;t.br;tb';
          const mask = coverEditorControl(fixture, editorElement(fixture, suffix), {className: 'x-mask'});
          fixture.page.waitForTimeout = async () => { mask.remove(); };
        }
      };
    };
  };
  if (!existing) {
    mockEditor(fixture, undefined, {cbxPackageFileName: packagePath, edtNodeKey: otherGuid}, 'Edit');
    fixture.document.querySelectorAll('[data-tid="' + prefix + ';btnEdit"]')[0].rect.x = 493;
  }
  const result = await run(fixture, options.command ?? 'create', {
    package_path: packagePath, node_guid: otherGuid, node_name: 'Node',
    ...(existing ? {jobs: addresses([existing])} : {}), ...options.parameters,
  });
  if (options.check) {
    options.check({result, picks, applied: editor.applied()});
    return;
  }
  if (transition.startsWith('residual mask')) {
    assert.deepEqual(closed.map(attempt => attempt.result), [null, true]);
  }
  if (transition.startsWith('foreign ')) {
    assert.match(result.error.message, /Studio is busy or another dialog is open/);
    assert.equal(picks, 0);
    assert.equal(editor.applied(), 0);
    return;
  }
  assert.equal(picks, 1);
  assert.equal(editor.applied(), 1);
  if (transition === 'GUID_NULL') {
    assert.equal(result.status, 'AMBIGUOUS');
    assert.match(result.error?.message ?? '', /The new scheduler target or caption could not be verified/);
    return;
  }
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.affected[0].node_guid, otherGuid);
}

for (const transition of ['checkmark', 'trigger', 'mask', 'foreign dialog', 'foreign menu', 'GUID_NULL']) {
  test('LAB-6823.6 handles NodeSelector transition ' + transition, () => checkNodeSelector(transition));
}

test('NodeSelector scrolls a clipped row before clicking its checkmark', () => checkNodeSelector('clipped row'));

for (const control of ['main tab', 'Cancel']) {
  test(`LAB-6916 node picker waits for residual mask on ${control}`, () => checkNodeSelector('residual mask on ' + control));
}

test('cancel_add reads all 24 rows of the local node table without extra options', () =>
  checkNodeSelector('checkmark', {
    fullTable: true,
    command: 'cancel_add',
    parameters: {node_selector_mode: 'table', node_guid: undefined, node_name: undefined},
    check({result, picks, applied}) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.node_selector, {
        mode: 'table', total_rows: 24, complete: true, truncated: false, named_only: false,
        filter: '', sort_by_guid: null, checked_guid: null, preserved_after_switch: null,
      });
      assert.equal(picks, 0);
      assert.equal(applied, 0);
    },
  }));

test('table picker scrolls to the exact GUID with sort, search and named-only, then preserves it in the tree', () =>
  checkNodeSelector('clipped row', {
    fullTable: true,
    parameters: {node_selector_mode: 'table', sort_by_guid: 'DESC', named_only: true, node_filter: 'Node', verify_mode_switch: true},
    check({result, picks, applied}) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(picks, 1);
      assert.equal(applied, 1);
      assert.deepEqual(result.output.node_selector, {
        mode: 'table', total_rows: 1, complete: true, truncated: false, named_only: true,
        filter: 'Node', sort_by_guid: 'DESC', checked_guid: otherGuid, preserved_after_switch: true,
      });
    },
  }));

test('table picker verifies the checked GUID in a tree whose row count differs from the flat collection', () =>
  checkNodeSelector('checkmark', {
    treeProjection: true,
    parameters: {node_selector_mode: 'table', verify_mode_switch: true},
    check({result, picks, applied}) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.node_selector.mode, 'table');
      assert.equal(result.output.node_selector.complete, true);
      assert.equal(result.output.node_selector.checked_guid, otherGuid);
      assert.equal(result.output.node_selector.preserved_after_switch, true);
      assert.equal(result.output.affected[0].node_guid, otherGuid);
      assert.equal(picks, 1);
      assert.equal(applied, 1);
    },
  }));

for (const node_filter of [null, '']) {
  test('cancel_add clears the node filter through its trigger: ' + JSON.stringify(node_filter), () =>
    checkNodeSelector('clear filter', {
      command: 'cancel_add',
      parameters: {node_selector_mode: 'table', node_filter, named_only: false,
        node_guid: undefined, node_name: undefined, package_path: undefined},
      check({result, picks, applied}) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.equal(result.output.node_selector.filter, '');
        assert.equal(result.output.node_selector.total_rows, 2);
        assert.equal(result.output.node_selector.checked_guid, null);
        assert.equal(picks, 0);
        assert.equal(applied, 0);
      },
    }));
}

test('table search can observe a complete empty result and cancel the draft', () => checkNodeSelector('checkmark', {
  command: 'cancel_add',
  parameters: {node_selector_mode: 'table', node_filter: 'absent', node_guid: undefined, node_name: undefined},
  check({result, picks, applied}) {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.equal(result.output.node_selector.total_rows, 0);
    assert.equal(result.output.node_selector.complete, true);
    assert.equal(picks, 0);
    assert.equal(applied, 0);
  },
}));

for (const [problem, message] of [
  ['duplicate GUID', /duplicate GUIDs/], ['duplicate name', /node name is ambiguous/],
  ['incomplete store', /node picker list is incomplete/], ['lost selection', /GUID was lost/],
]) {
  test('table picker refuses ' + problem + ' without applying', () => checkNodeSelector(problem, {
    treeProjection: problem === 'lost selection',
    parameters: {node_selector_mode: 'table', verify_mode_switch: true},
    check({result, picks, applied}) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
      assert.match(result.error.message, message);
      assert.equal(applied, 0);
      assert.equal(picks, Number(problem === 'lost selection'));
    },
  }));
}

test('an incomplete tree in the requested selection mode is still refused', () =>
  checkNodeSelector('checkmark', {
    treeProjection: true,
    check({result, picks, applied}) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
      assert.match(result.error.message, /node picker list is incomplete/);
      assert.equal(picks, 0);
      assert.equal(applied, 0);
    },
  }));

test('cancel_edit preserves the saved node key after verifying a different checked GUID across modes', () =>
  checkNodeSelector('checkmark', {
    command: 'cancel_edit',
    parameters: {node_selector_mode: 'tree', verify_mode_switch: true},
    check({result, picks, applied}) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.node_selector.checked_guid, otherGuid);
      assert.equal(result.output.node_selector.preserved_after_switch, true);
      assert.equal(result.output.draft.main.node_key, ownGuid);
      assert.equal(result.output.items[0].node_key, ownGuid);
      assert.equal(picks, 1);
      assert.equal(applied, 0);
    },
  }));

test('inspection still retrieves a verified scheduler receipt after its transport reply is lost', async () => {
  const fixture = scheduler([job(ownGuid)]);
  let lost = false;
  const runtime = createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: async code => {
      const result = await runInNewContext(code, fixture.globals)(fixture.page);
      if (!lost && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true')) {
        lost = true;
        throw Error('Transport lost the completed reply');
      }
      return result;
    },
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_scheduler_jobs'), {
    operation_id: 'lost-list', document_id: 'doc-1', workflow_id: 'wf-1', command: 'list',
  });
  assert.equal(result.status, 'AMBIGUOUS');
  await runtime.inspect({operationId: 'lost-list'});
  assert.equal(runtime.hasUnsettledWork(), false);
});
