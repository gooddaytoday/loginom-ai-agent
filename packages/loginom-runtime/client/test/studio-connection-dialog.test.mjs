import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'connection-dialog', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_dialog');

test('Dock registers the common wizard and admits a blank provider only in a writable scenario', () => {
  const { workspaceContext } = createStudioFixture();
  const params = { ...request, action: 'inspect_new_wizard', provider_name: 'BigQuery', close_action: 'confirm_discard' };
  assert.ok(op(), 'dock_connection_dialog is registered');
  assert.deepEqual(op().tool.inputSchema.properties.action.enum,
    ['inspect_new_wizard', 'configure_active_warning', 'edit_common_fields']);
  assert.equal(op().prepare(params, workspaceContext).browserTask.parameters.provider_name, 'BigQuery');
  assert.throws(() => op().prepare(params, createStudioFixture({ readOnly: true }).workspaceContext), /writable/);
});

test('Dock requires explicit suppression and refuses secret or out-of-scope wizard input', () => {
  const { workspaceContext } = createStudioFixture();
  const active = { ...request, action: 'configure_active_warning', label: 'Local SQLite', decision: 'yes_remember' };
  const prepare = args => op().prepare(args, workspaceContext);
  assert.throws(() => prepare(active), /selected connection dialog action/);
  assert.doesNotThrow(() => prepare({ ...active, allow_session_suppression: true }));
  assert.throws(() => prepare({ ...active, allow_session_suppression: true, decision: 'no' }), /selected connection dialog action/);
  const edit = { ...request, action: 'edit_common_fields', target_label: 'Local SQLite', open_via: 'button', finish: 'discard' };
  for (const comment of ['x'.repeat(501), 'token: sample', 'https:' + '//example.invalid', 'test/path']) {
    assert.throws(() => prepare({ ...edit, comment }), /safe text/);
  }
  assert.throws(() => prepare({ ...edit, label: 'x'.repeat(201) }), /safe text/);
  assert.throws(() => prepare({ ...edit, label: 'Draft', label_mode: 'auto' }), /selected connection dialog action/);
  assert.throws(() => prepare({ ...edit, button: 'btnTestConnection' }), /selected connection dialog action/);
});

test('Dock documents and requires an explicit wizard opening method for common field edits', () => {
  const { workspaceContext } = createStudioFixture();
  const { description, inputSchema } = op().tool;
  assert.match(description, /edit_common_fields requires open_via/);
  assert.match(inputSchema.properties.open_via.description, /Required for edit_common_fields/);
  assert.deepEqual(inputSchema.properties.open_via.enum, ['button', 'enter', 'dblclick']);
  const edit = { ...request, action: 'edit_common_fields', target_label: 'SQLite', finish: 'discard' };
  assert.throws(() => op().prepare(edit, workspaceContext), /selected connection dialog action/);
});

function dialogFixture({ cards = [], failApply = false, changeSort = false, changeSortOnApply = false, closeOnlyOnEnter = false,
  studioWarningSuppressed = false, labelFilter, labelFilters = labelFilter ? [{ id: 'Title', value: labelFilter }] : [],
  groupBy, collapsedGroups = [],
  newCard = {}, staleFieldsAfterKeep = false, floatingModePicker = false, replaceRecordOnApply = false,
  directGuidOnApply = false, filtersAfterApply, filtersAfterWarning, reversedRender, selectedCards = [],
  failRestoreSelection = false } = {}) {
  const f = createStudioFixture();
  const { document, globals, pkg, workflow, controller, components } = f;
  const model = controller.FController;
  model.FDiagram = {};
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Сценарий' }];
  const prefix = ref.prefix, base = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const connections = {}, module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;
  const body = document.body, handlers = new Map(), clicks = [], entries = [];
  const cmp = el => components.get(el.id);
  const el = (parent, tid, text = '', handler, options) => {
    const node = f.addElement(parent, 'div', { tid, text, ext: {}, ...options });
    if (handler) handlers.set(node, handler);
    return node;
  };
  const moduleRoot = el(body, 'module');
  const listRoot = el(body, base);
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } } });
  let selected = [], tick = Date.now(), index = 0, order = 'ASC';
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const toList = () => navigate(connections, view);
  const toModule = () => navigate(module, { FView: { el: { dom: moduleRoot } } });
  const crumb = el(body, prefix + ';cnrNaviMode;b.s_0', 'Module', toModule);
  cmp(crumb)._node = { data: { node: module } };
  el(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', toList);
  el(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Сценарий', () => navigate(workflow, model));
  const rows = () => [...entries].sort((a, b) => a.data.Title.localeCompare(b.data.Title) * (order === 'ASC' ? 1 : -1));
  const collapsed = new Set(collapsedGroups);
  const filterWrites = [];
  let applied = false, readbackOpened = false;
  const makeStore = (specs = labelFilters) => {
    const filters = { items: specs.map(({ id, property = 'Title', value, operator, disabled = false }) => ({
      getId: () => id, getProperty: () => property, getValue: () => value, getAnyMatch: () => property === 'Title',
      getOperator: () => operator, getDisabled: () => disabled,
      setDisabled: next => { filterWrites.push(next); disabled = next; },
    })) };
    const filtered = () => rows().filter(record => filters.items.every(filter => {
      if (filter.getDisabled()) return true;
      const actual = record.data[filter.getProperty()];
      return typeof actual === 'string' ? actual.includes(filter.getValue()) : actual === filter.getValue();
    }));
    return {
      getRange: filtered, getCount: () => filtered().length, getData: () => ({ items: filtered() }), isLoading: () => false,
      isFiltered: () => filters.items.some(filter => !filter.getDisabled()), getFilters: () => filters,
      getGrouper: () => groupBy ? { getProperty: () => groupBy } : null,
      getGroups: () => ({
        items: [...new Set(filtered().map(record => record.data[groupBy]))].map(key => ({
          getGroupKey: () => key, getRange: () => filtered().filter(record => record.data[groupBy] === key),
        })),
      }),
      getSorters: () => ({ items: [{ getProperty: () => 'Title', getDirection: () => order }] }),
      sort: (_field, direction) => { order = direction; },
    };
  };
  view.Store = makeStore();
  const filtered = () => view.Store.getRange();
  view.ListView = {
    el: { dom: listRoot }, getNode: record => filtered().includes(record) && !collapsed.has(record.data[groupBy]) ? record.row : null,
    groupingFeature: { isExpanded: key => !collapsed.has(key), collapse: key => collapsed.add(key), expand: key => collapsed.delete(key) },
    getRecord: row => entries.find(record => record.row === row),
    getSelectionModel: () => ({
      deselectAll: () => { selected = []; },
      select: records => {
        if (failRestoreSelection) throw Error('Selection cannot be restored');
        selected = records.filter(record => filtered().includes(record));
      },
    }),
  };
  if (reversedRender) {
    view.ListView.getNodes = () => {
      const nodes = filtered().map(record => record.row);
      const reversed = reversedRender === 'after-apply' ? applied : !readbackOpened;
      return reversed ? nodes.reverse() : nodes;
    };
  }
  const source = { getRange: rows, getCount: () => entries.length };
  globals.bg.ext = { GetStoreSource: () => source, GetSelectedGridRecords: () => selected };
  el(listRoot, base + ';btnTable', 'Table').className = 'table';
  cmp(listRoot.querySelectorAll('.table')[0]).pressed = true;
  const toolbar = (name, fn) => el(listRoot, base + ';tbrActions;' + name, name, fn);
  const attachRow = (record, index) => {
    record.row = el(listRoot, 'row-' + (index + 1), record.data.Title, event => {
      selected = [record];
      if (event.double || event.key === 'Enter') configure(record);
    });
  };
  const add = ({ title = 'BigQuery', path = '', status = 0, comment = '', generated = true,
    provider = 'bigqueryconnection', applyWarning, memory = false } = {}) => {
    const Data = { Guid: 'd0000000-0000-4000-8000-' + String(entries.length + 1).padStart(12, '0') };
    const icon = 'bg-vendor-icon-' + provider;
    const record = { data: { Data, Title: title, ConnectionPath: path, IconCls: icon, Group: 'BigQuery',
      ConnectionStatus: status, GeneratedTitle: generated, comment }, applyWarning, memory };
    attachRow(record, entries.length);
    entries.push(record);
  };
  cards.forEach(add);
  selected = selectedCards.map(index => entries[index]);
  const tree = el(listRoot, base + ';pnlConnectionsTree');
  const providerName = newCard.title ?? 'BigQuery';
  const vendor = el(tree, base + ';pnlConnectionsTree;' + providerName + ';TreeText', providerName, event => {
    assert.equal(event.double, true);
    add(newCard);
  });
  const treeRoot = { childNodes: [], isExpanded: () => true };
  const leaf = { data: { text: providerName, iconCls: 'bg-vendor-icon-' + (newCard.provider ?? 'bigqueryconnection') },
    isLeaf: () => true, parentNode: { data: { text: 'Database' }, parentNode: treeRoot, isExpanded: () => true } };
  treeRoot.cascadeBy = visit => [treeRoot, leaf].forEach(visit);
  Object.assign(cmp(tree), { getStore: () => ({ getRoot: () => treeRoot }),
    getView: () => ({ getNode: () => vendor, getRecord: () => leaf }) });
  view.Items = { pnlConnectionsTree: cmp(tree) };
  toolbar('btnShowVendors', () => { tree.style.display = tree.style.display ? '' : 'none'; });
  toolbar('btnConfigConnection', () => configure(selected[0]));
  for (const name of ['btnTestConnection', 'btnURLTest', 'btnConnect', 'btnExecute', 'btnSave']) {
    toolbar(name, () => assert.fail('Unexpected provider or package action'));
  }

  function box(title, message, answers) {
    const dialog = el(body, 'msgbox-1', '', undefined, { className: 'x-window x-message-box' });
    const ctrl = cmp(dialog);
    const msg = el(dialog, 'msgbox-1;cnt;cnt;cmp', message);
    Object.assign(ctrl, { cfg: { title }, msg: { el: { dom: msg } } });
    globals.Ext.Msg = ctrl;
    for (const [name, caption, fn] of answers) el(dialog, 'msgbox-1;tlb;' + name, caption, () => { dialog.remove(); fn(); });
    return ctrl;
  }
  function configure(record) {
    if (applied) readbackOpened = true;
    if (record.data.ConnectionStatus !== 1) return openWizard(record);
    const proceed = () => {
      record.data.ConnectionStatus = 0;
      if (filtersAfterWarning) view.Store = makeStore(filtersAfterWarning);
      openWizard(record);
    };
    if (studioWarningSuppressed) return proceed();
    box('Loginom 7.4.2', 'Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?', [
      ['yes', 'Да', proceed], ['no', 'Да, больше не спрашивать', proceed], ['cancel', 'Нет', () => {}],
    ]);
  }
  function openWizard(record) {
    const data = record.data, wizard = el(body, wizardTid);
    const parent = { ParentNode: connections, FConnectionNode: data.Data, Guid: data.Data.Guid ?? data.Data };
    navigate({ ParentNode: parent }, { FView: { el: { dom: wizard } }, FModelNode: data.Data });
    if (data.IconCls === 'bg-vendor-icon-sqliteunidacdbconnection') {
      for (const [name, value] of [['InMemoryDB', record.memory], ['DatabasePath', data.ConnectionPath]]) {
        cmp(el(wizard, wizardTid + ';SQLiteUniDACDBConnectionWizard;cntParams;ped' + name + ';ValueControl'))
          .getValue = () => value;
      }
    }
    let auto = data.GeneratedTitle;
    const label = el(wizard, wizardTid + ';fldLabel');
    const labelInput = el(label, wizardTid + ';fldLabel;InputEl');
    labelInput.value = data.Title;
    cmp(label).getValue = () => labelInput.value;
    cmp(label).inputEl = { dom: labelInput };
    const description = el(wizard, wizardTid + ';fldDescription');
    const descriptionInput = el(description, wizardTid + ';fldDescription;InputEl');
    descriptionInput.value = data.comment;
    cmp(description).getValue = () => descriptionInput.value;
    cmp(description).inputEl = { dom: descriptionInput };
    const mode = el(wizard, wizardTid + ';cbxConnectionTitleMode');
    cmp(mode).getValue = () => auto;
    el(mode, wizardTid + ';cbxConnectionTitleMode;trg_picker', '', () => {
      const pickerTid = wizardTid + ';cbxConnectionTitleMode;boundlist';
      const picker = floatingModePicker ? el(body, pickerTid, '', undefined, { attrs: { role: 'menu' } })
        : el(wizard, pickerTid);
      cmp(mode).isExpanded = true;
      cmp(mode).getPicker = () => cmp(picker);
      for (const [value, caption] of [[true, 'Автоматическая метка'], [false, 'Пользовательская метка']]) {
        const option = el(picker, pickerTid + ';' + caption.replace(' ', '_'), caption, () => {
          auto = value;
          if (auto) labelInput.value = 'BigQuery';
          cmp(mode).isExpanded = false;
          picker.remove();
        }, { className: 'x-boundlist-item' });
        if (floatingModePicker) option.id = '';
      }
    });
    const reset = el(label, wizardTid + ';fldLabel;trg_trgReturnDefaultConnectionTitle', '', () => { labelInput.value = 'BigQuery'; });
    if (auto) reset.style.display = 'none';
    const close = () => { wizard.remove(); selected = []; toList(); };
    el(wizard, wizardTid + ';btnClose', '', ({ key }) => {
      if (closeOnlyOnEnter) assert.equal(key, 'Enter');
      box('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', [
        ['yes', 'Да', () => { if (changeSort) order = 'DESC'; close(); }],
        ['no', 'Нет', () => {
          if (!staleFieldsAfterKeep) return;
          auto = false;
          cmp(label).getValue = () => data.Title;
          cmp(description).getValue = () => data.comment;
        }],
      ]);
    });
    const done = el(wizard, wizardTid + ';btnDone', 'Готово', () => {
      if (failApply) {
        const error = box('Loginom 7.4.2', 'Ошибка', [['ok', 'OK', () => {}]]);
        globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: error } } };
        return;
      }
      if (record.applyWarning && done.textContent === 'Готово') {
        done.textContent = 'Всё равно продолжить';
        el(wizard, wizardTid + ';btnError', 'Подробнее...').setAttribute('data-qtip', record.applyWarning);
        return;
      }
      Object.assign(data, { Title: labelInput.value, GeneratedTitle: auto, comment: descriptionInput.value });
      if (directGuidOnApply) data.Data = data.Data.Guid ?? data.Data;
      if (replaceRecordOnApply) {
        const index = entries.indexOf(record);
        const updated = { ...record, data: { ...data } };
        record.row.remove();
        entries[index] = updated;
        attachRow(updated, index);
      }
      if (changeSortOnApply) order = 'DESC';
      if (filtersAfterApply) view.Store = makeStore(filtersAfterApply);
      applied = true;
      close();
    });
    for (const name of ['btnTestConnection', 'btnURLTest', 'btnConnect', 'btnExecute']) {
      el(wizard, wizardTid + ';' + name, name, () => assert.fail('Unexpected provider action'));
    }
  }

  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  navigate(workflow, model);
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(value) {
      const locate = () => {
        const selector = value.slice(0, -8);
        const query = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
        return document.querySelectorAll(query).find(el => el.checkVisibility());
      };
      const click = async (options, double) => {
        const node = locate();
        assert.ok(node, 'Locator points to a visible fixture control');
        if (options.trial) return;
        clicks.push(node.getAttribute('data-tid'));
        await handlers.get(node)({ double });
      };
      return { click, dblclick: options => click(options, true), fill: async value => { locate().value = value; },
        press: async key => { if (key !== 'Tab') await handlers.get(locate())({ key }); } };
    },
  };
  const journal = [];
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return {
    entries, clicks, journal, order: () => order, filtered, collapsed, filterWrites, selected: () => selected,
    filterActive: () => !labelFilters.length || view.Store.isFiltered(),
    filterDisabled: () => view.Store.getFilters().items.map(filter => filter.getDisabled()),
    async run(action, args, cleanupComplete = true) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'dialog-' + ++index, action, ...args });
      assert.equal(outcome.cleanup_complete, cleanupComplete, JSON.stringify(outcome));
      assert.equal(controller.Node.data.node, workflow);
      assert.equal(document.querySelectorAll('.x-window,.x-menu').filter(el => el.checkVisibility()).length, 0);
      assert.ok(!clicks.some(tid => /;(btnSave|btnConnect|btnTestConnection|btnURLTest|btnExecute)$/.test(tid)));
      return outcome;
    },
  };
}

test('inspect blank BigQuery retains the created card and confirms both close paths without testing it', async () => {
  for (const close_action of ['confirm_discard', 'keep_then_discard']) {
    const f = dialogFixture({ closeOnlyOnEnter: true });
    const outcome = await f.run('inspect_new_wizard', {
      provider_name: 'BigQuery', close_action, draft_label: 'Draft', draft_comment: 'Temporary comment',
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.package_saved, false);
    assert.equal(outcome.output.initial.label_mode, 'auto');
    assert.equal(outcome.output.initial.label_editable, true);
    assert.equal(outcome.output.initial.comment, '');
    assert.equal(outcome.output.path_empty, true);
    assert.equal(outcome.output.buttons.btnURLTest, true);
    assert.equal(outcome.output.kept_open, close_action === 'keep_then_discard');
    assert.equal(outcome.output.count_before, 0);
    assert.equal(outcome.output.count_after, 1);
    assert.equal(f.entries[0].data.Title, 'BigQuery');
    assert.equal(f.entries[0].data.comment, '');
    assert.equal(f.clicks.includes('msgbox-1;tlb;no'), close_action === 'keep_then_discard');
    assert.doesNotMatch(JSON.stringify(f.journal), /Temporary comment/);
  }
});

test('confirms the SQLite draft still visible after declining to close the wizard', async () => {
  const f = dialogFixture({
    newCard: { title: 'SQLite', provider: 'sqliteunidacdbconnection' },
    closeOnlyOnEnter: true, staleFieldsAfterKeep: true,
  });
  const outcome = await f.run('inspect_new_wizard', {
    provider_name: 'SQLite', close_action: 'keep_then_discard',
    draft_label: 'Draft SQLite', draft_comment: 'Temporary comment',
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.kept_open, true);
  assert.equal(f.entries[0].data.Title, 'SQLite');
  assert.equal(f.entries[0].data.comment, '');
});

test('maps each active warning decision to its exact scoped ExtJS button and observes the status', async () => {
  for (const [decision, button, status] of [['no', 'cancel', 'on'], ['yes', 'yes', 'untested'], ['yes_remember', 'no', 'untested']]) {
    const f = dialogFixture({ cards: [{ status: 1 }] });
    const outcome = await f.run('configure_active_warning', {
      label: 'BigQuery', decision, ...(decision === 'yes_remember' ? { allow_session_suppression: true } : {}),
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.status, status);
    assert.equal(outcome.output.warning_shown, true);
    assert.match(outcome.output.warning_text, /деактивации/);
    assert.deepEqual(outcome.output.warning_buttons, ['Да', 'Да, больше не спрашивать', 'Нет']);
    assert.equal(f.clicks.find(tid => tid.startsWith('msgbox-1;tlb;')), 'msgbox-1;tlb;' + button);
  }
});

test('confirms deactivation of a previously selected XSD already hidden by a filter', async () => {
  const f = dialogFixture({
    cards: [{ title: 'XSD', provider: 'xsdfilesconnection', status: 1 }, { title: 'Keep Other' }],
    labelFilter: 'Keep', selectedCards: [0, 1],
  });
  const connection_id = f.entries[0].data.Data.Guid;
  assert.deepEqual(f.filtered(), [f.entries[1]]);
  const outcome = await f.run('configure_active_warning', { connection_id, decision: 'yes' });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.connection_id, connection_id);
  assert.equal(outcome.output.status, 'untested');
  assert.deepEqual(f.filterDisabled(), [false]);
  assert.deepEqual(f.filterWrites, [true, false]);
  assert.deepEqual(f.filtered(), [f.entries[1]]);
  assert.deepEqual(f.selected(), [f.entries[1]]);
});

test('confirms XSD deactivation when an active status filter hides the row and Studio re-enables a disabled filter', async () => {
  const active = { id: 'Active only', property: 'ConnectionStatus', value: 1 };
  const disabled = { id: 'Title', value: 'Keep', disabled: true };
  const f = dialogFixture({
    cards: [{ title: 'XSD', provider: 'xsdfilesconnection', status: 1 }, { title: 'Keep Other', status: 1 }],
    labelFilters: [active, disabled],
    filtersAfterWarning: [active, { ...disabled, id: 'Rebuilt Title', disabled: false }],
    selectedCards: [0, 1],
  });
  const connection_id = f.entries[0].data.Data.Guid;
  assert.equal(f.filtered().length, 2);
  const outcome = await f.run('configure_active_warning', { connection_id, decision: 'yes' });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.connection_id, connection_id);
  assert.equal(outcome.output.status, 'untested');
  assert.deepEqual(f.filterDisabled(), [false, true]);
  assert.deepEqual(f.filterWrites, [true]);
  assert.deepEqual(f.filtered(), [f.entries[1]]);
  assert.deepEqual(f.selected(), [f.entries[1]]);
});

for (const [labelFilter, filterWrites] of [['XSD', []], ['Keep', [true, false]]]) {
  test(`declining the warning preserves active XSD under filter ${labelFilter}`, async () => {
    const f = dialogFixture({
      cards: [{ title: 'XSD', provider: 'xsdfilesconnection', status: 1 }, { title: 'Keep Other' }],
      labelFilter, selectedCards: [0],
    });
    const connection_id = f.entries[0].data.Data.Guid;
    const before = f.filtered();
    const outcome = await f.run('configure_active_warning', { connection_id, decision: 'no' });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.connection_id, connection_id);
    assert.equal(outcome.output.status, 'on');
    assert.deepEqual(f.filterDisabled(), [false]);
    assert.deepEqual(f.filterWrites, filterWrites);
    assert.deepEqual(f.filtered(), before);
  });
}

test('reports the first failed cleanup step after confirming deactivation', async () => {
  const f = dialogFixture({ cards: [{ status: 1 }], selectedCards: [0], failRestoreSelection: true });
  const outcome = await f.run('configure_active_warning', { label: 'BigQuery', decision: 'yes' }, false);
  assert.equal(f.entries[0].data.ConnectionStatus, 0);
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.error.code, 'CONNECTION_DIALOG_CLEANUP_UNCONFIRMED');
  assert.match(outcome.error.message, /\(stage=restoreSelection\)/);
});

test('refuses another active wizard once this session has remembered consent', async () => {
  const f = dialogFixture({ cards: [{ status: 1 }, { title: 'Second', status: 1 }] });
  const remembered = await f.run('configure_active_warning', {
    label: 'BigQuery', decision: 'yes_remember', allow_session_suppression: true,
  });
  assert.equal(remembered.status, 'SUCCEEDED');
  const next = await f.run('configure_active_warning', { label: 'Second', decision: 'no' });
  assert.equal(next.status, 'NOT_APPLIED');
  assert.equal(next.error.code, 'CONNECTION_DIALOG_WARNING_SUPPRESSED');
  assert.equal(f.entries[1].data.ConnectionStatus, 1);
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 1);
});

test('reports the actual deactivation when Studio has suppressed the warning outside Dock', async () => {
  const f = dialogFixture({ cards: [{ status: 1 }], studioWarningSuppressed: true });
  const outcome = await f.run('configure_active_warning', { label: 'BigQuery', decision: 'no' });
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.error.code, 'CONNECTION_DIALOG_WARNING_SUPPRESSED');
  assert.equal(outcome.output.warning_shown, false);
  assert.equal(outcome.output.status, 'untested');
  assert.equal(outcome.effect_possible, true);
  assert.equal(f.entries[0].data.ConnectionStatus, 0);
});

test('applies common fields, restores auto label with comment, and verifies persisted values and table order', async () => {
  const f = dialogFixture({ cards: [{ title: 'Bravo', generated: false, comment: 'Original' }, { title: 'Alpha' }] });
  const connection_id = f.entries[0].data.Data.Guid;
  const outcome = await f.run('edit_common_fields', {
    connection_id, open_via: 'enter', comment: 'Updated', restore_auto_label: true, finish: 'apply', verify_sort_preserved: true,
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.initial.label_mode, 'manual');
  assert.equal(outcome.output.edited.label_mode, 'auto');
  assert.equal(outcome.output.sort_preserved, true);
  assert.equal(f.entries[0].data.Title, 'BigQuery');
  assert.equal(f.entries[0].data.comment, 'Updated');
  const alreadyAuto = await f.run('edit_common_fields', {
    connection_id, open_via: 'button', comment: 'Second update', restore_auto_label: true, finish: 'apply',
  });
  assert.equal(alreadyAuto.status, 'SUCCEEDED', JSON.stringify(alreadyAuto));
  assert.equal(f.entries[0].data.comment, 'Second update');
});

test('switches SQLite label mode in both directions through the owned floating picker', async () => {
  for (const label_mode of ['manual', 'auto']) {
    const f = dialogFixture({
      cards: [{ title: 'SQLite', provider: 'sqliteunidacdbconnection', generated: label_mode === 'manual', comment: 'Original' }],
      floatingModePicker: true,
    });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', label_mode, finish: 'discard',
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.edited.label_mode, label_mode);
    assert.equal(outcome.output.edited.comment, 'Original');
    assert.equal(f.entries[0].data.GeneratedTitle, label_mode === 'manual');
  }
});

test('applies common fields after the empty REST and SQLite wizard confirmations', async () => {
  for (const [provider, applyWarning] of [
    ['restclientconnection', 'Не указан URL сервиса'],
    ['sqliteunidacdbconnection', 'Не указана строка подключения'],
  ]) {
    const f = dialogFixture({ cards: [{ provider, applyWarning }] });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', comment: 'Updated', finish: 'apply',
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.edited.comment, 'Updated');
    assert.equal(f.entries[0].data.comment, 'Updated');
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 2);
  }
});

test('reopens the applied empty card by GUID after the grid replaces and reorders its row', async () => {
  const f = dialogFixture({
    cards: [{ title: 'SQLite', provider: 'sqliteunidacdbconnection' }, { title: 'Zebra' }],
    replaceRecordOnApply: true,
  });
  const connection_id = f.entries[0].data.Data.Guid;
  const outcome = await f.run('edit_common_fields', {
    target_label: 'SQLite', open_via: 'button', label: 'Zulu', comment: 'Updated', finish: 'apply',
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.connection_id, connection_id);
  assert.equal(f.filtered()[1].data.Title, 'Zulu');
  assert.equal(f.filtered()[1].data.comment, 'Updated');
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
});

test('applies to a named SQLite database only when the wizard confirms memory mode', async () => {
  for (const [path, memory, status] of [
    ['Local DB', true, 'SUCCEEDED'],
    ['Local DB', false, 'NOT_APPLIED'],
    [':memory:', false, 'NOT_APPLIED'],
    ['fixtures/local', true, 'NOT_APPLIED'],
  ]) {
    const f = dialogFixture({ cards: [{ provider: 'sqliteunidacdbconnection', path, memory }] });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', comment: 'Updated', finish: 'apply',
    });
    assert.equal(outcome.status, status, JSON.stringify(outcome));
    assert.equal(f.entries[0].data.comment, status === 'SUCCEEDED' ? 'Updated' : '');
    assert.equal(f.clicks.some(tid => tid.endsWith(';btnDone')), status === 'SUCCEEDED');
  }
});

for (const [description, labelFilters] of [
  ['no filter', []],
  ['an active filter', [{ id: 'Title', value: 'Keep' }]],
  ['an unchanged disabled filter', [{ id: 'Title', value: 'Other', disabled: true }]],
]) {
  test(`reopens a visible SQLite after Apply with ${description}`, async () => {
    const f = dialogFixture({
      cards: [{ title: 'Keep SQLite', provider: 'sqliteunidacdbconnection' }, { title: 'Keep Other' }],
      labelFilters, reversedRender: 'before-readback',
    });
    const connection_id = f.entries[0].data.Data.Guid;
    const outcome = await f.run('edit_common_fields', {
      connection_id, open_via: 'button', comment: 'Updated', finish: 'apply', verify_sort_preserved: true,
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.connection_id, connection_id);
    assert.equal(outcome.output.sort_preserved, true);
    assert.deepEqual(f.filterDisabled(), labelFilters.map(filter => filter.disabled ?? false));
    assert.deepEqual(f.filterWrites, []);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  });
}

for (const [visibility, title] of [['hides', 'Memory SQLite'], ['still shows', 'Keep SQLite']]) {
  test(`CONNUI-123 restores the disabled filter when Studio re-enables it and ${visibility} SQLite after Apply`, async () => {
    const f = dialogFixture({
      cards: [
        { title, provider: 'sqliteunidacdbconnection', path: ':memory:', memory: true },
        { title: 'Keep Other' },
      ],
      labelFilters: [{ id: 'Title', value: 'Keep', disabled: true }],
      filtersAfterApply: [{ id: 'Title rebuilt', value: 'Keep' }],
    });
    const connection_id = f.entries[0].data.Data.Guid;
    assert.equal(f.filtered().length, 2);
    const outcome = await f.run('edit_common_fields', {
      connection_id, open_via: 'button', comment: 'Updated', finish: 'apply', verify_sort_preserved: true,
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.connection_id, connection_id);
    assert.equal(outcome.output.edited.comment, 'Updated');
    assert.equal(outcome.output.sort_preserved, true);
    assert.deepEqual(f.filterDisabled(), [true]);
    assert.deepEqual(f.filterWrites, [true]);
    assert.equal(f.filtered().length, 2);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  });
}

test('confirms the status of an applied memory SQLite by GUID with its original filter restored', async () => {
  const f = dialogFixture({
    cards: [
      { title: 'Memory DB', provider: 'sqliteunidacdbconnection', path: 'Memory DB', memory: true, status: 2 },
      { title: 'Keep Visible' },
    ],
    labelFilter: 'Keep', directGuidOnApply: true,
  });
  const connection_id = f.entries[0].data.Data.Guid;
  const outcome = await f.run('edit_common_fields', {
    connection_id, open_via: 'button', comment: 'Updated', finish: 'apply',
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.status, 'off');
  assert.equal(f.entries[0].data.comment, 'Updated');
  assert.equal(f.filterActive(), true);
  assert.deepEqual(f.filtered().map(record => record.data.Title), ['Keep Visible']);
});

for (const [label, expectedVisible] of [
  ['Exclude', ['Keep Alpha', 'Keep Zulu']],
  ['Keep Middle', ['Keep Alpha', 'Keep Middle', 'Keep Zulu']],
]) {
  test(`verifies filtered memory SQLite renamed to ${label} after Apply changes both filter IDs`, async () => {
    const f = dialogFixture({
      cards: [
        { title: 'Hidden', provider: 'sqliteunidacdbconnection', path: ':memory:', memory: true },
        { title: 'Keep Alpha' }, { title: 'Keep Zulu' },
      ],
      labelFilters: [{ id: 'Title', value: 'Keep' }, { id: 'Other', value: '', disabled: true }],
      filtersAfterApply: [{ id: 'Other rebuilt', value: '' }, { id: 'Title rebuilt', value: 'Keep' }],
      replaceRecordOnApply: true, selectedCards: [0, 1],
    });
    const connection_id = f.entries[0].data.Data.Guid;
    assert.deepEqual(f.filtered().map(record => record.data.Title), ['Keep Alpha', 'Keep Zulu']);
    const outcome = await f.run('edit_common_fields', {
      connection_id, open_via: 'button', label, comment: 'Updated', finish: 'apply', verify_sort_preserved: true,
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.connection_id, connection_id);
    assert.equal(outcome.output.status, 'untested');
    assert.equal(outcome.output.edited.label_mode, 'manual');
    assert.deepEqual(f.selected().map(record => record.data.Title),
      label === 'Exclude' ? ['Keep Alpha'] : ['Keep Middle', 'Keep Alpha']);
    assert.equal(outcome.output.edited.label, label);
    assert.equal(outcome.output.edited.comment, 'Updated');
    assert.equal(outcome.output.sort_preserved, true);
    assert.equal(f.filterActive(), true);
    assert.deepEqual(f.filterDisabled(), [true, false]);
    assert.deepEqual(f.filtered().map(record => record.data.Title), expectedVisible);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
  });
}

for (const [description, filtersAfterApply] of [
  ['changed operator', [{ id: 'Other', value: '' }, { id: 'Title', value: 'Keep', operator: 'eq' }]],
  ['changed value', [{ id: 'Other', value: '' }, { id: 'Title', value: 'Unexpected' }]],
  ['missing filter', [{ id: 'Title', value: 'Keep' }]],
  ['duplicate filter semantics', [{ id: 'Other', value: 'Keep' }, { id: 'Title', value: 'Keep' }]],
]) {
  test(`refuses to restore exposure after Apply with ${description}`, async () => {
    const f = dialogFixture({
      cards: [
        { title: 'Hidden', provider: 'sqliteunidacdbconnection', path: ':memory:', memory: true },
        { title: 'Keep Visible' },
      ],
      labelFilters: [{ id: 'Title', value: 'Keep' }, { id: 'Other', value: '', disabled: true }],
      filtersAfterApply,
    });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', label: 'Exclude', finish: 'apply',
    }, false);
    assert.equal(outcome.status, 'AMBIGUOUS');
    assert.equal(outcome.error.code, 'CONNECTION_DIALOG_UNCONFIRMED');
    assert.deepEqual(f.filterDisabled(), filtersAfterApply.map(() => false));
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
    assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 1);
  });
}

test('restores exposure after renaming a hidden card into the filter or moving it in a collapsed group', async () => {
  for (const [labelFilter, groupBy, collapsedGroups, label] of [
    ['Keep', undefined, [], 'Keep Middle'],
    [undefined, 'Group', ['BigQuery'], 'Keep Middle'],
    [undefined, 'Title', ['Hidden', 'Keep Zulu'], 'Keep Zulu'],
    ['Keep', 'Title', ['Hidden', 'Keep Zulu'], 'Keep Middle'],
    ['Keep', undefined, [], 'Exclude'],
  ]) {
    const f = dialogFixture({
      cards: [{ title: 'Hidden' }, { title: 'Keep Alpha' }, { title: 'Keep Zulu' }],
      labelFilter, groupBy, collapsedGroups,
    });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', label,
      finish: 'apply', verify_sort_preserved: true,
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.sort_preserved, true);
    assert.equal(f.entries[0].data.Title, label);
    assert.equal(f.filterActive(), true);
    const expected = ['Keep Alpha', 'Keep Zulu'];
    if (!labelFilter || label.includes(labelFilter)) expected.push(label);
    expected.sort();
    assert.deepEqual(f.filtered().map(record => record.data.Title), expected);
    for (const key of collapsedGroups.filter(key => key !== 'Hidden')) assert.equal(f.collapsed.has(key), true);
  }
});

test('exposure verification detects an unexpected change to the order of unaffected cards', async () => {
  const f = dialogFixture({
    cards: [{ title: 'Hidden' }, { title: 'Keep Alpha' }, { title: 'Keep Zulu' }],
    labelFilter: 'Keep', changeSortOnApply: true,
  });
  const outcome = await f.run('edit_common_fields', {
    connection_id: f.entries[0].data.Data.Guid, open_via: 'button', label: 'Keep Middle', finish: 'apply',
  }, false);
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.error.code, 'CONNECTION_DIALOG_CLEANUP_UNCONFIRMED');
  assert.equal(f.filterActive(), true);
});

test('refuses to confirm Apply when rendered row order still disagrees with the store after readback', async () => {
  const f = dialogFixture({
    cards: [{ title: 'SQLite', provider: 'sqliteunidacdbconnection' }, { title: 'Other' }],
    reversedRender: 'after-apply',
  });
  const outcome = await f.run('edit_common_fields', {
    connection_id: f.entries[0].data.Data.Guid, open_via: 'button', comment: 'Updated',
    finish: 'apply', verify_sort_preserved: true,
  }, false);
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.error.code, 'CONNECTION_DIALOG_CLEANUP_UNCONFIRMED');
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnConfigConnection')).length, 2);
});

test('uses double click and redacts paths, generated labels and credential-shaped comments on discard', async () => {
  const path = 'example' + '/private';
  const f = dialogFixture({ cards: [{ title: 'Connection ' + path, path, comment: 'password: example' }] });
  const outcome = await f.run('edit_common_fields', {
    connection_id: f.entries[0].data.Data.Guid, open_via: 'dblclick', label: 'Temporary', finish: 'discard',
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.initial.label_redacted, true);
  assert.equal(outcome.output.initial.comment_redacted, true);
  assert.equal(outcome.output.edited.label, 'Temporary');
  assert.doesNotMatch(JSON.stringify({ outcome, journal: f.journal }), /example\/private|password: example/);
  assert.equal(f.entries[0].data.Title, 'Connection ' + path);
});

for (const [description, path, title, comment] of [
  ['different case', 'intranet-gw', 'Copy of INTRANET-GW', 'uses INTRANET-GW'],
  ['surrounding spaces', ' intranet-gw ', 'Copy of intranet-gw', 'uses intranet-gw'],
  ['a multiword database name', 'Local DB', 'local db', 'uses LOCAL DB'],
]) {
  test('redacts a connection path from manual wizard fields with ' + description, async () => {
    const f = dialogFixture({ cards: [{ path, title, comment, generated: false }] });
    const outcome = await f.run('edit_common_fields', {
      connection_id: f.entries[0].data.Data.Guid, open_via: 'button', label_mode: 'auto', finish: 'discard',
    });
    assert.equal(outcome.status, 'SUCCEEDED');
    for (const [snapshot, mode] of [[outcome.output.initial, 'manual'], [outcome.output.edited, 'auto']]) {
      assert.equal(snapshot.label_mode, mode);
      assert.equal(snapshot.label_redacted, true);
      assert.equal(snapshot.comment_redacted, true);
      assert.equal(Object.hasOwn(snapshot, 'label'), false);
      assert.equal(Object.hasOwn(snapshot, 'comment'), false);
    }
  });
}

test('fails closed on duplicate labels and remote apply and recovers after an apply failure', async () => {
  const request = { open_via: 'button', target_label: 'BigQuery', finish: 'apply' };
  const duplicate = dialogFixture({ cards: [{}, {}] });
  assert.equal((await duplicate.run('edit_common_fields', request)).status, 'NOT_APPLIED');
  const remote = dialogFixture({ cards: [{ path: 'example' + '/connection' }] });
  assert.equal((await remote.run('edit_common_fields', request)).status, 'NOT_APPLIED');
  const failed = dialogFixture({ cards: [{}], failApply: true });
  const outcome = await failed.run('edit_common_fields', { ...request, comment: 'Draft' });
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(failed.entries[0].data.comment, '');
  await assert.rejects(() => failed.run('edit_common_fields', { ...request, finish: 'discard' }), /pending Dock operation/);
});

test('reports changed sort and restores the original direction before returning to the scenario', async () => {
  const f = dialogFixture({ cards: [{}, { title: 'Second' }], changeSort: true });
  const outcome = await f.run('edit_common_fields', {
    target_label: 'BigQuery', open_via: 'button', finish: 'discard', verify_sort_preserved: true,
  });
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.equal(outcome.error.code, 'CONNECTION_DIALOG_SORT_CHANGED');
  assert.equal(f.order(), 'ASC');
});
