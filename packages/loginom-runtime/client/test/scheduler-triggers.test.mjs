import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_scheduler_triggers';
const guid = '00000000-0000-4000-8000-000000000001';
const address = {user_name: 'analyst', guid};
const ids = {operation_id: 'triggers-1', document_id: 'doc-1', workflow_id: 'wf-1'};

function schedulerRuntime(fixture, execute = code => runInNewContext(code, fixture.globals)(fixture.page)) {
  const evaluate = fixture.page.evaluate;
  fixture.page.evaluate = async (code, arg) => typeof code === 'string'
    ? structuredClone(await runInNewContext(code, fixture.globals))
    : evaluate(code, arg);
  return createActionRuntime({...fixture.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute,
  });
}

async function run(fixture, command, options = {}) {
  const operation = findStudioOp(tool);
  assert.equal(operation?.mutates_package, false);
  return schedulerRuntime(fixture).runStudioOp(operation, {...ids, command, ...options});
}

test('imports the scheduler schema helper by its exported name', async () => {
  const source = await readFile(new URL('../lib/studio-ops/scheduler-triggers.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bstudioObjectSchema\s+as\s+/);
});

const schema = findStudioOp(tool).tool.inputSchema.properties;
const dependencyAdd = schema.dependencies.items.oneOf.find(option => option.properties.op.const === 'add');
const variableAdd = schema.variables.items.oneOf.find(option => option.properties.op.const === 'add');
for (const [field, description, expected] of [
  ['tool', findStudioOp(tool).tool.description,
    /dock_scheduler_jobs with command="open", then command="list" \(omit entry_source on open\/list\)/],
  ['period_type', schema.schedule.properties.period_type.description,
    /1=milliseconds \(min period_count 10\), 2=seconds, 3=minutes, 4=hours, 5=days, 6=weeks, 7=months/],
  ['statuses', dependencyAdd.properties.statuses.description, /3=completed, 4=cancelled\/timed out, 5=error/],
  ['data_type', variableAdd.properties.data_type.description,
    /1=Boolean, 2=DateTime, 3=Float, 4=Integer, 5=String\. Omit when is_null:true/],
  ['jobs', schema.jobs.description, /Exactly one owned task address.*Omit jobs on command="return"/],
  ['refresh', schema.refresh.description, /Only for command="list_dest_variables"\. Omit on all other commands/],
  ['allow_save_package', schema.allow_save_package.description,
    /Only for command="edit_triggers".*save_package enabled.*explicitly authorized.*Omit on all other commands/],
]) {
  test(`scheduler trigger description explains ${field}`, () => {
    assert.match(description ?? '', expected);
  });
}

for (const [command, options, message] of [
  ['return', {}, /Omit jobs when command is "return"/],
  ['edit_triggers', {}, /"edit_triggers" requires at least one section: schedule, dependencies, startup, or variables/],
  ['inspect_triggers', {schedule: {repeat: false}},
    /Section parameters .* only valid for edit_triggers or cancel_edit_triggers, not "inspect_triggers"/],
  ['inspect_triggers', {variables: [{op: 'add', name: 'Example'}]},
    /Section parameters .* only valid for edit_triggers or cancel_edit_triggers, not "inspect_triggers"/],
  ['edit_triggers', {startup: true, verify_period_round_trip: true},
    /"verify_period_round_trip" is only valid for command="cancel_edit_triggers"/],
  ['inspect_triggers', {refresh: true}, /"refresh" is only valid for command="list_dest_variables"/],
  ['cancel_edit_triggers', {startup: false, allow_save_package: true},
    /"allow_save_package" is only valid for command="edit_triggers"/],
]) {
  test(`rejects scheduler trigger command parameters before browser work: ${command} ${JSON.stringify(options)}`, async () => {
    const execute = test.mock.fn();
    const runtime = schedulerRuntime(createStudioFixture(), execute);
    await assert.rejects(runtime.runStudioOp(findStudioOp(tool), {...ids, command, jobs: [address], ...options}), message);
    assert.equal(execute.mock.callCount(), 0);
  });
}

test('return confirms the prepared scenario without saving a package', async () => {
  const receipt = await run(createStudioFixture({readOnly: true}), 'return');
  assert.equal(receipt.status, 'SUCCEEDED', receipt.error?.message);
  assert.equal(receipt.output.package_saved, false);
});

const windowTid = 'MF;ModalWindow_JobEditor';
const j = windowTid + ';JobEditor';
const prefix = 'MF;TF-2;SchedulerForm';
const nextGuid = '00000000-0000-4000-8000-000000000002';
const otherGuid = '00000000-0000-4000-8000-000000000003';
const weekButtons = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const monthButtons = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const scheduledStart = '2030-01-03T08:00:00Z';

function schedulerFixture({enabled = false, savable = false, packagePath = '/analyst/demo.lgp',
  dependencies = [], variables = [], predecessorLinks = [], onApply, onCancel, injectScheduleMask = false,
  reloadRowIds = false, delayedMainTab = false, disableFiltersWithoutStart = false, hideEndTime = false,
  schedulerMask, dateBlur = false, nullDependencyIndex = false, autoEditDependency = false, renumberDependencies = false,
  ajaxStores = false, incompleteStore, localRefresh, filteredTypes = false, variableGridFilter,
  lowDestTotal = false, disabledApply = false, nullVariableIndex = false, pluginCommit = false,
  mirrorJobGuid = false, ambiguousTypeList = false, variableDraftValue,
  destMouseOnly = false, destInitiallySelected = false, includeNullDestination = false, coldNamePicker = false,
  cellSelection = false, delayedTimeClear = false, canonicalizeFloat = false, deletedCellOnly = false,
  disableVariableTypeTrigger = false, delayedEndVisibility = false, ignoreEndClear = false,
  defaultTabs = ['t.br;tb', 'tabSchedule', 'tabTime'], forgetTimeOnWeeks = false, variableValueError} = {}) {
  const fixture = createStudioFixture({packagePath});
  const {addElement, document, components, makeStore, main, tab} = fixture;
  let number = 0;
  let applied = 0;
  let cancelled = 0;
  let acceptedMessages = 0;
  let refreshes = 0;
  let destCancelled = 0;
  let variableCancelled = 0;
  let variableApplied = 0;
  let editorLoads = 0;
  let pendingBlur;
  let delay;
  let waited = 0;
  const completedCells = [];
  const scheduleEdits = [];
  const refreshListeners = new Map();
  if (localRefresh) {
    const now = Date.now();
    fixture.globals.Date = class extends Date { static now() { return now + waited; } };
  }
  const cmp = el => components.get(el.id);
  const el = (parent, tid, ext = {}, {className = '', text = '', tag = 'div', attrs} = {}) => {
    const child = addElement(parent, tag, {tid, ext, text, className, attrs});
    const position = number++ % 420;
    child.rect = {x: 2 + 60 * (position % 20), y: 5 + 32 * Math.floor(position / 20), width: 52, height: 24};
    child.getClientRects = () => child.checkVisibility() ? [child.rect] : [];
    child.querySelector = selector => child.querySelectorAll(selector)[0] ?? null;
    return child;
  };
  const button = (parent, tid, click, ext = {}) => {
    const control = el(parent, tid, ext, {tag: 'button'});
    control.click = click;
    return control;
  };
  const field = (parent, tid, value, options = {}) => {
    const {change, disabled, valid, ...extra} = options;
    return cmp(el(parent, tid, {
      value, getValue() { return this.value; },
      setValue(next) { this.value = next; change?.(next); },
      isDisabled: disabled, isValid: valid ?? (() => true), getErrors: () => [], ...extra,
    }, {tag: 'input'}));
  };
  const store = (records, singleCell = false) => {
    const selected = [];
    let filter = '';
    const viewNodes = new Map();
    const view = {getNode: record => viewNodes.get(record), getRecord: node => node.record};
    const visible = () => records.filter(record => !filter || record.data.Name.toLowerCase().includes(filter));
    const nativeStore = {
      getRange: visible, getCount: () => visible().length, getTotalCount: () => visible().length,
      indexOf: record => visible().indexOf(record),
      getData: () => ({items: visible(), getSource: () => ({items: records})}),
      isLoading: () => false, isLoaded: () => true, complete: true, loadCount: 1,
    };
    const selection = {
      deselectAll: () => selected.splice(0),
      select(targets) {
        if (singleCell && Array.isArray(targets)) return;
        selected.splice(0, selected.length, ...[targets].flat());
      },
      getSelection: () => [...selected],
    };
    return {records, view, viewNodes, nativeStore, selection, filterBy: value => { filter = (value ?? '').toLowerCase(); }};
  };
  const initial = {
    cbxPackageFileName: packagePath, edtNodeKey: '', edtCaption: 'My task', edtDescription: 'Keep this',
    chkEnabled: enabled, edtStartTime: null, edtEndTime: null, chkRepeat: true, chkStartIfMissedSchedule: false,
    edtPeriodCount: 1, cbbPeriodType: 4, chkStartOnServerStartup: false, chkSkipOverlappedExecution: true,
    chkTeach: false, chkSavePackage: savable, chkStopTimeout: false, edtStopTimeoutCount: 1, cbbStopTimeoutUnit: 4,
    edtHistoryCount: 123, cbxDeactivateUpstreamOnCompletion: 0,
    edtTimeFilterStart: null, edtTimeFilterEnd: null,
  };
  const links = entries => entries.map(([JobGuid, StatusesArray], Index) => ({
    $id: 'dep-' + Index, Index, JobGuid, JobGuid2: mirrorJobGuid ? JobGuid : guid,
    Statuses: StatusesArray.reduce((mask, code) => mask | 1 << code, 0), StatusesArray,
  }));
  const initialVars = variables.map(([Name, DataType, Value], Index) =>
    ({$id: 'var-' + Index, Index, Name, DataType, Value, DestDisplayName: '', DestDataType: null}));
  const row = (Guid, Caption, Enabled, UserName, dependencies, variables = []) => ({
    data: {Guid, Caption, UserName, Enabled, PackageFileName: packagePath ?? '', NodeKey: '',
      Missing: false, leaf: true, NextStartTime: new Date(NaN)},
    settings: {...initial, dependencies, variables, edtCaption: Caption, chkEnabled: Enabled, cbxPackageFileName: packagePath ?? ''},
  });
  const primary = row(guid, 'My task', enabled, 'analyst', links(dependencies), initialVars);
  const second = row(nextGuid, 'Predecessor', enabled, 'analyst', links(predecessorLinks));
  const other = row(otherGuid, 'Another task', false, 'analyst', []);
  const records = [primary, second, other];
  const panel = el(document.body, prefix, {$className: 'bg.app.scheduler.view.SchedulerForm'});
  if (schedulerMask !== undefined) {
    panel.classList.add('bg-mask-message');
    el(panel, null, {}, {className: 'bg-mask-text', text: schedulerMask});
    for (const suffix of ['pnlDetails', 'ActiveSessions', 'LogEntries'])
      el(panel, prefix + ';' + suffix, {}, {className: 'bg-mask-message'});
  }
  const schedulerTab = el(document.body, 'MF;Workspace;t.br;tb-2', {}, {className: 'x-tab x-tab-active'});
  schedulerTab.rect = {x: 1230, y: 10, width: 30, height: 20};
  tab.classList.remove('x-tab-active');
  main.Items.Workspace.getActiveTab = () => ({el: {dom: panel}, tab: {el: {dom: schedulerTab}}});
  const tree = store(records);
  for (const record of records) {
    const node = el(panel, prefix + ';' + record.data.Guid, {}, {className: 'x-grid-item-selected'});
    node.record = record;
    tree.viewNodes.set(record, node);
  }
  const root = {isRoot: () => true, data: {loaded: true, expanded: true}, childNodes: records};
  el(panel, prefix + ';trpJobs', {getStore: () => ({...makeStore([]), getRoot: () => root}),
    getView: () => tree.view, getSelectionModel: () => tree.selection});
  button(panel, prefix + ';btnEdit', () => open(tree.selection.getSelection()[0]));

  function localAjax(store) {
    const count = store.getTotalCount;
    return {...store, loadCount: 0, isLoaded: () => false,
      getProxy: () => ({type: 'ajax', enablePaging: true}),
      getTotalCount: () => count() + (incompleteStore === 'partial' ? 1 : 0),
      isLoading: () => incompleteStore === 'loading'};
  }

  function list(parent, tid, values, choose) {
    const data = values.map(value => ({data: value}));
    const localFilter = filteredTypes && tid.endsWith(';pgcValue;txt;boundlist');
    const nodes = new Map();
    const store = localFilter ? makeStore([...data, {data: {Value: 6}}, {data: {Value: 7}}],
      {visibleRows: data, filtered: true, totalCount: 0}) : makeStore(data);
    const pickerStore = localFilter ? {...store, getProxy: () => ({type: 'ajax'})} :
      ajaxStores ? localAjax(store) : store;
    const picker = el(parent, tid, {getStore: () => pickerStore, getNode: record => nodes.get(record)});
    for (const record of data) nodes.set(record, button(picker, null, () => choose(record.data)));
    return cmp(picker);
  }

  function open(record) {
    editorLoads++;
    const draft = structuredClone(record.settings);
    if (nullDependencyIndex) draft.dependencies.forEach((row, index) => { row.Index = index; });
    if (reloadRowIds) {
      for (const row of [...draft.dependencies, ...draft.variables]) row.$id += '-' + editorLoads;
    }
    const outer = el(document.body, windowTid, {$className: 'bg.ext.view.ModalWindow', modal: true}, {className: 'x-window'});
    const form = el(outer, j, {$className: 'bg.app.scheduler.view.JobEditor'});
    button(outer, windowTid + ';p.h;p.t', () => { if (!pluginCommit) pendingBlur?.(); });
    const close = () => outer.remove();
    const controls = {};
    let collapsed = false;
    const schedulePanel = el(form, j + ';pnlScheduleFilters', {getCollapsed: () => collapsed ? 'top' : false});
    button(schedulePanel, j + ';pnlScheduleFilters;p.h;expand-bottom', () => {
      collapsed = !collapsed;
      const animating = el(form, null, {}, {className: 'x-animating-size'});
      delay = () => animating.remove();
    });
    const active = name => {
      if (['tabTime', 'tabWeek', 'tabDaysOfMonth', 'tabMonth'].includes(name) &&
          disableFiltersWithoutStart && draft.edtStartTime === null) return false;
      return name !== 'tabTime' || draft.cbbPeriodType < 5;
    };
    const pendingTabs = [];
    const tabGroups = [
      ['t.br;tb', 't.br;tb-1', 't.br;tb-2', 'tabTriggers'],
      ['tabSchedule', 'pnlTriggers;t.br;tb', 'tabStartOnServerStartup'],
      ['tabTime', 'tabWeek', 'tabDaysOfMonth', 'tabMonth'],
    ];
    for (const [index, group] of tabGroups.entries()) {
      const tabs = [];
      for (const name of group) {
        const addTab = () => {
          const tab = button(form, j + ';' + name, () => {
            for (const sibling of tabs) sibling.classList.remove('x-tab-active');
            tab.classList.add('x-tab-active');
            if (name !== 'tabSchedule' || !injectScheduleMask) return;
            const mask = el(form, null, {}, {className: 'x-mask'});
            delay = () => mask.remove();
          }, {isDisabled: () => !active(name)});
          if (defaultTabs[index] === name) tab.classList.add('x-tab-active');
          tabs.push(tab);
        };
        if (name.endsWith('t.br;tb') && delayedMainTab) pendingTabs.push(addTab);
        else addTab();
      }
    }
    if (pendingTabs.length) delay = () => pendingTabs.forEach(addTab => addTab());
    const changePeriod = value => {
      schedulePanel.style.display = value >= 6 ? 'none' : '';
      draft.cbbPeriodType = value;
    };
    let startCommitted = draft.edtStartTime !== null;
    const showEndTime = () => {
      controls.edtEndTime.el.dom.style.display = draft.chkRepeat && !hideEndTime ? '' : 'none';
    };
    for (const key of Object.keys(initial)) {
      controls[key] = field(form, j + ';' + key, draft[key], {
        change: value => {
          draft[key] = value;
          if (['edtStartTime', 'edtEndTime', 'chkRepeat'].includes(key))
            scheduleEdits.push([key, value?.toISOString?.() ?? value]);
        },
        disabled: () => ['chkRepeat', 'chkStartIfMissedSchedule'].includes(key) &&
          (dateBlur ? !startCommitted : draft.edtStartTime === null),
      });
    }
    button(form, j + ';chkRepeat;DisplayEl', () => {
      const repeat = controls.chkRepeat;
      assert.equal(repeat.isDisabled(), false, 'Clicked a disabled Repeat checkbox');
      const desired = !repeat.getValue();
      repeat.setValue(desired);
      if (desired && delayedEndVisibility) delay = showEndTime;
      else showEndTime();
    });
    showEndTime();
    if (dateBlur) {
      const start = controls.edtStartTime;
      const dom = start.el.dom;
      let focused = false;
      dom.focus = () => { focused = true; };
      dom.blur = () => {
        if (!focused) return;
        focused = false;
        if (start.value) start.value = new Date(start.value.toISOString().slice(0, 16) + ':00Z');
        draft.edtStartTime = start.value;
        startCommitted = start.value !== null;
      };
      start.inputEl = {dom};
    }
    changePeriod(draft.cbbPeriodType);
    const period = controls.cbbPeriodType;
    const labels = ['миллисекунд', 'секунд', 'минут', 'часов', 'дней', 'недель', 'месяцев'];
    period.displayField = 'text';
    period.getRawValue = () => labels[period.value - 1];
    button(form, j + ';cbbPeriodType;trg_picker', () => {
      const picker = list(form, 'JobEditor;cbbPeriodType;boundlist', labels.map((text, index) => ({Value: index + 1, text})),
        ({Value}) => {
          period.setValue(Value);
          changePeriod(Value);
          if (Value === 6 && forgetTimeOnWeeks) controls.edtTimeFilterEnd.setValue(null);
          if (Value === 1 && draft.edtPeriodCount < 10) controls.edtPeriodCount.setValue(10);
          picker.el.dom.remove();
        });
      period.getPicker = () => picker;
    });
    for (const name of ['edtStartTime', 'edtEndTime', 'edtTimeFilterStart', 'edtTimeFilterEnd'])
      button(form, j + ';' + name + ';trg_clear', () => {
        assert.ok(controls[name].el.dom.checkVisibility(), 'Cleared a hidden schedule field');
        if (ignoreEndClear && name === 'edtEndTime') return;
        if (delayedTimeClear && name === 'edtTimeFilterEnd') {
          delay = () => controls[name].setValue(null);
        } else {
          controls[name].setValue(null);
        }
      });
    if (delayedTimeClear) controls.edtTimeFilterStart.getErrors = () =>
      Boolean(draft.edtTimeFilterStart) !== Boolean(draft.edtTimeFilterEnd) ? ['Не указана граница временного интервала'] : [];

    const buttons = names => names.map(name => {
      const toggle = button(form, j + ';btn' + name, () => { cmp(toggle).pressed = !cmp(toggle).pressed; }, {pressed: false});
      cmp(toggle).pressed = draft[name] ?? false;
      const originalClick = toggle.click;
      toggle.click = () => { originalClick(); draft[name] = cmp(toggle).pressed; };
      return {toggle, name};
    });
    for (const [group, names] of [['DaysOfWeek', weekButtons],
      ['Days', [...Array.from({length: 31}, (_, i) => 'Day' + (i + 1)), 'LastDayOfMonth']], ['Months', monthButtons]]) {
      const groupButtons = buttons(names);
      for (const select of [true, false]) button(form, j + ';btn' + (select ? 'Select' : 'Deselect') + 'All' + group, () => {
        for (const {toggle, name} of groupButtons) draft[name] = cmp(toggle).pressed = select;
      });
    }

    const grid = (name, data, columns) => {
      const state = store(data.map(data => ({data})), cellSelection && name === 'grdStartAfterJobs');
      const editing = {get editing() { return Boolean(pendingBlur); }, completeEdit() { pendingBlur?.(); }};
      const container = el(form, j + ';' + name, {getView: () => state.view, getStore: () => state.nativeStore,
        getSelectionModel: () => state.selection, findPlugin: pluginCommit ? () => editing : undefined});
      const draw = () => {
        for (const node of state.viewNodes.values()) node.remove();
        state.viewNodes.clear();
        state.records.forEach((record, index) => {
          if (record.data.Index !== null) {
            const offset = name === 'grdStartAfterJobs' && editorLoads === 1 && renumberDependencies ? 10 : 0;
            record.data.Index = index + offset;
          }
          const node = el(container, null);
          node.record = record;
          state.viewNodes.set(record, node);
          for (const [column, actions] of columns) {
            const cell = el(node, j + ';' + column + '_' + index);
            actions(record, cell, () => {
              state.records.splice(index, 1);
              draw();
            });
          }
        });
      };
      draw();
      return {...state, draw};
    };
    const remove = (_record, cell, del) => {
      const icon = button(cell, null, del);
      icon.className = 'x-action-col-icon bg-icon-delete bg-hidable-gridicon';
      icon.rect = {...cell.rect};
      icon.style.display = 'none';
      cell.hover = () => { icon.style.display = ''; };
    };
    function cellEditor(record, cell, status) {
      if (!status && (!record.data.JobGuid || record.data.JobGuid === 'deleted')) {
        if (deletedCellOnly && record.data.JobGuid) {
          el(cell, null, {}, {className: 'x-grid-cell-inner bg-grid-cell-invalid', text: 'Задача удалена'});
        } else {
          el(cell, null, {id: 'bg-cell-err-tool-tip-2-JobGuid'}, {attrs: {
            'data-errorqtip': record.data.JobGuid ? 'Задача удалена' : 'Задача не выбрана'}});
        }
      }
      cell.click = () => {
        const tid = j + (status ? ';grdStartAfterJobs;tbl;celleditor-1;tagfield' : ';grdStartAfterJobs;tbl;celleditor;cbx');
        const cmp = field(form, tid, status ? [...record.data.StatusesArray] : record.data.JobGuid,
          {valueField: status ? 'Value' : 'Guid'});
        if (autoEditDependency) cmp.el.dom.rect = {...cell.rect};
        const options = status ? [3, 4, 5].map(Value => ({Value})) :
          records.map(entry => ({Guid: entry.data.Guid, DisplayText: entry === tree.selection.getSelection()[0] ?
            'Текущая задача' : entry.data.Caption}));
        let popup;
        const trigger = button(form, tid + ';trg_picker', () => {
          popup = list(form, tid + ';boundlist', options, option => {
            if (status) cmp.setValue([...cmp.getValue(), option.Value]);
            else {
              cmp.setValue(option.Guid);
              cmp.collapse();
            }
          });
          cmp.getPicker = () => popup;
          cmp.collapse = () => popup.el.dom.style.display = 'none';
        });
        pendingBlur = () => {
          pendingBlur = null;
          if (status) {
            record.data.StatusesArray = cmp.getValue();
            record.data.Statuses = cmp.getValue().reduce((mask, code) => mask | 1 << code, 0);
          } else {
            record.data.JobGuid = cmp.getValue();
            if (mirrorJobGuid) record.data.JobGuid2 = record.data.JobGuid;
          }
          completedCells.push(status ? 'statuses' : 'predecessor');
          cmp.el.dom.remove();
          trigger.remove();
          popup?.el.dom.remove();
          deps.draw();
        };
      };
    }
    let lastCaption;
    const deps = grid('grdStartAfterJobs', draft.dependencies, [
      ['colAfterJobCaption', (record, cell) => { cellEditor(record, cell, false); lastCaption = cell; }],
      ['colAfterJobStatuses', (record, cell) => cellEditor(record, cell, true)], ['colDeleteAfterJobTrigger', remove],
    ]);
    const variableGrid = grid('grdVariables', draft.variables, [['colDeleteVariable', remove]]);
    if (variableGridFilter) {
      const {nativeStore} = variableGrid;
      nativeStore.isFiltered = () => true;
      if (variableGridFilter === 'hidden') variableGrid.filterBy('keep');
      if (variableGridFilter === 'no-source') nativeStore.getData = () => ({items: nativeStore.getRange()});
    }
    button(form, j + ';btnAddStartAfterJobTrigger', () => {
      const data = {$id: 'dep-' + number, JobGuid: pluginCommit ? '00000000-0000-0000-0000-000000000000' : null,
        JobGuid2: record.data.Guid, Statuses: 8, StatusesArray: [3]};
      if (nullDependencyIndex) data.Index = null;
      deps.records.push({data});
      deps.draw();
      if (autoEditDependency) lastCaption.click();
    });
    for (const [name, grid] of [['StartAfterJobItem', deps], ['Variable', variableGrid]]) {
      for (const [dir, delta] of [['Up', -1], ['Down', 1]]) button(form, j + ';btnMove' + name + dir, () => {
        const i = grid.records.indexOf(grid.selection.getSelection()[0]);
        [grid.records[i], grid.records[i + delta]] = [grid.records[i + delta], grid.records[i]];
        grid.draw();
      });
    }
    const variableFilter = field(form, j + ';edtVariableFilter', '', {change: variableGrid.filterBy});
    button(form, j + ';edtVariableFilter;trg_ClearFilterTrigger', () => variableFilter.setValue(''));
    el(form, j + ';btnViewOpenIDVariables').style.display = 'none';
    button(form, j + ';btnSelectDestVariables', () => selector(), {isDisabled: () => !packagePath});
    button(form, j + ';btnAddVariable', () => variableEditor('JobNewVariableEditor'));
    button(form, j + ';btnEditVariable', () => variableEditor(variableGrid.selection.getSelection().length === 1 ?
      'JobVariableModifyEditor' : 'JobMultiVariableEditor'));
    button(outer, windowTid + ';btnCancel', () => {
      cancelled++;
      pendingBlur = null;
      close();
      onCancel?.(record.data);
    });
    button(outer, windowTid + ';btnApply', () => {
      applied++;
      if (onApply === 'refuse') {
        message('Не удалось найти запускаемый пакет');
        return;
      }
      record.settings = {...draft, dependencies: deps.records.map(row => row.data),
        variables: variableGrid.records.map((row, index) => ({...row.data, Index: index, DestDataType: null}))};
      if (draft.chkRepeat === false)
        Object.assign(record.settings, {edtPeriodCount: 1, cbbPeriodType: 5});
      if (typeof onApply === 'function') onApply(record.settings);
      const validWindow = !draft.edtEndTime || draft.edtEndTime >= draft.edtStartTime;
      record.data.NextStartTime = draft.chkEnabled && draft.edtStartTime && validWindow ? draft.edtStartTime : new Date(NaN);
      close();
    }, {isDisabled: () => disabledApply});

    function selector() {
      const tid = 'MF;ModalWindow_DestVariablesSelector';
      const modal = el(document.body, tid, {$className: 'bg.ext.view.ModalWindow'}, {className: 'x-window'});
      const candidates = [
        {Index: 0, Name: 'Target', DisplayName: 'Target label', DataType: 4, Value: 0, Selected: false},
        {Index: 1, Name: 'Flag', DisplayName: 'Flag label', DataType: 1, Value: false, Selected: false},
      ];
      if (includeNullDestination)
        candidates.push({Index: 2, Name: 'pNull', DisplayName: 'Null label', DataType: 5, Value: null, Selected: false});
      for (const candidate of candidates) candidate.Selected = destInitiallySelected;
      if (localRefresh === 'empty') candidates.length = 0;
      const records = candidates.map(data => ({data}));
      const dest = store(records);
      const destStore = ajaxStores || localRefresh ? localAjax(dest.nativeStore) : dest.nativeStore;
      if (lowDestTotal) destStore.getTotalCount = () => 1;
      if (localRefresh && localRefresh !== 'empty') {
        destStore.on = (event, listener) => refreshListeners.set(event, listener);
        destStore.un = (event, listener) => {
          if (refreshListeners.get(event) === listener) refreshListeners.delete(event);
        };
      }
      const body = el(modal, tid + ';DestVariablesSelector', {$className: 'bg.app.scheduler.view.DestVariablesSelector',
        getStore: () => destStore, getView: () => dest.view});
      for (const record of records) {
        const node = el(body, null);
        node.record = record;
        dest.viewNodes.set(record, node);
        const toggle = () => { record.data.Selected = !record.data.Selected; };
        const checkbox = button(node, tid + ';colSelect_' + record.data.Index, destMouseOnly ? () => {} : toggle);
        checkbox.mouseClick = toggle;
      }
      for (const [name, value] of [['SelectAll', true], ['DeselectAll', false], ['InvertSelected', null]])
        button(body, tid + ';btn' + name, () => {
          for (const record of records) record.data.Selected = value ?? !record.data.Selected;
        }, {isDisabled: () => value !== null && candidates.every(({Selected}) => Selected === value)});
      button(body, tid + ';btnRefresh', () => {
        if (localRefresh === 'failed') {
          refreshListeners.get('datachanged')?.();
          refreshListeners.get('load')?.(destStore, [], false);
        }
        if (localRefresh) refreshListeners.get(localRefresh)?.();
        if (!localRefresh) destStore.loadCount++;
        refreshes++;
      });
      button(modal, tid + ';btnCancel', () => { destCancelled++; modal.remove(); });
      button(modal, tid + ';btnApply', () => {
        for (const {Name, Value, DataType, DisplayName, Selected} of candidates)
          if (Selected) variableGrid.records.push({data: {$id: 'var-' + number + Name, Name, Value, DataType,
            DestDisplayName: DisplayName, DestDataType: DataType}});
        variableGrid.draw();
        modal.remove();
      }, {isDisabled: () => !candidates.some(({Selected}) => Selected)});
    }
    function variableEditor(editorName) {
      const multi = editorName === 'JobMultiVariableEditor';
      const adding = editorName === 'JobNewVariableEditor';
      const selected = adding ? [] : variableGrid.selection.getSelection();
      const tid = 'MF;ModalWindow_' + editorName;
      const modal = el(document.body, tid, {$className: 'bg.ext.view.ModalWindow'}, {className: 'x-window'});
      let dataType = selected[0]?.data.DataType || 5;
      let destinationPicked = false;
      const name = field(modal, tid + ';' + editorName + ';edtName', multi ? null : selected[0]?.data.Name ?? '', {
        disabled: () => multi, valid: () => typeof name.getValue() === 'string' && !/\s/.test(name.getValue()) && !!name.getValue(),
      });
      if (coldNamePicker && !multi) {
        const nameTid = tid + ';' + editorName + ';edtName';
        let picker;
        name.getPicker = () => picker;
        button(modal, nameTid + ';trg_picker', () => {
          picker = list(modal, nameTid + ';boundlist', [{Value: '\0', Description: 'Получить список'}], () => {
            delay = () => {
              picker.el.dom.remove();
              picker = list(modal, nameTid + ';boundlist-1', [{Value: {Name: 'Target'}}], ({Value}) => {
                name.setValue(Value.Name);
                picker.el.dom.remove();
                destinationPicked = true;
                dataType = 4;
                renderValue(0);
              });
            };
          });
        });
      }
      const nullValue = field(modal, tid + ';cbxNullValue',
        selected.length > 0 && selected.every(({data}) => data.DataType === 0));
      button(modal, tid + ';cbxNullValue;DisplayEl', () => nullValue.setValue(!nullValue.getValue()));
      const menus = [];
      const hideMenus = () => {
        for (const menu of menus) menu.el.dom.style.display = 'none';
      };
      let val;
      let trigger;
      function renderValue(initial) {
        val?.el.dom.remove();
        trigger?.remove();
        const valueTid = tid + ';pgcValue;' + ['cbx', 'datetimefield', 'num', 'Int64Field', 'txt'][dataType - 1];
        val = field(modal, valueTid, initial, {
          disabled: () => nullValue.getValue(),
          valid: () => !variableValueError,
          getActiveError: () => variableValueError,
          change(next) {
            if (dataType === 2) assert.equal(Object.prototype.toString.call(next), '[object Date]');
            else if (dataType === 4) assert.ok(Number.isInteger(next) || /^[+-]?\d+$/.test(next));
            else assert.equal(typeof next, {1: 'boolean', 3: 'number', 5: 'string'}[dataType]);
          },
        });
        const openMenu = () => {
          const menuTid = (multi ? valueTid : tid + ';pgcValue;txt') + ';boundlist';
          const types = [1, 2, 3, 4, 5].map(Value => ({Value}));
          menus.push(list(document.body, menuTid, types, ({Value}) => {
            hideMenus();
            const renderType = () => {
              dataType = Value;
              renderValue([null, false, '', 0, 0, ''][dataType]);
            };
            if (Value === dataType) renderType();
            else delay = renderType;
          }));
          if (ambiguousTypeList) menus.push(list(document.body, menuTid, types, () => {}));
        };
        trigger = button(modal, valueTid + ';trg_SetDataTypeTrigger', dataType === 3 || dataType === 4 ? () => {} : openMenu);
        trigger.mouseClick = openMenu;
        if (destinationPicked || disableVariableTypeTrigger || selected.some(({data}) => data.DestDataType != null)) {
          trigger.classList.add('bg-trigger-disabled');
          trigger.click = trigger.mouseClick = () => assert.fail('Clicked a disabled variable type trigger');
        }
      }
      renderValue(selected[0]?.data.Value ?? '');
      const draftValue = () => {
        const raw = val.getValue();
        const draftType = canonicalizeFloat && dataType === 3 && Number.isInteger(raw) ? 4 : dataType;
        if (nullValue.getValue()) return {DataType: 0, Value: null};
        return {DataType: draftType, Value: typeof raw?.toISOString === 'function' ? raw.toISOString() : raw};
      };
      button(modal, tid + ';btnCancel', () => { variableCancelled++; hideMenus(); modal.remove(); });
      button(modal, tid + ';btnApply', () => {
        variableApplied++;
        const {DataType: nextType, Value} = draftValue();
        const value = nextType === 0 ? null : variableDraftValue ?? Value;
        if (adding) {
          variableGrid.records.push({data: {$id: 'var-' + number, Name: name.getValue(), Value: value,
            Index: nullVariableIndex ? null : undefined, DestDisplayName: '', DestDataType: null, DataType: nextType}});
        } else {
          for (const {data} of selected) Object.assign(data, {Name: multi ? data.Name : name.getValue(), Value: value, DataType: nextType});
        }
        variableGrid.draw();
        modal.remove();
      }, {isDisabled: () => {
        if (adding) return false;
        const {DataType, Value} = draftValue();
        return selected.every(({data}) => (multi || name.getValue() === data.Name) &&
          DataType === data.DataType && Value === data.Value);
      }});
    }
  }

  function message(text) {
    const box = el(document.body, null, {xtype: 'messagebox'}, {className: 'x-message-box x-window'});
    el(box, 'msgbox-1;p.h;p.t', {}, {text: 'Loginom 7.4.2'});
    el(box, 'msgbox-1;cnt;cnt;cmp', {}, {text});
    button(box, 'msgbox-1;tlb;ok', () => { acceptedMessages++; box.remove(); });
  }
  fixture.page.mouse = {
    click: async (x, y) => {
      const hit = document.elementFromPoint(x, y);
      (hit.mouseClick ?? hit.click)?.call(hit);
    },
    move: async (x, y) => document.elementFromPoint(x, y).hover?.(),
  };
  fixture.page.waitForTimeout = async ms => {
    const resume = delay;
    delay = null;
    if (!resume && localRefresh) { waited += ms; return; }
    if (!resume) throw Error('Unexpected Studio wait');
    resume();
  };
  return {...fixture, primary, get applied() {return applied;}, get cancelled() {return cancelled;},
    get destCancelled() {return destCancelled;},
    get variableCancelled() {return variableCancelled;}, get variableApplied() {return variableApplied;},
    get acceptedMessages() {return acceptedMessages;}, get refreshes() {return refreshes;},
    get waited() {return waited;}, refreshListeners, completedCells, scheduleEdits};
}

test('reads the addressed task and all editor tabs, including deleted predecessor and local OpenID visibility', async () => {
  const fixture = schedulerFixture({dependencies: [['deleted', [3]]], variables: [['Column', 4, 0]], injectScheduleMask: true});
  const {status, output, error} = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(status, 'SUCCEEDED', error?.message);
  assert.equal(output.triggers.main.caption, 'My task');
  assert.equal(output.triggers.schedule.next_start_time, null);
  assert.equal(output.triggers.schedule.filters.tabs.time.enabled, true);
  assert.equal(output.triggers.dependencies[0].validation, 'Задача удалена');
  assert.equal(output.triggers.variables[0].Value, 0);
  assert.equal(output.triggers.openid_variables_visible, false);
  assert.equal(output.triggers.execution.edtHistoryCount, 123);
  assert.equal(fixture.cancelled, 1);
  assert.equal(fixture.applied, 0);
});

test('reports the tabs selected on open before traversing the editor', async () => {
  for (const [command, options, defaults, expected] of [
    ['inspect_triggers', {}, ['tabTriggers', 'tabSchedule', 'tabTime'], ['triggers', 'schedule', 'time']],
    ['inspect_triggers', {}, ['tabTriggers', 'tabSchedule', 'tabMonth'], ['triggers', 'schedule', 'months']],
    ['inspect_triggers', {}, ['t.br;tb'], ['main', undefined, undefined]],
    ['edit_triggers', {startup: true}, ['tabTriggers', 'pnlTriggers;t.br;tb'], ['triggers', 'dependencies', undefined]],
    ['cancel_edit_triggers', {startup: true}, ['t.br;tb-1'], ['variables', undefined, undefined]],
  ]) {
    const fixture = schedulerFixture({defaultTabs: defaults});
    const result = await run(fixture, command, {jobs: [address], ...options});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    const {default_editor_tab, default_trigger_tab, default_filter_tab} = result.output.triggers;
    assert.deepEqual([default_editor_tab, default_trigger_tab, default_filter_tab], expected);
  }
});

test('Studio 7.4.2 reads through passive scheduler mask markers', async () => {
  const fixture = schedulerFixture({schedulerMask: ''});
  const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(fixture.cancelled, 1);
});

test('Studio 7.4.2 still refuses an active scheduler mask', async () => {
  const fixture = schedulerFixture({schedulerMask: 'Loading…'});
  const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /busy|overlay/);
});

test('Studio 7.4.2 commits the start date on blur before editing repetition', async () => {
  const fixture = schedulerFixture({dateBlur: true});
  const result = await run(fixture, 'edit_triggers', {
    jobs: [address], schedule: {start_time: scheduledStart, repeat: false, start_if_missed: true},
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.schedule.start_time, '2030-01-03T08:00:00.000Z');
  assert.equal(result.output.triggers.schedule.repeat, false);
  assert.equal(result.output.triggers.schedule.start_if_missed, true);
});

test('Studio 7.4.2 addresses a temporary dependency with a null Index by position', async () => {
  const fixture = schedulerFixture({nullDependencyIndex: true});
  const result = await run(fixture, 'list_predecessors', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.predecessors.items.length, 3);
  assert.deepEqual(fixture.primary.settings.dependencies, []);
});

test('Studio 7.4.2 uses the already-open predecessor cell when listing options', async () => {
  const fixture = schedulerFixture({autoEditDependency: true});
  const result = await run(fixture, 'list_predecessors', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.predecessors.items[1].Guid, nextGuid);
  assert.equal(fixture.applied, 0);
});

test('Studio 7.4.2 adds a dependency through its auto-open editor and verifies it after renumbering', async () => {
  const fixture = schedulerFixture({nullDependencyIndex: true, autoEditDependency: true, renumberDependencies: true,
    dependencies: [[nextGuid, [3]]]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'add', predecessor_guid: otherGuid, statuses: [4, 5]},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.dependencies.map(row => [row.Index, row.JobGuid, row.StatusesArray]),
    [[0, nextGuid, [3]], [1, otherGuid, [4, 5]]]);
  assert.equal(fixture.applied, 1);
});

test('Studio 7.4.2 reads locally populated destination candidates with an Ajax proxy', async () => {
  const fixture = schedulerFixture({ajaxStores: true});
  const result = await run(fixture, 'list_dest_variables', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.destination_variables.items.map(row => row.Name), ['Target', 'Flag']);
});

test('refuses a loaded store whose positive total is smaller than its row count', async () => {
  const fixture = schedulerFixture({lowDestTotal: true});
  const result = await run(fixture, 'list_dest_variables', {jobs: [address]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /scheduler store cannot be read in full/);
  assert.equal(result.cleanup_complete, true);
});

const variableRows = [['Keep', 5, 'value'], ['Other', 4, 17]];
for (const variables of [[], variableRows]) {
  test(`Studio 7.4.2 reads a chained variable grid with an empty filter (${variables.length} rows)`, async () => {
    const fixture = schedulerFixture({variableGridFilter: 'empty', variables});
    const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.triggers.variables.map(row => row.Name), variables.map(([name]) => name));
  });
}

for (const variableGridFilter of ['hidden', 'no-source']) {
  test(`refuses an unverifiable filtered variable grid (${variableGridFilter})`, async () => {
    const fixture = schedulerFixture({variableGridFilter, variables: variableRows});
    const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.match(result.error.message, /scheduler store cannot be read in full/);
  });
}

test('Studio 7.4.2 chooses a variable type from a locally populated Ajax store', async () => {
  const fixture = schedulerFixture({ajaxStores: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Number', data_type: 4, value: 12},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.variables[0].DataType, 4);
});

test('Studio 7.4.2 chooses a scalar type from a locally filtered Ajax list with totalCount zero', async () => {
  const fixture = schedulerFixture({filteredTypes: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Number', data_type: 4, value: 12},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.variables[0].DataType, 4);
});

test('Studio 7.4.2 persists a new variable whose draft Index is null', async () => {
  const fixture = schedulerFixture({nullVariableIndex: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'NewValue', data_type: 5, value: 'value'},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.variables[0].Index, 0);
  assert.equal(fixture.applied, 1);
});

for (const incompleteStore of ['partial', 'loading']) {
  test(`Studio 7.4.2 refuses a ${incompleteStore} Ajax list in the variable editor`, async () => {
    const fixture = schedulerFixture({ajaxStores: true, incompleteStore});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {op: 'add', name: 'Number', data_type: 4, value: 12},
    ]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.match(result.error.message, /variable type list is incomplete/);
    assert.equal(fixture.applied, 0);
  });
}

for (const localRefresh of ['refresh', 'datachanged', 'empty']) {
  test(`Studio 7.4.2 confirms destination refresh with unchanged loadCount (${localRefresh})`, async () => {
    const fixture = schedulerFixture({localRefresh});
    const result = await run(fixture, 'list_dest_variables', {jobs: [address], refresh: true});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.destination_variables.items.length, localRefresh === 'empty' ? 0 : 2);
    assert.equal(fixture.refreshes, 1);
    assert.equal(fixture.refreshListeners.size, 0);
    if (localRefresh === 'empty') assert.ok(fixture.waited >= 600);
    else assert.equal(fixture.waited, 0);
  });
}

test('rejects a failed destination load even if datachanged fired first', async () => {
  const fixture = schedulerFixture({localRefresh: 'failed'});
  const result = await run(fixture, 'list_dest_variables', {jobs: [address], refresh: true});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /Destination variables refresh failed/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.refreshListeners.size, 0);
});

for (const [command, options] of [
  ['list_dest_variables', {refresh: true}],
  ['edit_triggers', {variables: [{op: 'select_dest', refresh: true}]}],
]) {
  test(`cancels both editors after a silent nonempty destination refresh times out (${command})`, async () => {
    const fixture = schedulerFixture({localRefresh: 'silent'});
    const result = await run(fixture, command, {jobs: [address], ...options});
    assert.deepEqual({
      status: result.status,
      cleanup_complete: result.cleanup_complete,
      effect_possible: result.effect_possible,
      listeners: fixture.refreshListeners.size,
      destCancelled: fixture.destCancelled,
      editorCancelled: fixture.cancelled,
    }, {
      status: 'NOT_APPLIED',
      cleanup_complete: true,
      effect_possible: false,
      listeners: 0,
      destCancelled: 1,
      editorCancelled: 1,
    }, result.error?.message);
    assert.match(result.error.message, /Timed out waiting for variable:refreshed|Destination variables refresh timed out/);
    assert.ok(fixture.waited > 600 && fixture.waited <= 10_000);
    assert.equal(fixture.applied, 0);
  });
}

test('lists predecessor GUIDs and closes the temporary row without writing it', async () => {
  const fixture = schedulerFixture();
  const outcome = await run(fixture, 'list_predecessors', {jobs: [address]});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
  assert.deepEqual(outcome.output.predecessors.items.map(item => item.Guid), [guid, nextGuid, otherGuid]);
  assert.equal(outcome.output.predecessors.current_task_available, true);
  assert.deepEqual(fixture.primary.settings.dependencies, []);
  assert.equal(fixture.applied, 0);
});

test('lists complete destination variables after a new load and cancels both editors', async () => {
  const fixture = schedulerFixture();
  const outcome = await run(fixture, 'list_dest_variables', {jobs: [address], refresh: true});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
  assert.equal(outcome.output.destination_variables.items.length, 2);
  assert.equal(outcome.output.destination_variables.items[0].Value, 0);
  assert.equal(outcome.output.destination_variables.items[1].Value, false);
  assert.equal(fixture.refreshes, 1);
  assert.equal(fixture.cancelled, 1);
  assert.equal(fixture.applied, 0);
});

test('reports destination variables unavailable for a task with no package', async () => {
  const fixture = schedulerFixture({packagePath: null});
  const outcome = await run(fixture, 'list_dest_variables', {jobs: [address]});
  assert.equal(outcome.status, 'NOT_APPLIED', outcome.error?.message);
  assert.equal(outcome.error.code, 'SCHEDULER_DEST_VARIABLES_UNAVAILABLE');
  assert.equal(outcome.cleanup_complete, true);
  assert.equal(fixture.applied, 0);
});

test('persists schedule, calendar filters, startup and all neighboring settings after reopening', async () => {
  const fixture = schedulerFixture({variables: [['Neighbour', 4, 17]]});
  const outcome = await run(fixture, 'edit_triggers', {
    jobs: [address], startup: true, schedule: {start_time: scheduledStart, end_time: '2030-01-03T08:30:00Z',
      repeat: true, start_if_missed: true, period_count: 2, period_type: 4, filters: {
        time: {start: '22:00', end: '06:00'}, days_of_week: ['mon', 'btnSunday'],
        days_of_month: [1, 31], last_day_of_month: true, months: [1, 12], collapsed: true,
      }},
  });
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
  assert.equal(outcome.output.package_saved, false);
  const {main, execution, startup, schedule, variables} = outcome.output.triggers;
  assert.equal(fixture.applied, 1);
  assert.equal(main.description, 'Keep this');
  assert.equal(execution.edtHistoryCount, 123);
  assert.equal(variables[0].Value, 17);
  assert.equal(startup, true);
  assert.equal(schedule.start_time, '2030-01-03T08:00:00.000Z');
  assert.deepEqual(schedule.filters.time, {start: '22:00', end: '06:00'});
  assert.deepEqual(schedule.filters.days_of_week, ['mon', 'sun']);
  assert.deepEqual(schedule.filters.days_of_month, [1, 31]);
  assert.equal(schedule.filters.last_day_of_month, true);
  assert.deepEqual(schedule.filters.months, [1, 12]);
});

for (const type of [1, 2, 3, 4, 5, 6, 7]) {
  test('selects period code ' + type + ' and preserves the disabled task', async () => {
    const fixture = schedulerFixture();
    const outcome = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
      start_time: scheduledStart, repeat: true, period_count: 10, period_type: type,
    }});
    assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
    assert.equal(outcome.output.triggers.schedule.period_type, type);
    assert.equal(outcome.output.triggers.schedule.filters.visible, type <= 5);
    assert.equal(outcome.output.triggers.schedule.filters.tabs.time.enabled, type <= 4);
    assert.equal(outcome.output.triggers.schedule.next_start_time, null);
  });
}

test('discards a mixed edit when the reopened stores issue new row IDs', async () => {
  const fixture = schedulerFixture({enabled: true, variables: [['Original', 4, 0]],
    dependencies: [[nextGuid, [3]]], reloadRowIds: true});
  const result = await run(fixture, 'cancel_edit_triggers', {jobs: [address], schedule: {
    start_time: scheduledStart, repeat: false,
  }, startup: true, variables: [{op: 'edit', target: 'Original', data_type: 4, value: 18}]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.cancelled, true);
  assert.equal(result.output.triggers.startup, false);
  assert.equal(result.output.triggers.schedule.start_time, null);
  assert.equal(result.output.triggers.schedule.next_start_time, null);
  assert.equal(result.output.triggers.variables[0].Value, 0);
  assert.equal(fixture.applied, 0);
});

test('rejects a receipt above the reply budget before clicking Apply', async () => {
  const small = await run(schedulerFixture({variables: [['Payload', 5, '']]}), 'edit_triggers',
    {jobs: [address], startup: true});
  assert.equal(small.status, 'SUCCEEDED', small.error?.message);
  const bytes = 12000 - Buffer.byteLength(JSON.stringify(small)) + 1;
  const fixture = schedulerFixture({variables: [['Payload', 5, 'x'.repeat(bytes)]]});
  const runtime = schedulerRuntime(fixture);
  const result = await runtime.runStudioOp(findStudioOp(tool), {...ids, command: 'edit_triggers',
    jobs: [address], startup: true});
  assert.equal(fixture.applied, 0);
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /reply limit/);
  assert.equal(runtime.hasUnsettledWork(), false);
});

test('includes filter evidence in the reply budget before clicking Apply', async () => {
  const fixture = schedulerFixture({variables: [['Visible' + 'x'.repeat(2500), 4, 1], ['Hidden', 4, 2]]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address],
    variables: Array.from({length: 5}, () => ({op: 'filter', value: 'Visible'}))});
  assert.equal(fixture.applied, 0);
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /reply limit/);
});

test('keeps a verified receipt when reloaded row metadata grows past the reply budget', async () => {
  const fixture = schedulerFixture({variables: [['Payload', 5, 'x'.repeat(10000)]],
    defaultTabs: ['tabTriggers', 'tabSchedule', 'tabTime'],
    onApply: settings => { settings.variables[0].$id += 'x'.repeat(1200); }});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], startup: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(fixture.applied, 1);
  assert.equal(result.output.triggers.variables[0].Value, 'x'.repeat(10000));
  assert.equal(result.output.triggers.variables[0].$id, undefined);
  assert.equal(result.output.triggers.default_editor_tab, 'triggers');
  assert.equal(result.output.triggers.default_trigger_tab, 'schedule');
  assert.equal(result.output.triggers.default_filter_tab, 'time');
  assert.equal(result.output.triggers.schedule.next_start_time, null);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 12000);
});

test('waits for the main editor tab to render after Cancel is visible', async () => {
  const fixture = schedulerFixture({delayedMainTab: true});
  const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.main.caption, 'My task');
});

test('refuses time filters for code 5 and filters of any kind for code 6', async () => {
  for (const [period_type, filters] of [[5, {time: {start: '22:00'}}], [6, {months: [1]}]]) {
    const fixture = schedulerFixture();
    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
      start_time: scheduledStart, period_type, filters,
    }});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_FILTER_UNAVAILABLE');
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.applied, 0);
  }
});

test('changes repeat and clears both time filters before clearing the start date', async () => {
  const fixture = schedulerFixture({disableFiltersWithoutStart: true});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtEndTime: new Date(scheduledStart),
    edtTimeFilterStart: new Date(1899, 11, 30, 22), edtTimeFilterEnd: new Date(1899, 11, 30, 6)});
  const outcome = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
    start_time: null, end_time: null, repeat: false, filters: {time: {start: null, end: null}},
  }});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
  const {schedule} = outcome.output.triggers;
  assert.equal(schedule.start_time, null);
  assert.equal(schedule.end_time, null);
  assert.equal(schedule.repeat, false);
  assert.deepEqual(schedule.filters.time, {start: null, end: null});
});

const scheduleEnd = '2030-01-03T08:30:00Z';
const laterStart = '2030-01-04T08:00:00Z';

test('accepts the default period after turning off a two-hour repeat', async () => {
  const fixture = schedulerFixture();
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtPeriodCount: 2, cbbPeriodType: 4});

  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {repeat: false}});

  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const {repeat, period_count, period_type} = result.output.triggers.schedule;
  assert.deepEqual({repeat, period_count, period_type}, {repeat: false, period_count: 1, period_type: 5});
  assert.equal(fixture.applied, 1);
});

test('turns off repeat, clears its end, then restores the short schedule and filters', async () => {
  const fixture = schedulerFixture({disableFiltersWithoutStart: true});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtEndTime: new Date(scheduleEnd),
    edtPeriodCount: 2, cbbPeriodType: 4, edtTimeFilterStart: new Date(1899, 11, 30, 22),
    edtTimeFilterEnd: new Date(1899, 11, 30, 6)});
  const cleared = await run(fixture, 'edit_triggers', {jobs: [address],
    schedule: {repeat: false, start_time: null}});
  assert.equal(cleared.status, 'SUCCEEDED', cleared.error?.message);
  const inactive = cleared.output.triggers.schedule;
  assert.equal(inactive.start_time, null);
  assert.equal(inactive.end_time, null);
  assert.equal(inactive.repeat, false);
  assert.equal(inactive.filters.tabs.time.enabled, false);

  const restored = await run(fixture, 'edit_triggers', {operation_id: 'restore-schedule', jobs: [address],
    schedule: {start_time: scheduledStart, repeat: true, period_count: 2, period_type: 4,
      filters: {days_of_week: ['mon']}}});
  assert.equal(restored.status, 'SUCCEEDED', restored.error?.message);
  const active = restored.output.triggers.schedule;
  assert.equal(active.start_time, new Date(scheduledStart).toISOString());
  assert.equal(active.end_time, null);
  assert.equal(active.repeat, true);
  assert.equal(active.period_type, 4);
  assert.equal(active.period_count, 2);
  assert.equal(active.filters.tabs.time.enabled, true);
  assert.deepEqual(active.filters.time, {start: '22:00', end: '06:00'});
  assert.deepEqual(active.filters.days_of_week, ['mon']);
});

test('accepts the default period after clearing both dates and turning off repeat', async () => {
  const fixture = schedulerFixture();
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtEndTime: new Date(scheduleEnd),
    edtPeriodCount: 2, cbbPeriodType: 4});

  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
    start_time: null, end_time: null, repeat: false,
  }});

  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  const {start_time, end_time, repeat, period_count, period_type} = result.output.triggers.schedule;
  assert.deepEqual({start_time, end_time, repeat, period_count, period_type},
    {start_time: null, end_time: null, repeat: false, period_count: 1, period_type: 5});
  assert.equal(fixture.applied, 1);
});

for (const [label, schedule, count, type] of [
  ['when repeat is on', {repeat: true, period_count: 2, period_type: 4}, 1, 5],
  ['when repeat is off and the explicit period reopens instead of the default',
    {repeat: false, period_count: 9, period_type: 2}, 9, 2],
]) {
  test('rejects a period mismatch on reopen ' + label, async () => {
    const fixture = schedulerFixture({onApply: settings => {
      Object.assign(settings, {edtPeriodCount: count, cbbPeriodType: type});
    }});
    fixture.primary.settings.edtStartTime = new Date(scheduledStart);

    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule});

    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
    assert.equal(result.error.message,
      'The persisted trigger definition differs from the draft (schedule.period_count, schedule.period_type).');
    assert.equal(fixture.applied, 1);
  });
}

test('A2 cancels the editor when an end date clear cannot be confirmed', async () => {
  const fixture = schedulerFixture({ignoreEndClear: true});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtEndTime: new Date(scheduleEnd)});
  const now = Date.now();
  let elapsed = 0;
  fixture.globals.Date = class extends Date { static now() { return now + elapsed; } };
  fixture.page.waitForTimeout = async ms => { elapsed += ms; };

  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {end_time: null}});

  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /Timed out waiting for schedule:confirm/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.applied, 0);
  assert.equal(fixture.cancelled, 1);
  assert.equal(fixture.primary.settings.edtEndTime.toISOString(), new Date(scheduleEnd).toISOString());
  assert.equal(elapsed, 8_000);
});
for (const [label, start, end, schedule, expectedStart, expectedRepeat, edits] of [
  ['skips clearing a hidden empty end date', scheduledStart, null,
    {start_time: null, end_time: null, filters: {time: {start: null, end: null}}}, null, false,
    [['edtStartTime', null]]],
  ['restores repeat before clearing the start date', scheduledStart, scheduleEnd,
    {start_time: null, end_time: null, repeat: false}, null, false,
    [['chkRepeat', true], ['edtEndTime', null], ['chkRepeat', false], ['edtStartTime', null]]],
  ['enables requested repeat before clearing the end date', scheduledStart, scheduleEnd,
    {end_time: null, repeat: true}, scheduledStart, true, [['chkRepeat', true], ['edtEndTime', null]]],
  ['sets a missing start before temporarily enabling repeat', null, scheduleEnd,
    {start_time: laterStart, end_time: null}, laterStart, false,
    [['edtStartTime', new Date(laterStart).toISOString()], ['chkRepeat', true], ['edtEndTime', null], ['chkRepeat', false]]],
]) {
  test('A2 ' + label, async () => {
    const fixture = schedulerFixture({disableFiltersWithoutStart: true, delayedEndVisibility: true});
    Object.assign(fixture.primary.settings, {chkRepeat: false,
      edtStartTime: start && new Date(start), edtEndTime: end && new Date(end)});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    const persisted = result.output.triggers.schedule;
    assert.equal(persisted.start_time, expectedStart && new Date(expectedStart).toISOString());
    assert.equal(persisted.end_time, null);
    assert.equal(persisted.repeat, expectedRepeat);
    assert.deepEqual(persisted.filters.time, {start: null, end: null});
    assert.deepEqual(fixture.scheduleEdits, edits);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.cancelled, 1);
  });
}

test('A9 reports the exact schedule fields changed after reopening', async () => {
  const fixture = schedulerFixture({onApply: settings => {
    settings.chkRepeat = true;
    settings.edtEndTime = new Date(scheduleEnd);
  }});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtEndTime: new Date(scheduleEnd)});

  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
    start_time: null, end_time: null, repeat: false,
  }});

  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.message,
    'The persisted trigger definition differs from the draft (schedule.end_time, schedule.repeat).');
  assert.equal(fixture.applied, 1);
  assert.equal(fixture.cancelled, 1);
});

for (const [label, start, repeat, code, message] of [
  ['refuses to reveal a hidden end date without a start', null, false,
    'SCHEDULER_APPLY_REFUSED', /start time/i],
  ['fails fast on an unexpectedly hidden end date', scheduledStart, true,
    'SCHEDULER_STATE_UNVERIFIED', /Schedule date field is hidden/],
]) {
  test('A2 ' + label, async () => {
    const fixture = schedulerFixture({hideEndTime: repeat});
    Object.assign(fixture.primary.settings, {chkRepeat: repeat,
      edtStartTime: start && new Date(start), edtEndTime: new Date(scheduleEnd)});
    let waits = 0;
    fixture.page.waitForTimeout = () => { waits++; throw Error('Unexpected Studio wait'); };
    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {end_time: null}});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, code);
    assert.match(result.error.message, message);
    assert.equal(waits, 0);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.applied, 0);
    assert.equal(fixture.cancelled, 1);
  });
}

test('cancels the draft when just one overnight boundary is cleared', async () => {
  for (const boundary of ['start', 'end']) {
    const fixture = schedulerFixture();
    Object.assign(fixture.primary.settings, {
      edtTimeFilterStart: new Date(1899, 11, 30, 22), edtTimeFilterEnd: new Date(1899, 11, 30, 6),
    });
    const before = structuredClone(fixture.primary.settings);
    const result = await run(fixture, 'edit_triggers', {jobs: [address],
      schedule: {filters: {time: {[boundary]: null}}}});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
    assert.match(result.error.message, /both time filter boundaries/);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.applied, 0);
    assert.equal(fixture.cancelled, 1);
    assert.deepEqual(fixture.primary.settings, before);
  }
});

test('waits for both overnight time boundaries to clear before reading cross-field errors', async () => {
  const fixture = schedulerFixture({delayedTimeClear: true});
  Object.assign(fixture.primary.settings, {
    edtTimeFilterStart: new Date(1899, 11, 30, 22), edtTimeFilterEnd: new Date(1899, 11, 30, 6),
  });
  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
    filters: {time: {start: null, end: null}},
  }});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.schedule.filters.time, {start: null, end: null});
});

test('lets Studio raise the count to ten when switching from seconds to milliseconds', async () => {
  const fixture = schedulerFixture();
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), cbbPeriodType: 2});
  const outcome = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {period_type: 1}});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.message);
  assert.equal(outcome.output.triggers.schedule.period_type, 1);
  assert.equal(outcome.output.triggers.schedule.period_count, 10);
  const invalid = await run(fixture, 'edit_triggers', {operation_id: 'period-too-short', jobs: [address],
    schedule: {period_type: 1, period_count: 9}});
  assert.equal(invalid.status, 'NOT_APPLIED', invalid.error?.message);
  assert.equal(fixture.applied, 1);
});

test('refuses active fast repetition and permits an explicitly bounded second schedule', async () => {
  for (const [period_type, period_count, end_time, safe] of [
    [1, 10, '2030-01-03T08:00:30Z', false], [2, 5, null, false],
    [2, 5, '2030-01-03T08:01:00Z', true], [2, 5, '2030-01-03T08:01:01Z', false],
  ]) {
    const fixture = schedulerFixture({enabled: true});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
      start_time: scheduledStart, end_time, period_type, period_count, repeat: true,
    }});
    assert.equal(result.status, safe ? 'SUCCEEDED' : 'NOT_APPLIED', result.error?.message);
    if (!safe) assert.equal(result.error.code, 'SCHEDULER_TRIGGER_UNSAFE');
    assert.equal(fixture.applied, Number(safe));
  }
});

test('requires explicit permission for a trigger that can save the package', async () => {
  for (const allow_save_package of [false, true]) {
    const fixture = schedulerFixture({enabled: true, savable: true});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], startup: true, allow_save_package});
    assert.equal(result.status, allow_save_package ? 'SUCCEEDED' : 'NOT_APPLIED', result.error?.message);
    if (!allow_save_package) assert.equal(result.error.code, 'SCHEDULER_SAVE_PACKAGE_REFUSED');
    assert.equal(fixture.applied, Number(allow_save_package));
  }
});

test('allows an unrelated edit on a savable task when Studio only renumbers dependency indexes', async () => {
  const fixture = schedulerFixture({enabled: true, savable: true, renumberDependencies: true,
    dependencies: [[nextGuid, [3]]], variables: [['Keep', 5, 'before']]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit', target: 'Keep', value: 'after'},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.variables[0].Value, 'after');
  assert.equal(fixture.applied, 1);
});

for (const startup of [false, true]) {
  test(`cancels the editor when Apply is disabled (startup: ${startup})`, async () => {
    const fixture = schedulerFixture({disabledApply: true});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], startup});
    assert.equal(result.status, startup ? 'NOT_APPLIED' : 'SUCCEEDED', result.error?.message);
    if (startup) assert.equal(result.cleanup_complete, true);
    else assert.equal(result.output.triggers.startup, false);
    assert.equal(fixture.applied, 0);
    assert.equal(fixture.cancelled, startup ? 1 : 2);
  });
}

test('acknowledges one numbered Apply refusal and cancels the draft', async () => {
  const fixture = schedulerFixture({onApply: 'refuse'});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], startup: true});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.primary.settings.chkStartOnServerStartup, false);
  assert.equal(fixture.applied, 1);
  assert.equal(fixture.acceptedMessages, 1);
});

test('persists an end before, equal to, and after the start or clears it', async () => {
  for (const end_time of ['2030-01-03T07:59:00Z', scheduledStart, '2030-01-03T08:01:00Z', null]) {
    const fixture = schedulerFixture({enabled: true});
    fixture.primary.settings.edtEndTime = new Date('2030-01-03T09:00:00Z');
    const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {
      start_time: scheduledStart, end_time, repeat: false,
    }});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    const date = result.output.triggers.schedule;
    assert.equal(date.end_time, end_time ? new Date(end_time).toISOString() : null);
    assert.equal(date.next_start_time, end_time && end_time < scheduledStart ? null : new Date(scheduledStart).toISOString());
  }
});

for (const date of [
  '2030-02-30T08:00:00Z', '2026-02-29T08:00:00Z', '2030-04-31T08:00:00Z',
  '2030-01-01T25:00:00Z', '2030-01-01T08:00:00+24:00', '2030-01-01T08:00:00.1234Z',
  '2030-01-01T08:00:00.0001Z', '2030-01-01T08:00:00.123Z', '2030-01-01T08:00:00.123000Z',
]) {
  for (const boundary of ['start_time', 'end_time']) {
    test(`rejects invalid scheduler ${boundary} ${date} before browser work`, async () => {
      const fixture = schedulerFixture();
      const execute = test.mock.fn();
      const runtime = schedulerRuntime(fixture, execute);
      await assert.rejects(runtime.runStudioOp(findStudioOp(tool), {...ids, command: 'edit_triggers',
        jobs: [address], schedule: {[boundary]: date},
      }), {code: 'REQUEST_REJECTED', message: /Invalid scheduler date.*whole seconds/});
      assert.equal(execute.mock.callCount(), 0);
      assert.equal(fixture.applied, 0);
    });
  }
}

for (const [start_time, end_time, expectedStart, expectedEnd] of [
  ['2030-01-03T08:00:00.000000Z', '2030-01-03T08:30:00Z',
    '2030-01-03T08:00:00.000Z', '2030-01-03T08:30:00.000Z'],
  ['2030-01-15T09:00:30+03:00', '2030-01-15T09:00:30.000Z',
    '2030-01-15T06:00:30.000Z', '2030-01-15T09:00:30.000Z'],
  ['2030-01-15T09:00:00', '2030-01-15T10:00:00',
    new Date(2030, 0, 15, 9).toISOString(), new Date(2030, 0, 15, 10).toISOString()],
]) {
  test(`persists valid scheduler bounds ${start_time} and ${end_time}`, async () => {
    const fixture = schedulerFixture();
    const result = await run(fixture, 'edit_triggers', {
      jobs: [address], schedule: {start_time, end_time, repeat: false},
    });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.triggers.schedule.start_time, expectedStart);
    assert.equal(result.output.triggers.schedule.end_time, expectedEnd);
    assert.equal(fixture.applied, 1);
  });
}

test('moves a dependency selected through a single-cell model', async () => {
  const fixture = schedulerFixture({dependencies: [[nextGuid, [3]], [otherGuid, [5]]], cellSelection: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'move_down', index: 0},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.dependencies.map(row => row.JobGuid), [otherGuid, nextGuid]);
});

test('reports a deleted predecessor from its invalid cell', async () => {
  const fixture = schedulerFixture({dependencies: [['deleted', [3]]], deletedCellOnly: true});
  const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.dependencies[0].invalid, true);
  assert.equal(result.output.triggers.dependencies[0].validation, 'Задача удалена');
});

test('sets and reorders completion dependencies, commits by blur, and deletes the addressed row', async () => {
  const fixture = schedulerFixture({dependencies: [[nextGuid, [3]], ['deleted', [5]]]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'update', index: 0, statuses: [3, 4, 5]},
    {op: 'add', predecessor_guid: otherGuid, statuses: [4, 5]},
    {op: 'move_up', index: 2},
    {op: 'move_down', index: 0},
    {op: 'remove', index: 2},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.dependencies.map(row => [row.JobGuid, row.StatusesArray, row.Statuses]),
    [[otherGuid, [4, 5], 48], [nextGuid, [3, 4, 5], 56]]);
  assert.equal(fixture.applied, 1);
});

test('refuses enabled self references and transitive cycles before Apply', async () => {
  for (const predecessor_guid of [guid, nextGuid]) {
    const fixture = schedulerFixture({enabled: true, predecessorLinks: [[guid, [3]]]});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
      {op: 'add', predecessor_guid, statuses: [3]},
    ]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_TRIGGER_UNSAFE');
    assert.equal(fixture.applied, 0);
  }
});

test('accepts a disabled self reference and replaces a removed predecessor', async () => {
  const fixture = schedulerFixture({dependencies: [['deleted', [5]]]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'replace_all', entries: [{predecessor_guid: guid, statuses: [3]}]},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.dependencies[0].self_reference, true);
  assert.equal(fixture.applied, 1);
});

test('accepts a verified acyclic enabled dependency', async () => {
  const fixture = schedulerFixture({enabled: true, dependencies: [[nextGuid, [3]]],
    variables: [['Keep', 5, 'value']], predecessorLinks: [[otherGuid, [3]]], reloadRowIds: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'update', index: 0, statuses: [4]},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.dependencies[0].JobGuid, nextGuid);
  assert.deepEqual(result.output.triggers.dependencies[0].StatusesArray, [4]);
  assert.equal(fixture.applied, 1);
});

test('Studio 7.4.2 completes predecessor and status edits through the cell editing plugin', async () => {
  const fixture = schedulerFixture({enabled: true, pluginCommit: true, mirrorJobGuid: true, nullDependencyIndex: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], dependencies: [
    {op: 'add', predecessor_guid: nextGuid, statuses: [4, 5]},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(fixture.completedCells, ['predecessor', 'statuses']);
  const [row] = result.output.triggers.dependencies;
  assert.equal(row.JobGuid, nextGuid);
  assert.equal(row.JobGuid2, nextGuid);
  assert.equal(row.self_reference, false);
  assert.deepEqual(row.StatusesArray, [4, 5]);
});

test('distinguishes a mirrored predecessor GUID from a real self reference and an unset GUID', async () => {
  const zeroGuid = '00000000-0000-0000-0000-000000000000';
  const fixture = schedulerFixture({mirrorJobGuid: true, dependencies: [[nextGuid, [3]], [guid, [3]], [zeroGuid, [3]]]});
  const result = await run(fixture, 'inspect_triggers', {jobs: [address]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.dependencies.map(row => [row.self_reference, row.invalid]),
    [[false, false], [true, false], [false, true]]);
});

test('selects destination variables via bulk, inverse, refresh and exact names', async () => {
  const fixture = schedulerFixture({destMouseOnly: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'select_dest', selection: 'select_all', cancel: true},
    {op: 'select_dest', selection: 'invert', cancel: true},
    {op: 'select_dest', refresh: true, names: ['Flag']},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]), [['Flag', 1, false]]);
  assert.equal(fixture.refreshes, 1);
});

test('edits a selected package variable using its locked type', async () => {
  const fixture = schedulerFixture();
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'select_dest', names: ['Flag']},
    {op: 'edit', target: 'Flag', data_type: 1, value: true},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(fixture.applied, 1);
  const [row] = result.output.triggers.variables;
  assert.deepEqual([row.Name, row.DataType, row.Value], ['Flag', 1, true]);
});

test('rebinds a Boolean package variable to an Integer destination', async () => {
  const fixture = schedulerFixture({coldNamePicker: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'select_dest', names: ['Flag']},
    {op: 'edit', target: 'Flag', name: 'Target', name_source: 'destination', data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(fixture.applied, 1);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]), [['Target', 4, 7]]);
});

for (const [label, patch, message] of [
  ['type', {data_type: 1, value: true}, /incompatible with the destination type/],
  ['value', {data_type: 4, value: true}, /Invalid integer variable value/],
]) {
  test(`refuses an incompatible ${label} for the newly picked Integer destination`, async () => {
    const fixture = schedulerFixture({variables: [['Flag', 1, false]], coldNamePicker: true});
    fixture.primary.settings.variables[0].DestDataType = 1;
    const before = structuredClone(fixture.primary.settings);
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {op: 'edit', target: 'Flag', name: 'Target', name_source: 'destination', ...patch},
    ]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
    assert.match(result.error.message, message);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.variableApplied, 0);
    assert.equal(fixture.variableCancelled, 1);
    assert.equal(fixture.applied, 0);
    assert.deepEqual(fixture.primary.settings, before);
  });
}

for (const [label, fixtureOptions, variables, code, message] of [
  ['different package type', {}, [
    {op: 'select_dest', names: ['Flag']},
    {op: 'edit', target: 'Flag', data_type: 5, value: 'x'},
  ], 'SCHEDULER_APPLY_REFUSED', /incompatible with the destination type/],
  ['matching manual type', {variables: [['Flag', 1, false]], disableVariableTypeTrigger: true}, [
    {op: 'edit', target: 'Flag', data_type: 1, value: true},
  ], 'SCHEDULER_STATE_UNVERIFIED', /The variable type trigger is disabled/],
  ['different type on destination add', {coldNamePicker: true}, [
    {op: 'add', name: 'Target', name_source: 'destination', data_type: 5, value: 'x'},
  ], 'SCHEDULER_APPLY_REFUSED', /incompatible with the destination type/],
]) {
  test(`refuses a ${label} when the variable type trigger is disabled`, async () => {
    const fixture = schedulerFixture(fixtureOptions);
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, code);
    assert.match(result.error.message, message);
    assert.equal(fixture.variableApplied, 0);
    assert.equal(fixture.applied, 0);
  });
}

for (const [label, DataType, Value, status] of [
  ['accepts the canonical null', 0, null, 'SUCCEEDED'],
  ['rejects the uncanonicalized null', 5, null, 'AMBIGUOUS'],
  ['rejects a changed value', 0, 'x', 'AMBIGUOUS'],
]) {
  test(`select_dest ${label} on reopen`, async () => {
    const fixture = schedulerFixture({includeNullDestination: true, onApply: settings => {
      const [row] = settings.variables;
      assert.deepEqual([row.Name, row.DataType, row.Value], ['pNull', 5, null]);
      Object.assign(row, {DataType, Value});
    }});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {op: 'select_dest', names: ['pNull']},
    ]});
    assert.equal(fixture.applied, 1);
    assert.equal(result.status, status, result.error?.message);
    if (status === 'SUCCEEDED') {
      const [row] = result.output.triggers.variables;
      assert.deepEqual([row.Name, row.DataType, row.Value], ['pNull', 0, null]);
    } else {
      assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
      assert.match(result.error.message, /The persisted trigger definition differs from the draft/);
    }
  });
}

for (const selection of ['select_all', 'deselect_all']) {
  test(`accepts idempotent ${selection} with the bulk selector button disabled`, async () => {
    const fixture = schedulerFixture({destInitiallySelected: selection === 'select_all'});
    const result = await run(fixture, 'cancel_edit_triggers', {jobs: [address], variables: [
      {op: 'select_dest', selection, cancel: true},
    ]});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(fixture.destCancelled, 1);
    assert.equal(fixture.applied, 0);
  });
}

test('loads a cold destination name picker and selects from its replacement', async () => {
  const fixture = schedulerFixture({coldNamePicker: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Target', name_source: 'destination', data_type: 4, value: 0},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]), [['Target', 4, 0]]);
});

test('empty destination selection is refused without applying', async () => {
  const fixture = schedulerFixture();
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'select_dest', selection: 'deselect_all'},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.match(result.error.message, /Apply is disabled for an empty selection/);
  assert.equal(fixture.applied, 0);
});

test('preserves explicit variable types and NULL, including a zero and Boolean false', async () => {
  const fixture = schedulerFixture();
  const date = '2030-01-03T08:00:00.000Z';
  const values = [[1, false], [2, date], [3, 1.5], [4, 0], [5, '0123']];
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    ...values.map(([data_type, value]) => ({op: 'add', name: 'Value' + data_type, data_type, value})),
    {op: 'add', name: 'Missing', is_null: true},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.DataType, row.Value]), [...values, [0, null]]);
});

test('accepts verified Integer rows for whole Floats and preserves fractional Floats', async () => {
  const fixture = schedulerFixture({canonicalizeFloat: true});
  const values = [0, 5, '0', '5', '5.0', '5e0', 3.5];
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables:
    values.map((value, index) => ({op: 'add', name: 'Float' + index, data_type: 3, value})),
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.DataType, row.Value]),
    [[4, 0], [4, 5], [4, 0], [4, 5], [4, 5], [4, 5], [3, 3.5]]);
});

test('refuses a canonicalized Float whose Integer value differs from the request', async () => {
  const fixture = schedulerFixture({canonicalizeFloat: true, variableDraftValue: 6});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Float', data_type: 3, value: 5},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.equal(fixture.applied, 0);
});

test('adds all five native variable types with hidden type menus left by earlier editors', async () => {
  const fixture = schedulerFixture();
  const values = [[1, true], [2, '2030-01-03T08:00:00.000Z'], [3, 3.5], [4, 42], [5, 'hello']];
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    ...values.map(([data_type, value]) => ({op: 'add', name: 'Value' + data_type, data_type, value})),
    {op: 'add', name: 'ExactInt64', data_type: 4, value: ' 9223372036854775807 '},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.DataType, row.Value]),
    [...values, [4, '9223372036854775807']]);
});

test('preserves empty strings and accepts valid calendar dates and decimal values', async () => {
  const fixture = schedulerFixture();
  const values = [
    [5, '', ''],
    [2, '2030-01-15T09:00:00.000Z', '2030-01-15T09:00:00.000Z'],
    [2, '2028-02-29T10:00:00Z', '2028-02-29T10:00:00.000Z'],
    [2, '2028-02-29T10:00:30.000+02:30', '2028-02-29T07:30:30.000Z'],
    [2, '2028-02-29T10:00', new Date(2028, 1, 29, 10).toISOString()],
    [3, ' +.35e1 ', 3.5],
  ];
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables:
    values.map(([data_type, value], index) => ({op: 'add', name: 'Value' + index, data_type, value})),
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.DataType, row.Value]),
    values.map(([dataType, , expected]) => [dataType, expected]));
});

test('refuses a DateTime draft value that rolls over to the requested date', async () => {
  const fixture = schedulerFixture({variableDraftValue: '2026-02-30T12:00:00.000Z'});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Date', data_type: 2, value: '2026-03-02T12:00:00.000Z'},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.match(result.error.message, /draft value differs/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.variableApplied, 1);
  assert.equal(fixture.applied, 0);
});

test('preserves DateTime seconds when the ISO timestamp has trailing zeros', async () => {
  const fixture = schedulerFixture();
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Date', data_type: 2, value: '2028-02-29T10:00:30.000000Z'},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.DataType, row.Value]),
    [[2, '2028-02-29T10:00:30.000Z']]);
});

const switchedDate = '2030-01-03T08:00:00.000Z';
for (const [from, initial, to, value, expected] of [
  [3, 3.5, 5, 'text', 'text'],
  [4, 42, 1, 'true', true],
  [1, false, 2, switchedDate, switchedDate],
]) {
  test(`switches the native variable editor from type ${from} to ${to}`, async () => {
    const fixture = schedulerFixture({variables: [['Existing', from, initial]]});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {op: 'edit', target: 'Existing', data_type: to, value},
    ]});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
      [['Existing', to, expected]]);
  });
}

for (const value of [
  false, true, 0, '', ' ', 'tomorrow', '2026-02-30T12:00:00.000Z', '2026-02-29T10:00:00.000Z',
  '2026-04-31T12:00+02:30', '2028-02-29T24:00Z', '2028-02-29T10:00+24:00',
  '2028-02-29T10:00:00.123Z', '2028-02-29T10:00:00.123000Z',
  '2028-02-29T10:00:00.1234Z', '2028-02-29T10:00:00.0001Z',
]) {
  test(`rejects invalid explicit DateTime ${JSON.stringify(value)} before browser work`, async () => {
    const execute = test.mock.fn();
    const runtime = schedulerRuntime(createStudioFixture(), execute);
    await assert.rejects(runtime.runStudioOp(findStudioOp(tool), {...ids, command: 'edit_triggers',
      jobs: [address], variables: [{op: 'add', name: 'Invalid', data_type: 2, value}],
    }), {code: 'REQUEST_REJECTED', message: /Invalid DateTime variable value.*whole seconds/});
    assert.equal(execute.mock.callCount(), 0);
  });
}

for (const change of [{op: 'edit', target: 'First'}, {op: 'edit_multi', targets: ['First', 'Second']}]) {
  test(`refuses subsecond DateTime in ${change.op} without an explicit type`, async () => {
    const fixture = schedulerFixture({variables: [['First', 2, switchedDate], ['Second', 2, switchedDate]]});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {...change, value: '2028-02-29T10:00:30.123Z'},
    ]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.match(result.error.message, /Invalid datetime variable value/);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.applied, 0);
  });
}

for (const [data_type, value, message] of [
  ...[0, 1, ''].map(value => [1, value, /Invalid boolean variable value/]),
  [1, 'maybe', /Invalid boolean variable value/],
  ...['', ' ', false, true, '0x10', '12abc', '1e999'].map(value => [3, value, /Invalid numeric variable value/]),
  ...[false, true, '', ' ', 1.5, '1.5'].map(value => [4, value, /Invalid integer variable value/]),
]) {
  test(`cancels the variable editor for invalid type ${data_type} value ${JSON.stringify(value)}`, async () => {
    const fixture = schedulerFixture();
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
      {op: 'add', name: 'Invalid', data_type, value},
    ]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
    assert.match(result.error.message, message);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.variableCancelled, 1);
    assert.equal(fixture.variableApplied, 0);
    assert.equal(fixture.applied, 0);
  });
}

test('reports Studio value validation without echoing the entered value', async () => {
  const value = 'private fixture value';
  const fixture = schedulerFixture({variableValueError: 'Rejected value: ' + value});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [{op: 'add', name: 'Example', value}]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.equal(result.error.message, 'Studio rejected the string variable value');
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.variableApplied, 0);
  assert.equal(fixture.variableCancelled, 1);
  assert.equal(fixture.applied, 0);
});

test('cancels the variable editor when two type menus are visible', async () => {
  const fixture = schedulerFixture({ambiguousTypeList: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'add', name: 'Ambiguous', data_type: 1, value: true},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.match(result.error.message, /Ambiguous .*boundlist/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.variableCancelled, 1);
  assert.equal(fixture.variableApplied, 0);
  assert.equal(fixture.applied, 0);
});

test('refuses blank, whitespace and duplicate names before applying', async () => {
  for (const [name, message] of [
    ['', /name is required/], ['  ', /name is required/], ['A B', /name cannot contain whitespace/],
    ['Existing', /name already exists/], ['existing', /name already exists/],
  ]) {
    const fixture = schedulerFixture({variables: [['Existing', 4, 0]]});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [{op: 'add', name}]});
    assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
    assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
    assert.match(result.error.message, message);
    assert.equal(result.cleanup_complete, true);
    assert.equal(fixture.variableApplied, 0);
    assert.equal(fixture.variableCancelled, 1);
    assert.equal(fixture.applied, 0);
    assert.equal(fixture.cancelled, 1);
  }
});

test('B3 applies five changes in a six-variable batch with an already NULL pNull', async () => {
  const variables = [
    ['pBool', 1, false], ['pInt', 4, 1], ['pFloat', 3, 1.5],
    ['pDate', 2, '2030-01-03T08:00:00.000Z'], ['pString', 5, 'before'], ['pNull', 0, null],
  ];
  const values = [true, 27, 3.5, '2030-01-15T10:00:00.000Z', 'B3', null];
  const fixture = schedulerFixture({variables});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: variables.map(([target], index) =>
    values[index] === null ? {op: 'edit', target, is_null: true} : {op: 'edit', target, value: values[index]})});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
    variables.map(([name, type], index) => [name, type, values[index]]));
  assert.equal(fixture.variableApplied, 5);
  assert.equal(fixture.variableCancelled, 1);
  assert.equal(fixture.applied, 1);
});

for (const [label, variables, edit, expected, applies] of [
  ['leaves one NULL unchanged', [['pNull', 0, null]], {op: 'edit', target: 'pNull'}, [['pNull', 0, null]], 0],
  ['leaves two NULLs unchanged', [['A', 0, null], ['B', 0, null]], {op: 'edit_multi', targets: ['A', 'B']},
    [['A', 0, null], ['B', 0, null]], 0],
  ['clears a mixed selection', [['A', 0, null], ['B', 5, 'before']], {op: 'edit_multi', targets: ['A', 'B']},
    [['A', 0, null], ['B', 0, null]], 1],
  ['renames an already NULL row', [['pNull', 0, null]], {op: 'edit', target: 'pNull', name: 'Renamed'},
    [['Renamed', 0, null]], 1],
]) {
  test('B3 ' + label, async () => {
    const fixture = schedulerFixture({variables});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [{...edit, is_null: true}]});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]), expected);
    assert.equal(fixture.variableApplied, applies);
    assert.equal(fixture.variableCancelled, 1 - applies);
    assert.equal(fixture.applied, applies);
  });
}

test('edits variables individually and in bulk, verifies hidden selection and deletes by row', async () => {
  const fixture = schedulerFixture({variables: [['A', 4, 0], ['BX', 5, 'x'], ['BY', 5, 'y']]});
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit_multi', targets: ['BX', 'BY'], is_null: true},
    {op: 'filter', value: 'A'},
    {op: 'edit', target: 'A', name: 'A2', data_type: 4, value: 9},
    {op: 'move_down', target: 'A2'},
    {op: 'move_up', target: 'BY'},
    {op: 'remove', target: 'BX'},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.filters[0].after.hidden_selection, ['BX', 'BY']);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
    [['BY', 0, null], ['A2', 4, 9]]);
});

test('edits a String and an Integer to the same Integer without renaming them', async () => {
  const fixture = schedulerFixture({variables: [['vText', 5, 'x'], ['vInt', 4, 42]]});
  fixture.primary.settings.variables[0].DestDisplayName = null;
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit_multi', targets: ['vText', 'vInt'], data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
    [['vText', 4, 7], ['vInt', 4, 7]]);
  assert.equal(fixture.variableApplied, 1);
  assert.equal(fixture.applied, 1);
});

test('refuses bulk changes across incompatible destination types before variable Apply', async () => {
  const fixture = schedulerFixture({variables: [['Target', 4, 0], ['Flag', 1, false]]});
  fixture.primary.settings.variables[0].DestDataType = 4;
  fixture.primary.settings.variables[1].DestDataType = 1;
  const before = structuredClone(fixture.primary.settings);
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit_multi', targets: ['Target', 'Flag'], data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.match(result.error.message, /incompatible with the destination type/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.variableApplied, 0);
  assert.equal(fixture.variableCancelled, 1);
  assert.equal(fixture.applied, 0);
  assert.deepEqual(fixture.primary.settings, before);
});

test('refuses bulk changes to incompatible bound variables after reopening the task', async () => {
  const fixture = schedulerFixture({variables: [['Flag', 1, false], ['Target', 4, 0]]});
  for (const row of fixture.primary.settings.variables) row.DestDisplayName = row.Name;
  const before = structuredClone(fixture.primary.settings);
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit_multi', targets: ['Flag', 'Target'], data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.match(result.error.message, /incompatible with the destination type/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.variableApplied, 0);
  assert.equal(fixture.variableCancelled, 1);
  assert.equal(fixture.applied, 0);
  assert.deepEqual(fixture.primary.settings, before);
});

test('refuses an explicit type conflict for a bound variable after reopening the task', async () => {
  const fixture = schedulerFixture({variables: [['Flag', 1, false]]});
  fixture.primary.settings.variables[0].DestDisplayName = 'Flag';
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit', target: 'Flag', data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_APPLY_REFUSED');
  assert.equal(fixture.variableApplied, 0);
  assert.equal(fixture.applied, 0);
});

test('unlocks a single bound NULL variable and reads its explicit value on reopen', async () => {
  const fixture = schedulerFixture({variables: [['Empty', 0, null], ['Other', 5, 'keep']]});
  fixture.primary.settings.variables[0].DestDisplayName = 'Empty';
  const result = await run(fixture, 'edit_triggers', {jobs: [address], variables: [
    {op: 'edit', target: 'Empty', is_null: false, data_type: 4, value: 7},
  ]});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
    [['Empty', 4, 7], ['Other', 5, 'keep']]);
  assert.equal(fixture.variableApplied, 1);
  assert.equal(fixture.applied, 1);
});

test('rejects a type-only bulk change that would overwrite distinct values', async () => {
  const fixture = schedulerFixture({variables: [['A', 5, '1'], ['B', 5, '2']]});
  await assert.rejects(run(fixture, 'edit_triggers', {jobs: [address],
    variables: [{op: 'edit_multi', targets: ['A', 'B'], data_type: 4}]}),
    {code: 'REQUEST_REJECTED', message: /explicit value or is_null/});
  assert.equal(fixture.applied, 0);
  assert.deepEqual(fixture.primary.settings.variables.map(row => row.Value), ['1', '2']);
});

test('writes a non-null value to bulk rows with an existing NULL', async () => {
  for (const patch of [{value: 7}, {is_null: false, value: 7, data_type: 4}]) {
    const fixture = schedulerFixture({variables: [['A', 0, null], ['B', 4, 2]]});
    const result = await run(fixture, 'edit_triggers', {jobs: [address],
      variables: [{op: 'edit_multi', targets: ['A', 'B'], ...patch}]});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.triggers.variables.map(row => [row.Name, row.DataType, row.Value]),
      [['A', 4, 7], ['B', 4, 7]]);
  }
});

test('deselects all numbered days while preserving the separately selected last day', async () => {
  const fixture = schedulerFixture();
  Object.assign(fixture.primary.settings, {Day1: true, LastDayOfMonth: true});
  const result = await run(fixture, 'edit_triggers', {jobs: [address],
    schedule: {filters: {days_of_month: 'deselect_all'}}});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.triggers.schedule.filters.days_of_month, []);
  assert.equal(result.output.triggers.schedule.filters.last_day_of_month, true);
});

test('verifies the period round trip in one draft and cancels without Apply', async () => {
  const fixture = schedulerFixture({disableFiltersWithoutStart: true});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart), edtPeriodCount: 2,
    edtTimeFilterStart: new Date(1899, 11, 30, 22), edtTimeFilterEnd: new Date(1899, 11, 30, 6), Day1: true});
  const before = structuredClone(fixture.primary.settings);
  const result = await run(fixture, 'cancel_edit_triggers', {
    jobs: [address], verify_period_round_trip: true,
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.period_round_trip, {
    days_time_disabled: true, weeks_filters_hidden: true, hours_time: {start: '22:00', end: '06:00'},
  });
  assert.equal(result.output.cancelled, true);
  assert.equal(result.effect_possible, false);
  assert.equal(fixture.applied, 0);
  assert.equal(fixture.cancelled, 2);
  assert.deepEqual(fixture.primary.settings, before);
});

test('cancels the round-trip draft if a time boundary fails to return', async () => {
  const fixture = schedulerFixture({forgetTimeOnWeeks: true});
  Object.assign(fixture.primary.settings, {edtStartTime: new Date(scheduledStart),
    edtTimeFilterStart: new Date(1899, 11, 30, 22), edtTimeFilterEnd: new Date(1899, 11, 30, 6)});
  const before = structuredClone(fixture.primary.settings);
  const result = await run(fixture, 'cancel_edit_triggers', {jobs: [address], verify_period_round_trip: true});
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
  assert.match(result.error.message, /hourly time boundaries did not return/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(fixture.applied, 0);
  assert.equal(fixture.cancelled, 1);
  assert.deepEqual(fixture.primary.settings, before);
});

test('retains the calendar and overnight window through hours, days, weeks and hours again', async () => {
  const fixture = schedulerFixture();
  const inputs = [
    {start_time: scheduledStart, period_type: 4, filters: {time: {start: '22:00:00', end: '06:00:00'},
      days_of_week: 'select_all', days_of_month: 'select_all', months: 'select_all'}},
    {period_type: 5}, {period_type: 6}, {period_type: 4},
  ];
  for (const [index, schedule] of inputs.entries()) {
    const result = await run(fixture, 'edit_triggers', {
      operation_id: 'period-' + index, jobs: [address], schedule,
    });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    const filters = result.output.triggers.schedule.filters;
    assert.equal(filters.visible, index !== 2);
    assert.deepEqual(filters.time, {start: '22:00', end: '06:00'});
    assert.equal(filters.days_of_week.length, 7);
    assert.equal(filters.days_of_month.length, 31);
    assert.equal(filters.months.length, 12);
  }
  const result = await run(fixture, 'edit_triggers', {jobs: [address], schedule: {filters: {
    days_of_week: 'deselect_all', days_of_month: 'deselect_all', months: 'deselect_all',
  }}});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  for (const name of ['days_of_week', 'days_of_month', 'months'])
    assert.deepEqual(result.output.triggers.schedule.filters[name], []);
});

test('refuses another account before opening an editor', async () => {
  const fixture = schedulerFixture();
  await assert.rejects(run(fixture, 'edit_triggers', {jobs: [{...address, user_name: 'someone'}], startup: true}),
    /authenticated Loginom account/);
  assert.equal(fixture.applied, 0);
  assert.equal(fixture.cancelled, 0);
});

test('records a verified edit when a one-off run clears the next start before the receipt', async () => {
  const fixture = schedulerFixture({enabled: true, onCancel: row => { row.NextStartTime = new Date(NaN); }});
  const runtime = schedulerRuntime(fixture);
  const result = await runtime.runStudioOp(findStudioOp(tool), {...ids, command: 'edit_triggers',
    jobs: [address], startup: true, schedule: {start_time: scheduledStart, repeat: false}});

  assert.equal(fixture.applied, 1);
  assert.equal(fixture.cancelled, 1);
  assert.ok(Number.isNaN(fixture.primary.data.NextStartTime.getTime()));
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.triggers.startup, true);
  assert.equal(result.output.triggers.schedule.next_start_time, new Date(scheduledStart).toISOString());
  assert.equal(runtime.hasUnsettledWork(), false);
});

for (const [field, value] of Object.entries({
  UserName: 'another-owner', Guid: '00000000-0000-4000-8000-000000000004',
  Enabled: false, PackageFileName: '/analyst/other.lgp', NodeKey: 'other-node', Caption: 'Renamed task',
})) {
  test('refuses to record a verified edit when the selected task changes ' + field, async () => {
    const fixture = schedulerFixture({enabled: true, onCancel: row => { row[field] = value; }});
    const result = await run(fixture, 'edit_triggers', {jobs: [address], startup: true,
      schedule: {start_time: scheduledStart, repeat: false}});

    assert.equal(fixture.applied, 1);
    assert.equal(fixture.cancelled, 1);
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'SCHEDULER_STATE_UNVERIFIED');
  });
}

for (const reloadRowIds of [true, false]) {
  const change = reloadRowIds ? 'store row IDs' : 'next start after a one-off run';
  test('recovers a lost Apply reply with changed ' + change, async () => {
    const fixture = schedulerFixture({enabled: true, variables: [['A', 4, 1]], reloadRowIds});
    let lost = false;
    const runtime = schedulerRuntime(fixture, async code => {
      const result = await runInNewContext(code, fixture.globals)(fixture.page);
      if (!lost && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true')) {
        lost = true;
        throw Error('Transport lost the completed reply');
      }
      return result;
    });
    const result = await runtime.runStudioOp(findStudioOp(tool), {...ids, command: 'edit_triggers',
      jobs: [address], startup: true, schedule: {start_time: scheduledStart, repeat: false}});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(fixture.applied, 1);
    if (!reloadRowIds) fixture.primary.data.NextStartTime = new Date(NaN);
    await runtime.inspect({operationId: ids.operation_id});
    assert.equal(fixture.applied, 1);
    assert.equal(fixture.primary.settings.chkStartOnServerStartup, true);
    assert.equal(runtime.hasUnsettledWork(), false);
  });
}
