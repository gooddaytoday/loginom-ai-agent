import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const connectionId = '10101010-1010-1010-1010-101010101010';
const address = 'Driver={Fixture};Extra=synthetic-address-marker';
const icon = 'bg-vendor-icon-odbcunidacdbconnection';
const prefix = 'MF;TF-1';

function fixture(options = {}) {
  const f = createStudioFixture(options);
  const { globals, document, workflow, pkg, controller, components } = f;
  const scenario = controller.FController;
  f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path =
    [{ label: 'Module' }, { label: 'Сценарий' }];
  const connections = {};
  const module = { FWorkflowNode: workflow, FConnectionsNode: connections, ParentNode: pkg };
  workflow.ParentNode = module;
  pkg.FSubNodes = { FItems: [module] };
  const makeQuery = node => {
    const query = node.querySelectorAll.bind(node);
    node.querySelectorAll = css => {
      const match = /^\[data-tid([*^$])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = { '*': 'includes', '^': 'startsWith', '$': 'endsWith' }[match[1]];
      return query('[data-tid]').filter(el => el.getAttribute('data-tid')[method](match[2]));
    };
  };
  makeQuery(document);

  connections.ParentNode = module;
  const record = { data: {
    Data: { Guid: connectionId, Visibility: 0 }, Group: 'ODBC', IconCls: icon, GeneratedTitle: true,
    Title: address, ConnectionPath: address, ConnectionConfig: { secret: 'synthetic-config-marker' },
    ConnectionStatus: 0, Deletable: true,
  } };
  const root = f.addElement(document.body, 'div', { tid: prefix + ';ConnectionsViewWizard' });
  const moduleRoot = f.addElement(document.body, 'div', { tid: 'module' });
  const setView = (node, view) => {
    controller.Node.data.node = node;
    controller.FController = view;
  };
  class ConnectionsViewWizard {}
  const list = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: root } }, Store: f.makeStore([record]),
  });
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  makeQuery(moduleRoot);
  makeQuery(root);
  list.Store.getRange = () => [record];
  const gestures = new Map(), journal = [], inputs = new Map(), presses = new Map();
  globals.bg.ext = { GetSelectedGridRecords: () => list.selected, GetStoreSource: store => store };
  let tick = Date.now(), opId = 0;
  const control = (parent, tid, caption, dispatch, ext = {}) => {
    const element = f.addElement(parent, 'div', { tid, text: caption, ext });
    gestures.set(element.id, dispatch);
    return element;
  };
  control(document.body, prefix + ';cnrNaviMode;b.s_fixture', 'Module', () => setView(module, moduleView),
    { _node: { data: { node: module } } });
  const tile = (index, caption, node, view) => control(moduleRoot, prefix + ';Module;ListView;headercontainer;title_' + index,
    caption, () => setView(node, view));
  tile(0, 'Подключения', connections, list);
  tile(1, 'Сценарий', workflow, scenario);
  const row = control(root, prefix + ';ConnectionsViewWizard;cntTile;ListView;row', '', () => { list.selected = [record]; });
  list.ListView = { getNode: () => row, getRecord: el => el === row ? record : null };
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const page = {
    async evaluateHandle(code) {
      const value = runInNewContext(code, globals);
      return { evaluate: (fn, arg) => fn(value, arg), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const id = selector.slice(1).replace(/:visible$/, '');
      const click = async ({ trial }) => {
        assert.ok(gestures.has(id), 'unexpected gesture selector');
        if (!trial) gestures.get(id)();
      };
      return { click, dblclick: click, fill: async value => inputs.get(id)(value), press: async key => presses.get(id)?.(key) };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: entry => journal.push(entry),
  });
  return { ...f, scenario, list, root, record, gestures, control, setView, connections, journal,
    inputs, presses, tick: () => tick, run(action, args = {}, tool = 'dock_connection_odbc_read') {
      const op = findStudioOp(tool);
      assert.ok(op, 'ODBC tool is registered');
      return runtime.runStudioOp(op, {
        operation_id: 'odbc-fixture-' + ++opId, document_id: 'doc-1', workflow_id: 'wf-1', action, ...args,
      });
    },
  };
}

test('lists ODBC by native identity without disclosing automatic labels, addresses or configurations', async () => {
  assert.ok(findStudioOp('dock_connection_odbc_read'), 'ODBC read tool is registered');
  const f = fixture({ readOnly: true });
  const outcome = await f.run('list');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.connections, [{
    connection_id: connectionId, status: 'untested', active: false, generated_title: true, label_redacted: true,
  }]);
  assert.equal(outcome.effect_possible, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /synthetic-(address|config)-marker/);
});

function mountWizard(f, { warnOnEmpty = false, dsns, ignoreApply = false } = {}) {
  const { document, control, list, record, setView, connections, root, components } = f;
  const wizardTid = prefix + ';WizardModelConnectionForm', fieldTid = wizardTid + ';DBConnectionWizard;';
  const counts = { done: 0, closed: 0, readsBeforeLoad: 0, opened: 0 };
  let saved = { busy: 0, connection: 20, address };

  control(root, prefix + ';ConnectionsViewWizard;tbrActions;btnConfigConnection', 'Настроить', () => {
    ++counts.opened;
    if (record.data.ConnectionStatus === 1) record.data.ConnectionStatus = 2;
    const draft = { ...saved };
    const wizard = f.addElement(document.body, 'div', { tid: wizardTid });
    const data = record.data.Data;
    setView({ ParentNode: { ParentNode: connections, FConnectionNode: data, Guid: data.Guid } },
      { FModelNode: data, FView: { el: { dom: wizard } } });
    const ready = f.tick() + 160;
    const field = (name, value, edit) => {
      const element = f.addElement(wizard, 'div', { tid: fieldTid + name, ext: {
      getValue() {
        if (f.tick() >= ready) return typeof value === 'function' ? value() : value;
        if (name !== 'pedBusyTimeout;ValueControl') ++counts.readsBeforeLoad;
        return '';
      },
      getRawValue: () => name === 'pedBusyTimeout;ValueControl' && f.tick() < ready ? '' : String(value),
      } });
      if (edit) {
        components.get(element.id).inputEl = { dom: element };
        f.inputs.set(element.id, edit);
      }
      return element;
    };
    const ped = (name, value, edit) => field('ped' + name + ';ValueControl', value, edit);
    ped('BusyTimeout', () => draft.busy);
    ped('ConnectionTimeout', () => draft.connection, value => { draft.connection = Number(value); });
    const path = ped('DatabasePath', () => draft.address, value => { draft.address = value; });
    if (dsns) {
      const field = components.get(path.id);
      const pickerTid = fieldTid + 'pedDatabasePath;ValueControl';
      let picker;
      field.getPicker = () => picker;
      control(path, pickerTid + ';trg_picker', '', () => {
        const bound = f.addElement(document.body, 'div', { tid: pickerTid + ';boundlist' });
        picker = { el: { dom: bound }, getStore: () => f.makeStore(dsns) };
        field.isExpanded = true;
      });
      f.presses.set(path.id, key => {
        if (key !== 'Escape') return;
        picker.el.dom.remove();
        field.isExpanded = false;
      });
    }
    ped('Login', 'synthetic-login-marker');
    ped('LoginPrompt', true);
    ped('SystemTables', false);
    ped('QuotedObjectNames', true);
    ped('ClearPoolOnDeactivate', false);
    ped('SingleConnectionMode', false);
    ped('WithoutClient', false);
    const password = ped('Password', 'synthetic-password-marker');
    components.get(password.id).getValue = () => { assert.fail('password was read'); };
    components.get(password.id).disabled = true;
    field('cbxConnectionTitleMode', true);
    field('fldLabel', () => draft.address);
    field('fldDescription', 'synthetic-comment-marker');
    const done = control(wizard, wizardTid + ';btnDone', 'Готово', () => {
      ++counts.done;
      if (warnOnEmpty && draft.address === '' && counts.done === 1) {
        done.textContent = 'Всё равно продолжить';
        f.addElement(wizard, 'div', { tid: wizardTid + ';btnError',
          ext: { tooltip: 'Не указана строка подключения' } });
        return;
      }
      if (!ignoreApply) {
        saved = { ...draft };
        record.data.ConnectionPath = draft.address;
        record.data.Title = draft.address;
      }
      wizard.remove();
      setView(connections, list);
    });
    control(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      const { dialog, yesButton, mask } = f.showCloseConfirm(wizard);
      f.gestures.set(yesButton.id, () => {
        ++counts.closed;
        dialog.remove();
        mask?.remove();
        wizard.remove();
        setView(connections, list);
      });
    });
  });
  return counts;
}

test('reads a loaded wizard, keeps its sensitive fields inside Studio and closes without applying', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  const result = await f.run('read', { connection_id: connectionId });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.busy_timeout, 0);
  assert.equal(result.output.settings.connection_string_set, true);
  assert.equal(result.output.settings.login_prompt_editable, true);
  assert.equal(result.output.settings.password_editable, false);
  assert.equal(counts.done, 0);
  assert.equal(counts.closed, 1);
  assert.equal(counts.readsBeforeLoad, 0);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|login|comment|password)-marker/);
});

test('applies a partial update once and verifies the persisted address inside the reopened wizard', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  const next = 'Driver={Fixture};Database=synthetic-new-marker';
  const outcome = await f.run('update', {
    connection_id: connectionId, settings: { connection_string: next, connection_timeout: 0 },
  }, 'dock_connection_odbc');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.settings.connection_timeout, 0);
  assert.equal(outcome.output.settings.busy_timeout, 0);
  assert.equal(f.record.data.ConnectionPath, next);
  assert.deepEqual(counts, { done: 1, closed: 1, readsBeforeLoad: 0, opened: 2 });
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /synthetic-(address|new|login|comment|password)-marker/);
});

test('cancels a sensitive edit and checks the original settings after reopening', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  const outcome = await f.run('cancel', {
    connection_id: connectionId,
    settings: { connection_string: 'Fixture-Cancelled-Sample', connection_timeout: 7 },
  }, 'dock_connection_odbc');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.settings.connection_timeout, 20);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.deepEqual(counts, { done: 0, closed: 2, readsBeforeLoad: 0, opened: 2 });
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /Fixture-Cancelled-Sample|synthetic-address-marker/);
});

test('creates only the ODBC vendor row and verifies its applied settings', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  f.list.Store = f.makeStore([]);
  const vendorTid = prefix + ';ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>ODBC;TreeText';
  let inserted = 0;
  const vendor = f.control(f.root, vendorTid, 'ODBC', () => { ++inserted; f.list.Store = f.makeStore([f.record]); });
  vendor.classList.add(icon);
  const outcome = await f.run('create', {
    settings: { connection_string: 'Fixture-DSN', connection_timeout: 7 },
  }, 'dock_connection_odbc');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.card.connection_id, connectionId);
  assert.equal(f.record.data.ConnectionPath, 'Fixture-DSN');
  assert.equal(inserted, 1);
  assert.equal(counts.done, 1);
  assert.equal(f.controller.Node.data.node, f.workflow);
});

test('returns a fixed driver failure category without leaking the diagnostic or changing the card configuration', async () => {
  const f = fixture();
  let launched = 0;
  f.control(f.root, prefix + ';ConnectionsViewWizard;tbrActions;btnTestConnection', 'Тестировать', () => {
    ++launched;
    const dialog = f.showErrorDialog("Can't open lib 'synthetic-driver-marker' : file not found");
    const box = f.components.get(dialog.id);
    box.cfg = { title: 'Loginom 7.4.2' };
    f.globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: box } } };
    f.control(dialog, 'msgbox;tlb;ok', 'OK', () => { dialog.remove(); });
    f.record.data.ConnectionStatus = 3;
  });
  const result = await f.run('test', { connection_id: connectionId, scope: 'list' }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_passed, false);
  assert.equal(result.output.test_category, 'driver_library_unavailable');
  assert.equal(result.output.card.status, 'error');
  assert.equal(launched, 1);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|driver)-marker/);
});

test('refuses to delete an active ODBC card before selection, even with a delete confirmation', async () => {
  const f = fixture();
  f.record.data.ConnectionStatus = 1;
  let deleteClicks = 0;
  f.control(f.root, prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', 'Удалить', () => { ++deleteClicks; });
  const result = await f.run('delete', { connection_id: connectionId, confirm_delete: true }, 'dock_connection_odbc');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ODBC_ACTIVE_CARD');
  assert.equal(result.effect_possible, false);
  assert.equal(deleteClicks, 0);
  assert.equal(f.record.data.ConnectionStatus, 1);
  assert.equal(f.list.selected, undefined);
});

test('uses the existing consumer proof to refuse deleting a card with a scenario consumer', async () => {
  const f = fixture();
  f.scenario.FDiagram = { FNodes: { FCollection: [{
    FGuid: '20202020-2020-2020-2020-202020202020',
    data: { SourceNode: f.record.data.Data },
  }] } };
  const result = await f.run('delete', { connection_id: connectionId, confirm_delete: true }, 'dock_connection_odbc');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ODBC_HAS_CONSUMERS');
  assert.equal(result.effect_possible, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.equal(f.list.Store.getCount(), 1);
  assert.equal(f.list.selected, undefined);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|config)-marker/);
});

test('rejects inline credentials before browser dispatch and redacts a browser exception after a valid edit', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  await assert.rejects(f.run('update', {
    connection_id: connectionId, settings: { connection_string: 'Driver={Fixture};PWD=synthetic-secret-marker' },
  }, 'dock_connection_odbc'), error => /without embedded credentials/.test(error.message) &&
    !error.message.includes('synthetic-secret-marker'));
  assert.equal(counts.opened, 0);
  assert.deepEqual(f.journal, []);

  f.inputs.set = function (id, fill) {
    return Map.prototype.set.call(this, id, value => {
      if (value === 'Fixture-DSN') throw Error('driver echoed synthetic-secret-marker');
      fill(value);
    });
  };
  const result = await f.run('update', {
    connection_id: connectionId, settings: { connection_string: 'Fixture-DSN' },
  }, 'dock_connection_odbc');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ODBC_DRAFT_UNVERIFIED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(counts.done, 0);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|secret)-marker|Fixture-DSN/);
});

test('updates an active card only after explicit consent to deactivate it', async () => {
  const f = fixture();
  const counts = mountWizard(f);
  f.record.data.ConnectionStatus = 1;
  const result = await f.run('update', {
    connection_id: connectionId, allow_deactivate: true, settings: { connection_timeout: 7 },
  }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.deactivated_for_edit, true);
  assert.equal(result.output.card.active, false);
  assert.equal(counts.done, 1);
});

test('confirms an explicitly empty path only after Studio shows its dedicated warning', async () => {
  const f = fixture();
  const counts = mountWizard(f, { warnOnEmpty: true });
  const result = await f.run('update', {
    connection_id: connectionId, allow_empty_path: true, settings: { connection_string: '' },
  }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.connection_string_set, false);
  assert.equal(f.record.data.ConnectionPath, '');
  assert.equal(counts.done, 2);
});

test('counts an empty DSN picker and closes it without changing the address', async () => {
  const f = fixture();
  const counts = mountWizard(f, { dsns: [] });
  const result = await f.run('read', { connection_id: connectionId, include_dsn_count: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.dsn_count, 0);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.equal(counts.done, 0);
  assert.equal(counts.closed, 1);
});

test('inspects only ODBC references and omits labels copied from a protected source', async () => {
  const f = fixture();
  const odbcNode = '30303030-3030-3030-3030-303030303030';
  const foreignNode = '40404040-4040-4040-4040-404040404040';
  const engine = { ReferencedNode: f.record.data.Data };
  const makeNode = (FGuid, FIconCls) => ({
    FGuid, FIconCls, data: { Component: { Engine: engine }, Title: address },
  });
  f.scenario.FDiagram = {
    FNodes: { FCollection: [makeNode(odbcNode, icon), makeNode(foreignNode, 'bg-vendor-icon-other')] },
    FLinks: { FCollection: [] },
  };
  f.globals.bg.IBGModelConnectionReferenceComponent = {};
  f.globals.safeCast = component => component;
  const leaf = { data: { modelNode: f.record.data.Data, Title: address }, isLeaf: () => true };
  const moduleGroup = {
    data: { Title: 'Текущий модуль' }, isLeaf: () => false,
    cascadeBy: callback => { callback(moduleGroup); callback(leaf); },
  };
  const root = { childNodes: [moduleGroup], cascadeBy: moduleGroup.cascadeBy };
  const tree = f.addElement(f.document.body, 'div', { tid: prefix + ';ModelForm;pnlConnections' });
  f.scenario.Items = {
    pnlConnections: { el: { dom: tree }, getStore: () => ({ getRoot: () => root }) },
    pnlVendorsAccordeon: { collapsed: false }, pnlConnectionsContainer: { collapsed: false },
  };
  const result = await f.run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.references, [{
    node_id: odbcNode, connection_id: connectionId, broken: false, consumer_count: 0,
  }]);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|config)-marker/);
});

test('cancels the owned login prompt over the Studio mask without reading its credentials', async () => {
  const f = fixture();
  const P = 'DBLoginPromptForm';
  let cancelled = 0;
  f.control(f.root, prefix + ';ConnectionsViewWizard;tbrActions;btnTestConnection', 'Тестировать', () => {
    f.root.classList.add('bg-mask-message');
    const prompt = f.addElement(f.document.body, 'div', {
      tid: P, className: 'x-window', ext: { $className: 'bg.app.view.DBLoginPromptForm' },
    });
    const tags = { edtDatabasePath: address, edtDatabaseTag: address };
    for (const [name, value] of Object.entries(tags)) {
      f.addElement(prompt, 'div', { tid: P + ';' + name, ext: { readOnly: true, getValue: () => value } });
    }
    f.addElement(prompt, 'div', { tid: P + ';edtPassword', ext: {
      getValue: () => { assert.fail('credential read from prompt'); },
    } });
    f.control(prompt, P + ';btnCancel', 'Отмена', () => {
      ++cancelled;
      prompt.remove();
      f.root.classList.remove('bg-mask-message');
      const dialog = f.showErrorDialog('Подключение прервано: synthetic-prompt-marker');
      const box = f.components.get(dialog.id);
      box.cfg = { title: 'Loginom 7.4.2' };
      f.globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: box } } };
      f.control(dialog, 'msgbox;tlb;ok', 'OK', () => { dialog.remove(); });
      f.record.data.ConnectionStatus = 3;
    });
  });
  const result = await f.run('test', { connection_id: connectionId, scope: 'list' }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_category, 'prompt_required');
  assert.equal(result.output.test_passed, false);
  assert.equal(cancelled, 1);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|prompt)-marker/);
});

test('accepts a complete local collection and refuses a list with hidden rows', async () => {
  const local = fixture();
  local.list.Store = local.makeStore([local.record], { loaded: false });
  const source = { getRange: () => [local.record], getCount: () => 1 };
  local.globals.bg.ext.GetStoreSource = () => source;
  const listed = await local.run('list');
  assert.equal(listed.status, 'SUCCEEDED', JSON.stringify(listed));
  assert.equal(listed.output.connections.length, 1);

  const filtered = fixture();
  filtered.list.Store = filtered.makeStore([filtered.record], { visibleRows: [], filtered: true });
  const result = await filtered.run('list');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ODBC_INVENTORY_UNVERIFIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(filtered.controller.Node.data.node, filtered.workflow);
});

test('keeps an unverified Done ambiguous after closing the readback wizard without repeating the gesture', async () => {
  const f = fixture();
  const counts = mountWizard(f, { ignoreApply: true });
  const result = await f.run('update', {
    connection_id: connectionId, settings: { connection_timeout: 7 },
  }, 'dock_connection_odbc');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(counts.done, 1);
  assert.equal(counts.opened, 2);
  assert.equal(counts.closed, 1);
  assert.equal(f.controller.Node.data.node, f.workflow);
});
