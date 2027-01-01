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
      if (css.startsWith('#')) return query('[id]').filter(el => el.id === css.slice(1));
      const match = /^\[data-tid([*^$])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const method = { '*': 'includes', '^': 'startsWith', '$': 'endsWith' }[match[1]];
      return query('[data-tid]').filter(el => el.getAttribute('data-tid')[method](match[2]));
    };
    node.querySelector = css => node.querySelectorAll(css)[0] ?? null;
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
  class ListViewForm { FView = { el: { dom: moduleRoot } }; }
  const moduleView = new ListViewForm();
  makeQuery(moduleRoot);
  makeQuery(root);
  list.Store.getRange = () => [record];
  const gestures = new Map(), journal = [], inputs = new Map(), presses = new Map(), dispatched = [];
  const obscured = new Set();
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
  const invoke = runInNewContext('(fn, value, arg) => eval("(" + fn + ")")(value, arg)', globals);
  const dispatch = id => {
    const element = document.querySelector('#' + id);
    dispatched.push(element.getAttribute('data-tid'));
    gestures.get(id)();
  };
  const page = {
    async evaluate(code) { return runInNewContext(code, globals); },
    async evaluateHandle(code) {
      const value = await runInNewContext(code, globals);
      return { evaluate: (fn, arg) => invoke(fn.toString(), value, arg), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    mouse: { async click(x, y, { button }) {
      assert.equal(button, 'right');
      dispatch(document.elementFromPoint(x, y).id);
    } },
    locator(selector) {
      const [parent, child] = selector.replace(/:visible$/, '').split(' ');
      const id = child ? makeChildId(parent, child) : parent.slice(1);
      const click = async ({ trial }) => {
        assert.ok(gestures.has(id), 'unexpected gesture selector');
        if (obscured.has(id)) throw Error('checkbox display intercepts the pointer');
        if (!trial) dispatch(id);
      };
      return { click, dblclick: click, fill: async value => inputs.get(id)(value), press: async key => presses.get(id)?.(key) };
    },
  };
  function makeChildId(parent, child) {
    assert.equal(child, '[data-tid$=";TreeCheckbox"]');
    return document.querySelector(parent).querySelectorAll('[data-tid]')
      .find(element => element.getAttribute('data-tid').endsWith(';TreeCheckbox'))?.id;
  }
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() }, now: () => tick,
    execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: entry => journal.push(entry),
  });
  return { ...f, scenario, list, root, record, gestures, control, setView, connections, journal,
    inputs, presses, obscured, dispatched, tick: () => tick, run(action, args = {}, tool = 'dock_connection_odbc_read') {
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

function mountWizard(f, { warnOnEmpty = false, dsns, ignoreApply = false, lockLoginPrompt = false,
  quoteDisplay, onDiscard, afterDone } = {}) {
  const { document, control, list, record, setView, connections, root, components } = f;
  const wizardTid = prefix + ';WizardModelConnectionForm', fieldTid = wizardTid + ';DBConnectionWizard;';
  const counts = { done: 0, closed: 0, readsBeforeLoad: 0, opened: 0, checkboxClicks: [] };
  let saved = {
    busy: 0, connection: 20, address: record.data.ConnectionPath,
    auto: record.data.GeneratedTitle, title: record.data.Title,
    systemTables: false, quoteNames: true,
  };

  control(root, prefix + ';ConnectionsViewWizard;tbrActions;btnConfigConnection', 'Настроить', () => {
    ++counts.opened;
    if (record.data.ConnectionStatus === 1) record.data.ConnectionStatus = 2;
    const draft = { ...saved };
    const wizard = f.addElement(document.body, 'div', { tid: wizardTid });
    const data = record.data.Data;
    const owner = { ParentNode: connections, FConnectionNode: data, Guid: data.Guid };
    setView({ ParentNode: owner },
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
    const loginPrompt = ped('LoginPrompt', true);
    components.get(loginPrompt.id).disabled = lockLoginPrompt;
    const checkbox = (name, key) => {
      const host = ped(name, () => draft[key]);
      const toggle = () => {
        counts.checkboxClicks.push(key);
        draft[key] = !draft[key];
      };
      const input = control(host, null, '', toggle);
      const display = control(host, null, '', toggle);
      f.obscured.add(input.id);
      const component = components.get(host.id);
      component.inputEl = { dom: input };
      component.displayEl = { dom: display };
      return component;
    };
    const systemTables = checkbox('SystemTables', 'systemTables');
    const quoteNames = checkbox('QuotedObjectNames', 'quoteNames');
    if (quoteDisplay === 'disabled') quoteNames.displayEl.dom.disabled = true;
    if (quoteDisplay === 'hidden') quoteNames.displayEl.dom.style.visibility = 'hidden';
    if (quoteDisplay === 'foreign') quoteNames.displayEl = systemTables.displayEl;
    ped('ClearPoolOnDeactivate', false);
    ped('SingleConnectionMode', false);
    ped('WithoutClient', false);
    const password = ped('Password', 'synthetic-password-marker');
    components.get(password.id).getValue = () => { assert.fail('password was read'); };
    components.get(password.id).disabled = true;
    const mode = field('cbxConnectionTitleMode', () => draft.auto);
    const modeTid = fieldTid + 'cbxConnectionTitleMode';
    let modePicker;
    components.get(mode.id).getPicker = () => modePicker;
    control(mode, modeTid + ';trg_picker', '', () => {
      const bound = f.addElement(document.body, 'div', { tid: modeTid + ';boundlist' });
      modePicker = { el: { dom: bound } };
      for (const [auto, caption] of [[true, 'Автоматическая метка'], [false, 'Пользовательская метка']]) {
        const choice = control(bound, null, caption, () => {
          if (draft.auto && !auto) draft.title = draft.address;
          draft.auto = auto;
          bound.remove();
        });
        choice.classList.add('x-boundlist-item');
      }
    });
    field('fldLabel', () => draft.auto ? draft.address : draft.title, value => {
      draft.auto = false;
      draft.title = value;
    });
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
        record.data.GeneratedTitle = draft.auto;
        record.data.Title = draft.auto ? draft.address : draft.title;
      }
      wizard.remove();
      if (afterDone) afterDone(owner, () => setView(connections, list));
      else setView(connections, list);
    });
    control(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      const { dialog, yesButton, mask } = f.showCloseConfirm(wizard);
      f.gestures.set(yesButton.id, () => {
        ++counts.closed;
        onDiscard?.(draft);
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
  assert.deepEqual(counts, { done: 1, closed: 1, readsBeforeLoad: 0, opened: 2, checkboxClicks: [] });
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
  assert.deepEqual(counts, { done: 0, closed: 2, readsBeforeLoad: 0, opened: 2, checkboxClicks: [] });
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /Fixture-Cancelled-Sample|synthetic-address-marker/);
});

function mountAsyncDone(f, onTransition) {
  return mountWizard(f, {
    afterDone(owner, showList) {
      const started = f.tick();
      const mask = f.addElement(f.document.body, 'div', { className: 'x-mask' });
      let revealed;
      Object.defineProperty(mask.style, 'visibility', {
        get: () => revealed !== undefined && f.tick() > revealed ? 'hidden' : 'visible',
      });
      Object.defineProperty(owner, 'Guid', {
        get() {
          if (f.tick() === started) return connectionId;
          // The first poll sees a masked transition. The list takes over while the next GUID read is pending.
          return Promise.resolve().then(() => {
            showList();
            revealed = f.tick();
            onTransition?.();
            return connectionId;
          });
        },
      });
    },
  });
}

function mountInsert(f) {
  f.list.Store = f.makeStore([]);
  const vendorTid = prefix + ';ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>ODBC;TreeText';
  let inserted = 0;
  const vendor = f.control(f.root, vendorTid, 'ODBC', () => { ++inserted; f.list.Store = f.makeStore([f.record]); });
  vendor.classList.add(icon);
  return () => inserted;
}

test('creates an ODBC card across a masked Done transition and returns after readback', async () => {
  const f = fixture();
  const counts = mountAsyncDone(f);
  const insertCount = mountInsert(f);
  let saves = 0;
  for (const name of ['btnSavePackage', 'btnSaveAsPackage']) {
    f.control(f.document.body, 'MF;cntMain;tlbMainToolbar;' + name, '', () => { ++saves; });
  }
  const initial = await f.run('list');
  assert.equal(initial.status, 'SUCCEEDED');
  assert.deepEqual(initial.output.connections, []);
  assert.equal(f.controller.Node.data.node, f.workflow);
  const outcome = await f.run('create', {
    settings: { connection_string: 'Fixture-DSN', connection_timeout: 7, system_tables: true, quote_names: false },
  }, 'dock_connection_odbc');
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
  assert.equal(outcome.output.card.connection_id, connectionId);
  assert.equal(outcome.output.settings.connection_timeout, 7);
  assert.equal(outcome.output.settings.system_tables, true);
  assert.equal(outcome.output.settings.quote_names, false);
  assert.equal(f.record.data.ConnectionPath, 'Fixture-DSN');
  assert.equal(insertCount(), 1);
  assert.equal(counts.done, 1);
  assert.equal(counts.opened, 2);
  assert.equal(counts.closed, 1);
  assert.equal(saves, 0);
  assert.deepEqual(counts.checkboxClicks, ['systemTables', 'quoteNames']);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.equal(f.controller.FController, f.scenario);
  assert.equal(outcome.cleanup_complete, true);
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /Fixture-DSN|synthetic-(login|comment|password)-marker/);
});

for (const [binding, loseBinding] of [
  ['active tab', f => { f.main.Items.Workspace.getActiveTab = () => null; }],
  ['native session', f => { f.main.FMapTree.FServerConnection.Session = {}; }],
]) {
  test('stops without another gesture when the Done transition loses the ' + binding, async () => {
    const f = fixture();
    const insertCount = mountInsert(f);
    let transitionTick, gesturesAtTransition;
    const counts = mountAsyncDone(f, () => {
      transitionTick = f.tick();
      gesturesAtTransition = f.dispatched.length;
      loseBinding(f);
    });

    const outcome = await f.run('create', {
      settings: { connection_timeout: 7 },
    }, 'dock_connection_odbc');

    assert.equal(outcome.status, 'AMBIGUOUS');
    assert.equal(outcome.error.code, 'ODBC_UNCONFIRMED');
    assert.equal(outcome.effect_possible, true);
    assert.equal(outcome.cleanup_complete, false);
    assert.equal(outcome.output?.card, undefined);
    assert.equal(f.tick(), transitionTick);
    assert.equal(f.dispatched.length, gesturesAtTransition);
    assert.equal(insertCount(), 1);
    assert.equal(counts.done, 1);
    assert.equal(counts.opened, 1);
    assert.equal(counts.closed, 0);
    assert.equal(f.controller.Node.data.node, f.connections);
  });
}

for (const quoteDisplay of ['disabled', 'hidden', 'foreign']) {
  test('discards the partial ODBC draft when the next checkbox display is ' + quoteDisplay, async () => {
    const f = fixture();
    let discarded;
    const counts = mountWizard(f, {
      quoteDisplay,
      onDiscard(draft) { discarded ??= [draft.systemTables, draft.quoteNames]; },
    });
    const result = await f.run('update', {
      connection_id: connectionId,
      settings: { system_tables: true, quote_names: false },
    }, 'dock_connection_odbc');

    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'ODBC_DRAFT_UNVERIFIED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(counts.checkboxClicks, ['systemTables']);
    assert.deepEqual(discarded, [true, true]);
    assert.equal(counts.done, 0);
    assert.equal(counts.closed, 1);
    assert.equal(f.controller.Node.data.node, f.workflow);
    assert.equal(f.controller.FController, f.scenario);

    const readback = await f.run('read', { connection_id: connectionId });
    assert.equal(readback.status, 'SUCCEEDED', JSON.stringify(readback));
    assert.equal(readback.output.card.connection_id, connectionId);
    assert.equal(readback.output.settings.system_tables, false);
    assert.equal(readback.output.settings.quote_names, true);
    assert.doesNotMatch(JSON.stringify([result, readback, f.journal]), /synthetic-(address|login|comment|password)-marker/);
  });
}

function mountFailingListTest(f) {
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
  return () => launched;
}

test('returns a fixed driver failure category without leaking the diagnostic or changing the card configuration', async () => {
  const f = fixture();
  const launched = mountFailingListTest(f);
  const result = await f.run('test', { connection_id: connectionId, scope: 'list' }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.test_passed, false);
  assert.equal(result.output.test_category, 'driver_library_unavailable');
  assert.equal(result.output.card.status, 'error');
  assert.equal(launched(), 1);
  assert.equal(f.record.data.ConnectionPath, address);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|driver)-marker/);
});

for (const [discard, status, code] of [
  ['resets the test status', 'FAILED', 'ODBC_FIELD_LOCKED'],
  ['preserves the test status', 'NOT_APPLIED', 'ODBC_FIELD_LOCKED'],
  ['leaves the list unverifiable', 'AMBIGUOUS', 'ODBC_UNCONFIRMED'],
]) {
  test('reports the effect of a locked ODBC edit when discard ' + discard, async () => {
    const f = fixture();
    mountFailingListTest(f);
    const tested = await f.run('test', { connection_id: connectionId, scope: 'list' }, 'dock_connection_odbc');
    assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
    assert.equal(tested.output.card.status, 'error');

    const nextDsn = 'Fixture-Discarded-DSN';
    const counts = mountWizard(f, {
      lockLoginPrompt: true,
      onDiscard(draft) {
        assert.equal(draft.address, nextDsn);
        if (status === 'FAILED') f.record.data.ConnectionStatus = 0;
        if (status === 'AMBIGUOUS') f.list.Store = f.makeStore([f.record], { buffered: true });
      },
    });
    const result = await f.run('update', {
      connection_id: connectionId, settings: { connection_string: nextDsn, login_prompt: false },
    }, 'dock_connection_odbc');
    assert.equal(f.record.data.ConnectionStatus, status === 'FAILED' ? 0 : 3);
    assert.equal(f.record.data.ConnectionPath, address);
    assert.equal(counts.done, 0);
    assert.equal(counts.closed, 1);
    assert.equal(f.controller.Node.data.node, f.workflow);
    assert.equal(result.status, status, JSON.stringify(result));
    assert.equal(result.error.code, code);
    if (status === 'AMBIGUOUS') assert.match(result.error.message, /field was locked.*Inspect the original operation_id/);
    assert.equal(result.effect_possible, status !== 'NOT_APPLIED');
    assert.equal(result.cleanup_complete, true);
    assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|driver)-marker|Fixture-Discarded-DSN/);
  });
}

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

test('makes an unchanged automatic DSN label custom and keeps it after an address change', async () => {
  const f = fixture();
  const dsn = 'Fixture-Original-DSN';
  f.record.data.Title = f.record.data.ConnectionPath = dsn;
  const counts = mountWizard(f);
  const update = settings => f.run('update', { connection_id: connectionId, settings }, 'dock_connection_odbc');

  await assert.rejects(update({ title: dsn, label_mode: 'auto' }), /nonblank custom title/);
  assert.equal(counts.opened, 0);

  const labelled = await update({ title: dsn });
  assert.equal(labelled.status, 'SUCCEEDED', JSON.stringify(labelled));
  assert.equal(labelled.output.settings.label_mode, 'custom');
  assert.equal(labelled.output.card.generated_title, false);
  assert.equal(f.record.data.Title, dsn);

  const moved = await update({ connection_string: 'Fixture-Next-DSN' });
  assert.equal(moved.status, 'SUCCEEDED', JSON.stringify(moved));
  assert.equal(moved.output.settings.label_mode, 'custom');
  assert.equal(f.record.data.Title, dsn);
  assert.equal(f.record.data.ConnectionPath, 'Fixture-Next-DSN');
  assert.equal(counts.done, 2);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.doesNotMatch(JSON.stringify([labelled, moved, f.journal]), /Fixture-(Original|Next)-DSN/);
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

function mountReferenceScenario(f, { reopened = false, dataLink = false, orderLink = false } = {}) {
  const { scenario, document, globals, record, components, control, list, setView, workflow } = f;
  const canvas = f.addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  canvas.rect = { x: 200, y: 200, width: 400, height: 300 };
  const shapes = new Map();
  const engine = { ReferencedNode: record.data.Data };
  const makeNode = (FGuid, FIconCls, Component) => {
    const node = {
      FGuid, FIconCls, FCell: {}, FPorts: [{ FCollection: [] }, { FCollection: [] }],
      data: { Component, Title: address },
      GetData() { return this.data; },
    };
    return node;
  };
  const reference = makeNode('30303030-3030-3030-3030-303030303030', icon, { Engine: engine });
  const foreign = makeNode('40404040-4040-4040-4040-404040404040', 'bg-vendor-icon-other', { Engine: engine });
  const nodes = [reference, foreign], links = [];
  const addPort = (node, FType, name, FSubType = 6) => {
    const port = { parent: node, FType, FSubType, FCell: { parent: node.FCell } };
    node.FPorts[FType].FCollection.push(port);
    shapes.set(port.FCell, f.addElement(canvas, 'div', { tid: prefix + ';Graph;' + node.FGuid + ';' + name }));
    return port;
  };
  const addLink = (FGuid, source, target) => {
    links.push({ FGuid, FSourcePort: source, FTargetPort: target,
      FCell: { source: source.FCell, target: target.FCell } });
  };
  if (reopened) {
    const consumer = makeNode('50505050-5050-5050-5050-505050505050', 'bg-vendor-icon-dbimport', {});
    nodes.push(consumer);
    const source = addPort(reference, 1, 'Output_Connection-0');
    const target = addPort(consumer, 0, 'Input_Connection-0');
    addLink('60606060-6060-6060-6060-606060606060', source, target);
    if (dataLink || orderLink) {
      const exporter = makeNode('70707070-7070-7070-7070-707070707070', 'bg-vendor-icon-dbexport', {});
      nodes.push(exporter);
      if (dataLink) {
        addPort(exporter, 0, 'Input_Connection-0').FPortIndex = 0;
        const dataSource = addPort(consumer, 1, 'Output_Data-0', 1);
        const dataTarget = addPort(exporter, 0, 'Input_Data-1', 1);
        dataSource.FPortIndex = 0;
        dataTarget.FPortIndex = 1;
        addLink('80808080-8080-8080-8080-808080808080', dataSource, dataTarget);
      }
      if (orderLink) {
        const orderSource = addPort(consumer, 1, 'Output_Order', 9);
        const orderTarget = addPort(exporter, 0, 'Input_Order', 9);
        consumer.FOrderOutputPort = consumer.FPorts[1].FCollection.pop();
        exporter.FOrderInputPort = exporter.FPorts[0].FCollection.pop();
        addLink('90909090-9090-9090-9090-909090909090', orderSource, orderTarget);
      }
    }
  }
  scenario.FDiagram = {
    FNodes: { FCollection: nodes }, FLinks: { FCollection: links },
    FmxGraph: { container: canvas, view: { getState: cell => ({ shape: { node: shapes.get(cell) } }) } },
  };
  globals.bg.IBGModelConnectionReferenceComponent = {};
  globals.safeCast = component => component.Engine ? component : null;
  const replacement = { ...record.data.Data, Guid: '20202020-2020-2020-2020-202020202020' };
  list.Store = f.makeStore([record, { data: { ...record.data, Data: replacement } }]);
  function referenceTree(parent, tid) {
    const group = { data: { Title: 'Текущий модуль' }, isLeaf: () => false };
    const leaves = [record.data.Data, replacement].map(modelNode => ({
      data: { modelNode, Title: address, checked: false }, isLeaf: () => true, parentNode: group,
    }));
    group.cascadeBy = callback => [group, ...leaves].forEach(callback);
    const root = { childNodes: [group], cascadeBy: group.cascadeBy };
    const element = f.addElement(parent, 'div', { tid, ext: { getStore: () => ({ getRoot: () => root }) } });
    return { leaves, element, tree: components.get(element.id) };
  }
  scenario.Items = {
    pnlConnections: referenceTree(document.body, prefix + ';ModelForm;pnlConnections').tree,
    pnlVendorsAccordeon: { collapsed: false }, pnlConnectionsContainer: { collapsed: false },
  };

  class WizardModelComponentForm {}
  class ConnectionReferenceComponentWizard {}
  function openWizard() {
    const tid = prefix + ';WizrdMCF';
    const root = f.addWizard(tid);
    const form = Object.assign(new WizardModelComponentForm(), {
      FView: components.get(root.id), FModelNode: reference.data,
      FWizardItems: { FItems: [{ FWizard: new ConnectionReferenceComponentWizard() }] },
    });
    const { tree, element, leaves } = referenceTree(root, tid + ';ConnectionReferenceComponentWizard;pnlNodesTree');
    const rows = new Map(leaves.map((leaf, i) => {
      const row = f.addElement(element, 'div', { ext: {} });
      control(row, tid + ';row-' + i + ';TreeCheckbox', '', () => {
        for (const candidate of leaves) candidate.data.checked = candidate === leaf;
      });
      return [leaf, row];
    }));
    tree.getView = () => ({
      getNode: leaf => rows.get(leaf),
      getRecord: row => leaves.find(leaf => rows.get(leaf) === row),
    });
    tree.getChecked = () => leaves.filter(leaf => leaf.data.checked);
    const close = () => { root.remove(); setView(workflow, scenario); };
    control(root, tid + ';btnClose', 'Закрыть', close);
    control(root, tid + ';btnDone', 'Готово', () => {
      const [checked] = tree.getChecked();
      assert.ok(checked);
      engine.ReferencedNode = checked.data.modelNode;
      close();
    });
    const active = Object.assign(new globals.bg.app.WizardTreeNode(), {
      ParentNode: { FGuid: reference.FGuid, ParentNode: workflow },
    });
    setView(active, form);
  }
  let selectedNode;
  scenario.GetOneSelectedNode = () => selectedNode;
  const referenceShape = control(canvas, prefix + ';Graph;reference', '', () => {
    selectedNode = reference;
    const menu = f.addElement(document.body, 'div', { tid: 'mn', className: 'x-menu', ext: {} });
    scenario.FNodeContextMenu = components.get(menu.id);
    f.presses.set(menu.id, () => menu.remove());
    control(menu, 'mn;mniSetupNode', 'Настроить', () => { menu.remove(); openWizard(); });
  });
  referenceShape.rect = { x: 210, y: 210, width: 40, height: 20 };
  shapes.set(reference.FCell, referenceShape);
  return { reference, engine, links, replacement };
}

test('inspects only ODBC references and omits labels copied from a protected source', async () => {
  const f = fixture();
  const { reference } = mountReferenceScenario(f);
  const result = await f.run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.references, [{
    node_id: reference.FGuid, connection_id: connectionId, broken: false, consumer_count: 0,
  }]);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|config)-marker/);
});

test('inspects the exact ODBC source and consumer after reopening without port indexes', async () => {
  const f = fixture({ readOnly: true, packagePath: '/fixture/Scenario.lgp' });
  const { reference, links } = mountReferenceScenario(f, { reopened: true });
  const [{ FSourcePort: source, FTargetPort: target }] = links;
  source.FPortIndex = null;
  const result = await f.run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.references, [{
    node_id: reference.FGuid, connection_id: connectionId, broken: false, consumer_count: 1,
  }]);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(links.length, 1);
  assert.equal(source.FPortIndex, null);
  assert.ok(!Object.hasOwn(target, 'FPortIndex'));
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.ok(f.dispatched.every(tid => /;cnrNaviMode;|;ListView;headercontainer;title_/.test(tid)));
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|config)-marker/);
});

test('inspects an ODBC reference after reopening beside a native order line', async () => {
  const f = fixture({ readOnly: true, packagePath: '/fixture/Scenario.lgp' });
  const { reference, links } = mountReferenceScenario(f, { reopened: true, orderLink: true });
  const [, order] = links;
  order.FSourcePort.FPortIndex = order.FTargetPort.FPortIndex = 0;
  const result = await f.run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.references, [{
    node_id: reference.FGuid, connection_id: connectionId, broken: false, consumer_count: 1,
  }]);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.ok(f.dispatched.every(tid => /;cnrNaviMode;|;ListView;headercontainer;title_/.test(tid)));
});

test('replaces the ODBC source after reopening beside an explicitly indexed data line', async () => {
  await assertOdbcReferenceReplacement({ dataLink: true }, 1);
});

test('replaces the ODBC source after reopening beside a native order line', async () => {
  await assertOdbcReferenceReplacement({ orderLink: true }, null);
});

async function assertOdbcReferenceReplacement(lineOptions, adjacentInputIndex) {
  const f = fixture({ packagePath: '/fixture/Scenario.lgp' });
  const { reference, engine, links, replacement } = mountReferenceScenario(f, { reopened: true, ...lineOptions });
  const [{ FSourcePort: source, FTargetPort: target }, adjacent] = links;
  if (lineOptions.orderLink) adjacent.FTargetPort.FPortIndex = null;
  const originals = links.map(edge => ({ edge, ...edge }));
  const consumer = target.parent;
  const node_id = reference.FGuid;
  const before = await f.run('inspect_references');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before));
  assert.equal(before.output.package_saved, false);
  assert.equal(before.cleanup_complete, true);
  assert.equal(before.effect_possible, false);
  assert.deepEqual(before.output.references, [{ node_id, connection_id: connectionId, broken: false, consumer_count: 1 }]);
  const dispatchStart = f.dispatched.length;
  const result = await f.run('replace_reference', { node_id, connection_id: replacement.Guid }, 'dock_connection_odbc');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify([result, f.dispatched.slice(dispatchStart)]));
  assert.partialDeepStrictEqual(result.output, {
    node_id, connection_id: replacement.Guid, consumers_preserved: true, package_saved: false,
  });
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(engine.ReferencedNode, replacement);
  const after = await f.run('inspect_references');
  assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after));
  assert.deepEqual(after.output.references, [{ node_id, connection_id: replacement.Guid, broken: false, consumer_count: 1 }]);
  const graph = f.scenario.FDiagram;
  assert.equal(graph.FNodes.FCollection.find(node => node.FGuid === node_id), reference);
  assert.equal(graph.FNodes.FCollection[2], consumer);
  assert.equal(graph.FLinks.FCollection.length, 2);
  for (const [i, edge] of graph.FLinks.FCollection.entries()) {
    assert.equal(edge, originals[i].edge);
    assert.equal(edge.FGuid, originals[i].FGuid);
    assert.equal(edge.FSourcePort, originals[i].FSourcePort);
    assert.equal(edge.FTargetPort, originals[i].FTargetPort);
    assert.equal(edge.FCell, originals[i].FCell);
    assert.equal(edge.FCell.source, edge.FSourcePort.FCell);
    assert.equal(edge.FCell.target, edge.FTargetPort.FCell);
  }
  assert.equal(adjacent.FTargetPort.FPortIndex, adjacentInputIndex);
  if (lineOptions.orderLink) assert.ok(!Object.hasOwn(adjacent.FSourcePort, 'FPortIndex'));
  assert.ok([source, target].every(port => !Object.hasOwn(port, 'FPortIndex')));
  assert.equal(f.controller.Node.data.node, f.workflow);
  const scenarioGestures = f.dispatched.slice(dispatchStart)
    .filter(tid => !/;cnrNaviMode;|;ListView;headercontainer;title_/.test(tid));
  assert.deepEqual(scenarioGestures, [
    prefix + ';Graph;reference', 'mn;mniSetupNode',
    prefix + ';WizrdMCF;row-1;TreeCheckbox', prefix + ';WizrdMCF;btnDone',
  ]);
  assert.doesNotMatch(JSON.stringify([before, result, after, f.journal]), /synthetic-(address|config)-marker/);
}

test('refuses to replace an ODBC reference when an order port cell is shared', async () => {
  const f = fixture({ packagePath: '/fixture/Scenario.lgp' });
  const { reference, engine, links, replacement } = mountReferenceScenario(f, { reopened: true, orderLink: true });
  const [consumerLine, order] = links;
  const { FSourcePort: port } = order;
  port.parent.FOrderInputPort = { parent: port.parent, FType: 0, FSubType: 9, FCell: port.FCell };
  const original = engine.ReferencedNode;
  const result = await f.run('replace_reference', { node_id: reference.FGuid, connection_id: replacement.Guid },
    'dock_connection_odbc');

  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.consumers_preserved, undefined);
  assert.equal(engine.ReferencedNode, original);
  assert.equal(links.length, 2);
  assert.equal(links[0], consumerLine);
  assert.equal(links[1], order);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.ok(f.dispatched.every(tid => /;cnrNaviMode;|;ListView;headercontainer;title_/.test(tid)));
});

function mountAddReference(f, entries = [{ record: f.record, data: { node: f.record.data.Data } }]) {
  const node_id = '30303030-3030-3030-3030-303030303030';
  const { document, scenario } = f;
  const records = entries.map(entry => entry.record);
  f.list.Store = { ...f.makeStore(records), getRange: () => records };
  const canvas = f.addElement(document.body, 'div', { tid: prefix + ';ModelForm;cmpDiagram' });
  const tree = f.addElement(document.body, 'div', { tid: prefix + ';ModelForm;pnlConnections' });
  tree.querySelector = css => tree.querySelectorAll(css)[0] ?? null;
  const nodes = [], links = [];
  let selected, expanded = false, drawing;
  const group = {
    data: { text: 'Текущий модуль' },
    isExpanded: () => expanded,
    expand: () => { expanded = true; },
    collapse: () => { expanded = false; },
  };
  const leaves = entries.map(entry => ({ data: entry.data, parentNode: group }));
  const root = {
    data: { loaded: true, expanded: true }, childNodes: [group],
    cascadeBy: callback => [root, group, ...leaves].forEach(callback),
  };
  const rows = leaves.map((leaf, index) => {
    const row = f.control(tree, prefix + ';reference-row-' + index, leaf.data.text ?? '', () => { selected = leaf; });
    row.rect.y = 150 + 30 * index;
    return row;
  });
  const menu = f.control(document.body, 'mn;mniAddConnectionReferenceNode', 'Добавить ссылку', () => {
    const source = entries[leaves.indexOf(selected)].record.data.Data;
    const cell = { geometry: { x: 64, y: 64, width: 80, height: 42 } };
    const port = { FCell: { parent: cell }, FType: 1, FSubType: 6, FPortIndex: 0 };
    drawing = f.addElement(canvas, 'div', { tid: prefix + ';Graph;reference;Output_Connection-0' });
    nodes.push({
      FGuid: node_id, FCell: cell, FPorts: [{ FCollection: [port] }],
      data: { SourceNode: source },
    });
    menu.remove();
  });
  scenario.Items = {
    pnlConnections: {
      el: { dom: tree }, getStore: () => ({ getRoot: () => root }),
      getView: () => ({
        getNode: entry => expanded ? rows[leaves.indexOf(entry)] : null,
        getRecord: element => leaves[rows.indexOf(element)],
        refresh() {},
      }),
      getSelectionModel: () => ({ getSelection: () => selected ? [selected] : [] }),
    },
    pnlVendorsAccordeon: { collapsed: false },
    pnlConnectionsContainer: { collapsed: false },
  };
  scenario.FDiagram = {
    FNodes: { FCollection: nodes }, FLinks: { FCollection: links },
    FmxGraph: { container: canvas, view: { getState: () => ({ shape: { node: drawing } }) } },
  };
  return { nodes, node_id, isExpanded: () => expanded };
}

function duplicateOdbcRows(f, nativeFields) {
  const otherId = '20202020-2020-2020-2020-202020202020';
  Object.assign(f.record.data, { Title: 'Shared ODBC label', GeneratedTitle: false });
  const other = { data: { ...f.record.data, Data: { Guid: otherId, Visibility: 0 }, ConnectionPath: 'Other DSN' } };
  return [other, f.record].map((record, index) => ({
    record,
    data: { text: record.data.Title, id: index + 1, ...nativeFields(record.data.Data.Guid) },
  }));
}

test('adds one ODBC reference through the shared connection handler and confirms its node', async () => {
  const f = fixture();
  const { nodes, node_id, isExpanded } = mountAddReference(f);
  const result = await f.run('add_reference', { connection_id: connectionId }, 'dock_connection_odbc');
  assert.deepEqual(nodes.map(node => node.FGuid), [node_id], JSON.stringify(result));
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.node_id, node_id);
  assert.equal(result.output.connection_id, connectionId);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(isExpanded(), false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /synthetic-(address|config)-marker/);
});

for (const [field, nativeFields] of [
  ['Node.FConnectionNode.Guid', id => ({ Node: Promise.resolve({ FConnectionNode: { Guid: Promise.resolve(id) } }) })],
  ['modelNode.Guid', id => ({ modelNode: { Guid: Promise.resolve(id) } })],
]) {
  test(`ODBC add_reference selects the second duplicate label by ${field}`, async () => {
    const f = fixture();
    const { nodes } = mountAddReference(f, duplicateOdbcRows(f, nativeFields));
    const result = await f.run('add_reference', { connection_id: connectionId }, 'dock_connection_odbc');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(nodes.map(node => node.data.SourceNode.Guid), [connectionId]);
  });
}

test('ODBC add_reference refuses duplicate labels with only numeric palette IDs before adding a reference', async () => {
  const f = fixture();
  const { nodes } = mountAddReference(f, duplicateOdbcRows(f, () => ({})));
  const result = await f.run('add_reference', { connection_id: connectionId }, 'dock_connection_odbc');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'ODBC_COMMON_ACTION_REFUSED');
  assert.deepEqual(nodes, []);
  assert.ok(!f.dispatched.includes('mn;mniAddConnectionReferenceNode'));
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
