import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = {
  operation_id: 'bigquery-operation', document_id: 'doc-1', workflow_id: 'wf-1',
  connection_id: '00000000-0000-4000-8000-000000000001', action: 'update',
};

test('Dock refuses a CA reset combined with enabling system trust before a browser gesture', async () => {
  const { workspaceContext } = createStudioFixture();
  const runtime = createActionRuntime({
    studioWorkspace: workspaceContext.studioWorkspace,
    pinned: { actions: new Map(), selectors: new Map() },
    execute: () => assert.fail('Unexpected Studio call'),
  });
  const op = findStudioOp('dock_connection_bigquery');
  assert.ok(op, 'Dock exposes the BigQuery wizard');
  await assert.rejects(runtime.runStudioOp(op, {
    ...request, settings: { ca_path: '', system_trust: true },
  }), { code: 'BIGQUERY_CA_SYSTEM_TRUST' });
});

function bigQueryFixture({ systemTrust = false, reject = false, active = false, delayed = false, boundProject = false } = {}) {
  const f = createStudioFixture();
  const { document, globals, pkg, workflow, controller, components } = f;
  const prefix = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const F = prefix + ';WizardModelConnectionForm';
  const W = F + ';BigQueryODBCUniDACDBConnectionWizard';
  const C = prefix + ';ConnectionsViewWizard';
  const model = controller.FController;
  model.FDiagram = {};
  const connections = {};
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;

  const handlers = new Map(), writes = [];
  const add = (root, tid, text = '', handler, options = {}) => {
    const node = f.addElement(root, 'div', { tid, text, ext: {}, ...options });
    if (handler) handlers.set(node, handler);
    return node;
  };
  const native = node => components.get(node.id);
  const moduleRoot = add(document.body, 'module');
  const listRoot = add(document.body, C);
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } } });
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const toList = () => navigate(connections, view);
  const crumb = add(document.body, prefix + ';cnrNaviMode;b.s_0', 'Module',
    () => navigate(module, { FView: { el: { dom: moduleRoot } } }));
  native(crumb)._node = { data: { node: module } };
  add(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', toList);
  add(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Сценарий', () => navigate(workflow, model));

  const saved = {
    project: 'demo-project:demo_dataset', label_mode: true, label: 'demo-project:demo_dataset', comment: 'demo',
    email: '', key_path: 'Личные файлы/demo.json', ca_path: 'Личные файлы/original.pem', system_trust: systemTrust,
    google_drive: true, quote_names: true, clear_pool: false, single_session: false, busy_timeout: 0,
  };
  const data = {
    Data: { Guid: request.connection_id }, Title: saved.label, ConnectionPath: saved.project,
    Group: 'BigQuery', IconCls: 'bg-vendor-icon-bigqueryodbcunidacdbconnection', ConnectionStatus: active ? 1 : 0,
    GeneratedTitle: true,
  };
  const record = { data };
  let selection = [], openings = 0, tick = Date.now(), index = 0, loadUntil = 0, mask;
  const row = add(listRoot, C + ';row', '', () => { selection = [record]; });
  view.Store = { getCount: () => 1, getRange: () => [record], isFiltered: () => false, isLoading: () => false };
  view.ListView = {
    el: { dom: listRoot }, getNode: () => row, getRecord: node => node === row ? record : null,
    getSelectionModel: () => ({ deselectAll: () => { selection = []; }, select: rows => { selection = rows; } }),
  };
  globals.bg.ext = { GetStoreSource: () => view.Store, GetSelectedGridRecords: () => selection };
  const msg = (title, body, buttons) => {
    const dialog = add(document.body, 'msgbox-1', '', undefined, { className: 'x-window x-message-box' });
    globals.Ext.Msg = native(dialog);
    globals.Ext.Msg.cfg = { title };
    add(dialog, 'msgbox-1;p.h;p.t', title);
    add(dialog, 'msgbox-1;cnt;cnt;cmp', body);
    for (const [name, caption, fn] of buttons)
      add(dialog, 'msgbox-1;tlb;' + name, caption, () => { dialog.remove(); fn(); });
  };
  const names = {
    project: 'pedDatabasePath', label_mode: 'cbxConnectionTitleMode', label: 'fldLabel', comment: 'fldDescription',
    email: 'pedEmail', key_path: 'pedKeyFilePath', ca_path: 'pedSSLCA', system_trust: 'pedUseSystemTrustStore',
    google_drive: 'pedIsRequestGoogleDrive', quote_names: 'pedQuotedObjectNames', clear_pool: 'pedClearPoolOnDeactivate',
    single_session: 'pedSingleConnectionMode', busy_timeout: 'pedBusyTimeout',
  };
  function open() {
    assert.deepEqual(selection, [record]);
    openings++;
    const draft = { ...saved };
    const shell = f.addWizard(F);
    shell.className = 'bg-mask-message';
    if (delayed) {
      loadUntil = tick + 240;
      mask = f.addElement(shell, 'div', { className: 'x-mask-msg' });
    }
    const panel = add(shell, W);
    add(shell, F + ';cardWizardPanel;p.h;p.t', 'BigQuery (параметры подключения)');
    const parent = { ParentNode: connections, FConnectionNode: data.Data, Guid: data.Data.Guid };
    navigate({ ParentNode: parent }, { FView: { el: { dom: shell } }, FModelNode: data.Data });
    const close = () => { shell.remove(); selection = []; toList(); };
    add(shell, F + ';btnClose', 'Закрыть', () => msg('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', [
      ['no', 'Нет', () => {}], ['yes', 'Да', close],
    ]));
    add(shell, F + ';btnDone', 'Готово', () => {
      writes.push('done');
      if (reject) {
        add(shell, F + ';btnError', '', () => msg('Loginom 7.4.2',
          'В процессе обработки возникли исключения. Файл сертификата bq-private-placeholder.pem не найден', [['ok', 'OK', () => {}]]));
        return;
      }
      Object.assign(saved, draft, { ca_path: draft.system_trust ? saved.ca_path : draft.ca_path });
      Object.assign(data, { Title: saved.label, ConnectionPath: saved.project, GeneratedTitle: saved.label_mode });
      close();
    });
    for (const [name, editor] of Object.entries(names)) {
      const fieldTid = W + ';' + editor + (editor.startsWith('ped') ? ';ValueControl' : '');
      const field = add(panel, fieldTid);
      const cmp = native(field);
      if (name === 'project' && boundProject) {
        field.className = 'x-hidden-offsets';
        cmp.getValue = () => assert.fail('Hidden literal value read while project is bound');
        const variable = add(panel, W + ';' + editor + ';VariableControl');
        native(variable).getRawValue = () => 'ProjectMock';
        native(variable).getValue = () => assert.fail('Variable thenable must not be read');
        continue;
      }
      cmp.getValue = () => {
        assert.ok(tick >= loadUntil && !mask?.isConnected, 'Wizard fields are still loading');
        return draft[name];
      };
      const disabled = () => name === 'ca_path' && draft.system_trust
        || name === 'clear_pool' && draft.single_session || name === 'busy_timeout' && !draft.single_session;
      Object.defineProperty(cmp, 'disabled', { get: disabled });
      if (name === 'label_mode') continue;
      if (typeof draft[name] === 'boolean') {
        add(field, fieldTid + ';DisplayEl', '', () => { assert.ok(!disabled()); draft[name] = !draft[name]; writes.push(name); });
      } else {
        const input = f.addElement(field, name === 'comment' ? 'textarea' : 'input', { tid: fieldTid + ';InputEl' });
        input.value = String(draft[name]);
        cmp.inputEl = { dom: input };
        if (name === 'key_path') add(field, fieldTid + ';trg_picker', '', () => {
          const base = 'OpenDialogForm';
          const dialog = add(document.body, base, '', undefined, { className: 'x-window' });
          add(dialog, base + ';p.h;p.t', 'Открыть файл');
          const fileName = add(dialog, base + ';edtFileName');
          const adjusted = add(dialog, base + ';edtAdjustedFileName');
          const combo = add(dialog, base + ';cbxFileType');
          let type = '*.json';
          native(combo).getRawValue = () => type;
          native(fileName).getValue = () => '';
          native(adjusted).getValue = () => draft.key_path;
          add(combo, base + ';cbxFileType;trg_picker', '', () => {
            const picker = add(dialog, base + ';cbxFileType;boundlist', '', undefined, { className: 'x-menu' });
            native(combo).getPicker = () => native(picker);
            native(combo).isExpanded = true;
            add(picker, base + ';cbxFileType;boundlist;p12', 'Файлы PKCS #12 (*.p12)', () => {
              type = '*.p12';
              native(combo).isExpanded = false;
              picker.remove();
              add(dialog, base + ';colName_example.p12', 'example.p12', () => {
                native(fileName).getValue = () => 'example.p12';
                native(adjusted).getValue = () => 'Личные файлы/example.p12';
              });
            }, { className: 'x-boundlist-item' });
          });
          add(dialog, base + ';btnOpen', 'Открыть', () => {
            assert.equal(type, '*.p12');
            assert.equal(native(fileName).getValue(), 'example.p12');
            draft.key_path = native(adjusted).getValue();
            writes.push('file-open');
            dialog.remove();
          });
          add(dialog, base + ';btnCancel', 'Отмена', () => { writes.push('file-cancel'); dialog.remove(); });
        });
        handlers.set(input, ({ value }) => {
          assert.ok(!disabled());
          draft[name] = name !== 'busy_timeout' ? value : value === '' ? null : Math.round(Number(value));
          if (name === 'project' && draft.label_mode) draft.label = value || 'BigQuery';
          if (name === 'label') draft.label_mode = false;
          writes.push(name);
        });
      }
    }
  }
  add(listRoot, C + ';tbrActions;btnConfigConnection', 'Настроить', open);
  add(listRoot, C + ';btnTable');
  navigate(workflow, model);
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.Ext.Ajax = { isLoading: () => tick < loadUntil };
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      if (tick >= loadUntil) mask?.remove();
    },
    locator(value) {
      const locate = () => {
        const selector = value.replace(/:visible$/, '');
        const query = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
        const node = document.querySelectorAll(query).find(el => el.checkVisibility());
        assert.ok(node, 'Locator points to a visible fixture control');
        return node;
      };
      const click = async options => { if (!options.trial) await handlers.get(locate())({}); };
      return { click, dblclick: click, fill: async value => { locate().value = value; }, press: async key => {
        const node = locate();
        await handlers.get(node)({ key, value: node.value });
      } };
    },
  };
  const journal = [];
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { saved, writes, journal, openings: () => openings, async run(args) {
    const result = await runtime.runStudioOp(findStudioOp('dock_connection_bigquery'),
      { ...request, operation_id: 'bq-' + ++index, ...args });
    assert.equal(result.cleanup_complete, true, JSON.stringify(result));
    assert.equal(controller.Node.data.node, workflow);
    return result;
  } };
}

test('existing system trust rejects a CA clear and all accompanying edits before changing the draft', async () => {
  const f = bigQueryFixture({ systemTrust: true });
  const refused = await f.run({ settings: { ca_path: '', comment: 'should stay untouched' } });
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'BIGQUERY_CA_SYSTEM_TRUST');
  assert.deepEqual(f.writes, []);
  assert.equal(f.saved.ca_path, 'Личные файлы/original.pem');
  assert.equal(f.saved.comment, 'demo');
});

test('reports Studio validation by category and confirms the rejected patch was discarded', async () => {
  const f = bigQueryFixture({ reject: true });
  const result = await f.run({ settings: { ca_path: 'Личные файлы/missing.pem' } });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'BIGQUERY_STUDIO_CA_FILE_MISSING');
  assert.equal(f.saved.ca_path, 'Личные файлы/original.pem');
  assert.equal(f.openings(), 2);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /bq-private-placeholder|missing\.pem/);
});

test('applies CA separately, preserves it under system trust and confirms both close choices', async () => {
  const f = bigQueryFixture();
  const apply = await f.run({ settings: {
    ca_path: 'Личные файлы/next.pem', project: 'demo-project:next_dataset', comment: 'one\ntwo',
    single_session: true, clear_pool: true, busy_timeout: 12.5, google_drive: false, quote_names: false,
  } });
  assert.equal(apply.status, 'SUCCEEDED');
  assert.equal(apply.output.settings.project, 'demo-project:next_dataset');
  assert.equal(apply.output.settings.label, apply.output.settings.project);
  assert.equal(apply.output.settings.busy_timeout, 13);
  assert.equal(apply.output.settings.clear_pool, true);
  assert.equal(apply.output.package_saved, false);
  assert.equal(f.openings(), 2);

  const locked = await f.run({ settings: { system_trust: true } });
  assert.equal(locked.status, 'SUCCEEDED');
  assert.equal(locked.output.settings.ca_editable, false);
  assert.equal(f.saved.ca_path, 'Личные файлы/next.pem');
  const blocked = await f.run({ settings: { ca_path: 'Личные файлы/blocked.pem', system_trust: false } });
  assert.equal(blocked.error.code, 'BIGQUERY_CA_SYSTEM_TRUST');
  assert.equal(f.saved.ca_path, 'Личные файлы/next.pem');
  assert.equal(f.saved.system_trust, true);

  const cancelled = await f.run({ action: 'cancel', settings: { comment: 'temporary edit' }, keep_then_discard: true });
  assert.equal(cancelled.status, 'SUCCEEDED');
  assert.equal(cancelled.output.kept_open, true);
  assert.equal(cancelled.output.settings.comment, 'one\ntwo');
  assert.equal(f.saved.comment, 'one\ntwo');
  assert.doesNotMatch(JSON.stringify([apply, locked, blocked, cancelled, f.journal]), /next\.pem|blocked\.pem/);
});


test('selects a PKCS #12 fixture by filter and exact path without returning the path or email', async () => {
  const f = bigQueryFixture();
  const result = await f.run({ settings: {
    key_path: 'Личные файлы/example.p12', email: 'account@example.invalid',
  }, file_picker: 'key_path' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(f.writes, ['email', 'file-open', 'done']);
  assert.equal(f.saved.key_path, 'Личные файлы/example.p12');
  assert.equal(result.output.settings.key_path_configured, true);
  assert.equal(result.output.settings.email_configured, true);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /example\.p12|account@example\.invalid/);
});

test('cancelling the file picker leaves the original key selected when the wizard remains open', async () => {
  const f = bigQueryFixture();
  const result = await f.run({ action: 'cancel', settings: { key_path: 'Личные файлы/example.p12' },
    file_picker: 'key_path', cancel_file_picker: true, keep_then_discard: true });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.kept_open, true);
  assert.deepEqual(f.writes, ['file-cancel']);
  assert.equal(f.saved.key_path, 'Личные файлы/demo.json');
});

test('rejects explicit external test and activation without presenting a simulated Simba error', async () => {
  const { workspaceContext } = createStudioFixture();
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    execute: () => assert.fail('Unexpected Studio call') });
  const op = findStudioOp('dock_connection_bigquery');
  for (const [action, code] of [['test', 'CONNECTION_EXTERNAL_TEST_BLOCKED'], ['connect', 'CONNECTION_EXTERNAL_ACTIVATION']]) {
    await assert.rejects(runtime.runStudioOp(op, { ...request, action }), { code });
  }
});


test('reads an inactive wizard after the mask and Ajax settle and refuses setup of an active card', async () => {
  const opening = bigQueryFixture({ delayed: true });
  const result = await opening.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.status, 'untested');
  assert.equal(result.output.settings.ca_path_configured, true);
  assert.deepEqual(opening.writes, []);

  const running = bigQueryFixture({ active: true });
  const blocked = await running.run({ action: 'read' });
  assert.equal(blocked.error.code, 'BIGQUERY_ACTIVE_CONNECTION');
  assert.equal(running.openings(), 0);
});


test('identifies an active variable editor without reading its thenable or replacing the binding', async () => {
  const f = bigQueryFixture({ boundProject: true });
  const result = await f.run({ action: 'read' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.settings.bound_fields, ['project']);
  assert.equal(result.output.settings.project, undefined);
  const refused = await f.run({ settings: { project: 'demo-replacement' } });
  assert.equal(refused.error.code, 'BIGQUERY_FIELD_USES_VARIABLE');
  assert.deepEqual(f.writes, []);
});
