import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { createRedactor } from '../lib/redact.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_connection_rest');
const request = { operation_id: 'rest', document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' };

test('Dock admits a REST template URL and omits the private settings from its journal parameters', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_rest is registered');
  const settings = { base_url: 'https://example.invalid/items/:item?lang=en#details', method: 'PATCH' };
  const prepared = op().prepare({ ...request, settings }, workspaceContext);
  assert.deepEqual(prepared.browserTask.parameters.settings, settings);
  assert.deepEqual(prepared.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'create' });
});

test('rejects unsafe settings and direct credentials before opening Studio', () => {
  const { workspaceContext } = createStudioFixture();
  const base = { ...request, settings: { base_url: 'https://example.invalid' } };
  const invalid = [
    { auth: { mode: 'oauth', token: 'direct' } },
    { auth: { mode: 'basic', password_ref: { env: 'OPENAI_API_KEY' } } },
    { auth: { mode: 'oauth', token_ref: { env: 'LOGINOM_REST_SECRET_TEST', file: 'sample.txt' } } },
    { auth: { mode: 'oauth', token_ref: { file: '../sample.txt' } } },
    { settings: { base_url: 'https://account:fixture@example.invalid' } },
    { settings: { base_url: '' } },
    { settings: { ...base.settings, method: 'DELETE', request_content_type: 'application/json' } },
    { settings: { ...base.settings, method: 'PATCH', request_content_type: '*/*' } },
    { settings: { ...base.settings, url_parameters: [{ name: 'Code' }, { name: 'code' }] } },
    { settings: { ...base.settings, url_param_mode: 'segments', extract_url_params: true } },
    { settings: { ...base.settings, label_mode: 'auto', title: 'fixture' } },
  ];
  for (const patch of invalid) assert.throws(() => op().prepare({ ...base, ...patch }, workspaceContext));
  const update = { ...base, action: 'update', label: 'fixture' };
  for (const patch of [
    { settings: { label_mode: 'auto' }, refresh_title: true },
    { settings: { label_mode: 'custom', title: '' } },
    { settings: { label_mode: 'custom', title: '   ' } },
  ]) assert.throws(() => op().prepare({ ...update, ...patch }, workspaceContext), /Invalid arguments for REST action/);
  assert.doesNotThrow(() => op().prepare({ ...request, accept_empty: true }, workspaceContext));
  for (const base_url of ['account@host.invalid/x', 'https://@example.invalid', 'http:\\example.invalid',
    'https://example.invalid\t/path']) {
    for (const draft of [{ ...update, accept_invalid_url: true }, { ...update, action: 'test' }]) {
      assert.throws(() => op().prepare({ ...draft, settings: { base_url } }, workspaceContext), /without userinfo/);
    }
  }
  if (process.platform === 'linux') {
    assert.throws(() => op().prepare({ ...base, auth: { mode: 'client_cert_store' } }, workspaceContext),
      { code: 'REST_AUTH_UNSUPPORTED' });
  }
});

test('accepts a bounded UTF-8 file and refuses symlinks, oversized or malformed files before dispatch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dock-rest-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = process.env.LOGINOM_REST_SECRETS_DIR;
  process.env.LOGINOM_REST_SECRETS_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.LOGINOM_REST_SECRETS_DIR;
    else process.env.LOGINOM_REST_SECRETS_DIR = old;
  });
  const synthetic = 'fixture-value-file';
  const nested = join(dir, 'nested', 'secrets');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, 'good.txt'), synthetic + '\r\n');
  writeFileSync(join(dir, 'large.txt'), 'a'.repeat(4097));
  writeFileSync(join(dir, 'malformed.txt'), Buffer.from([0xc3, 0x28]));
  writeFileSync(join(dir, 'multiline.txt'), 'a\nb\n');
  if (process.platform !== 'win32') {
    symlinkSync(join(nested, 'good.txt'), join(nested, 'link.txt'));
    symlinkSync(nested, join(dir, 'nested', 'linked-dir'));
  }
  const fixture = restFixture();
  const payload = file => ({ auth: { mode: 'oauth', token_ref: { file } },
    settings: { base_url: 'https://example.invalid' } });
  const refused = ['large.txt', 'malformed.txt', 'multiline.txt', 'missing.txt'];
  if (process.platform !== 'win32') refused.push('nested/secrets/link.txt', 'nested/linked-dir/good.txt');
  for (const file of refused)
    await assert.rejects(() => fixture.run('create', payload(file)), { code: 'REST_SECRET_REF_UNAVAILABLE' });
  assert.equal(fixture.dispatches(), 0);
  const outcome = await fixture.run('create', payload('nested/secrets/good.txt'));
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.auth.secret_applied, true);
  assert.equal(outcome.output.settings.title, 'REST: https://example.invalid');
  assert.equal(fixture.rows[0].config.auth.token, synthetic);
  assert.ok(!JSON.stringify({ receipt: outcome, journal: fixture.journal }).includes(synthetic));
});

function restFixture({ refuseFill = false, blockDeactivation = false, skipDeactivation = false, deferExample = false,
  lock = false, stuckQueueOnTest, failVendorClick = false, deactivationNo = 'cancel' } = {}) {
  const f = createStudioFixture();
  const { document, globals, controller, card, workflow, pkg, components } = f;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module A' }, { label: 'Scenario' }];
  const prefix = ref.prefix, listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const inner = wizardTid + ';ConnectionWizard;', authTid = wizardTid + ';AuthModalWindow';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} }, connections = module.FConnectionsNode;
  workflow.ParentNode = module;

  const clicks = new Map(), inputs = new Map(), rows = [], journal = [], paramActions = [];
  let tick = Date.now(), chosen, next = 0, operation = 0, dispatched = 0, pendingTitle, pendingRename, pendingExtract;
  let saved = 0, secretsRead = 0, configureClicks = 0, deactivationRefusals = 0, pendingExample;
  const deleted = [], attempts = { resultOK: 0, close: 0, closeYes: 0 };
  let pendingNetwork;
  const afterNetwork = (delay, complete) => {
    if (delay) pendingNetwork = { at: tick + delay, complete };
    else complete();
  };
  const lockQueue = Symbol('LockQueue');
  let wizardQueue, gridQueue, stuckQueue;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.URL = URL;
  globals.URLSearchParams = URLSearchParams;
  const el = (root, tid, attrs = {}) => f.addElement(root, 'div', { tid, ...attrs });
  const cmp = node => components.get(node.id);
  const button = (root, tid, text, click) => {
    const node = el(root, tid, { text, ext: {} });
    clicks.set(node, click);
    return node;
  };
  const moduleRoot = el(document.body, 'module');
  const cardRoot = el(document.body, prefix, { className: 'x-panel' });
  const listPanel = el(cardRoot, listTid + ';container', { className: 'x-panel' });
  const listRoot = el(listPanel, listTid);
  globals.Ext.Msg = { cfg: {} };
  card.el = { dom: cardRoot };
  const shell = controller.FController;
  const viewRoot = FView => ({ FView: { el: { dom: FView } } });
  class ConnectionsViewWizard {}
  const list = Object.assign(new ConnectionsViewWizard(), viewRoot(listRoot), {
    Store: {}, ListView: { getNode: row => row.el, getRecord: node => rows.find(row => row.el === node) },
  });
  const moduleView = viewRoot(moduleRoot), error = {};
  globals.bg.ext = {
    GetStoreSource: store => store === list.Store ? f.makeStore(rows) : store,
    GetSelectedGridRecords: () => chosen ? [chosen] : [],
    errormessage: { ErrorMsg: { FInstance: error } },
  };
  const move = (node, view) => {
    controller.Node.data.node = node;
    controller.FController = view;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const crumb = button(document.body, prefix + ';cnrNaviMode;b.s_Demo', 'Module A', () => move(module, moduleView));
  cmp(crumb)._node = { data: { node: module } };
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Подключения', 'Подключения', () => move(connections, list));
  button(moduleRoot, prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => move(workflow, shell));
  move(workflow, shell);

  const modal = (tid, title, type) => el(document.body, tid, { className: 'x-window', ext: { title, $className: type, modal: true } });
  function box(title, message, buttons, failed = false, wizardError = failed, listSuccess = false) {
    const root = modal(listSuccess ? null : 'msgbox', title);
    const form = cmp(root);
    form.cfg = { title };
    const heading = wizardError ? 'Тестирование соединения' : message;
    if (listSuccess) {
      assert.equal(root.getAttribute('data-tid'), null);
      el(root, 'msgbox;cnt;cnt;cmp', { text: heading });
      root.textContent = title + ' ' + message + ' OK';
    } else form.msg = { el: { dom: el(root, 'msgbox;cnt;cnt', { text: heading }) } };
    if (failed) {
      error.FMessageBox = form;
      el(root, 'msgbox;cnt;details', { text: message });
      // The fixture does not aggregate descendant textContent as the browser does.
      root.textContent = root.children.map(child => child.textContent).join(' ');
    } else globals.Ext.Msg = form;
    for (const [id, label, action] of buttons)
      button(root, 'msgbox;tlb;' + id, label, () => { root.remove(); action?.(); });
    return form;
  }
  const urlError = url => !url ? 'Не указан URL сервиса'
    : /^https?:\/\/[^/]/i.test(url) && URL.canParse(url) ? null : 'Неверный формат URL сервиса';
  function editor(root, tid, model, key, values, options = {}) {
    const { checkbox, numeric, secret } = options;
    const field = el(root, tid, { ext: { getValue() {
      if (secret) { secretsRead++; throw Error('A secret field must never be read'); }
      return model[key];
    } } });
    const input = el(field, tid + ';input');
    const control = cmp(field);
    Object.defineProperty(control, 'disabled', { get: () => options.disabled });
    control.inputEl = { dom: input };
    inputs.set(input, value => {
      if (secret && refuseFill && value) throw Error(value);
      model[key] = numeric ? (value === '' ? null : Number(value)) : value;
      options.onEdit?.();
    });
    if (checkbox) button(field, tid + ';DisplayEl', '', () => { model[key] = !model[key]; });
    if (!values) return field;
    const entries = values.map(value => ({ get: () => value }));
    Object.assign(control, { getStore: () => f.makeStore(entries), valueField: 'id' });
    button(field, tid + ';trg_picker', '', () => {
      const picker = el(document.body, tid + ';picker'), items = new Map();
      Object.assign(control, { isExpanded: true, getPicker: () => ({ el: { dom: picker }, getNode: row => items.get(row) }) });
      for (const [index, entry] of entries.entries()) {
        items.set(entry, button(picker, tid + ';option_' + index, String(entry.get()), () => {
          model[key] = entry.get();
          control.isExpanded = false;
          picker.remove();
          options.onSelect?.();
        }));
      }
    });
    return field;
  }

  function addBlank() {
    const data = {
      IconCls: 'bg-vendor-icon-restclientconnection', Group: 'REST-сервис', Title: 'REST-сервис',
      ConnectionPath: '', GeneratedTitle: true, ConnectionStatus: 0, Deletable: true,
      Data: { Guid: Promise.resolve('e0000000-0000-4000-8000-' + String(++next).padStart(12, '0')),
        ParentNode: connections, FConnectionNode: {} },
    };
    const row = { data, config: { url: '', labelMode: true, title: 'REST-сервис', comment: '', method: 0,
      requestType: 'application/json', responseType: 'application/json', timeout: 60000,
      skipCert: false, mode: 0, params: [], auth: {
        mode: 0, username: '', password: '', token: '', cert_path: '', key_path: '', key_password: '',
      } } };
    row.el = button(listRoot, listTid + ';row_' + next, data.Title, () => {
      chosen = row;
      if (row.activateOnSelect) row.data.ConnectionStatus = 1;
    });
    rows.push(row);
  }
  button(listRoot, listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>REST-сервис;TreeText', 'REST-сервис', () => {
    addBlank();
    if (failVendorClick) throw Error('Vendor click did not complete');
  });
  function listResult(test) {
    const row = chosen;
    afterNetwork(row.listDelayMs, () => {
      const problem = urlError(row.config.url) ?? row.listError;
      if (!test && !problem) {
        row.data.ConnectionStatus = row.data.ConnectionStatus === 1 ? 2 : 1;
        return;
      }
      if (test) row.data.ConnectionStatus = problem ? 3 : 2;
      const masks = [cardRoot, listRoot];
      if (row.foreignParentMask) masks.push(listPanel);
      for (const mask of masks) mask.classList.add('bg-mask-message');
      box('Loginom 7.4.2', problem ?? 'Тестирование соединения прошло успешно', [['ok', 'OK', () => {
        for (const mask of masks) mask.classList.remove('bg-mask-message');
      }]], Boolean(problem), false, !problem);
    });
  }
  button(listRoot, listTid + ';tbrActions;btnConnect', 'Подключить', () => listResult(false));
  button(listRoot, listTid + ';tbrActions;btnTestConnection', 'Тестировать', () => listResult(true));
  button(listRoot, listTid + ';tbrActions;btnDeleteConnection', 'Удалить', () =>
    box('Удаление подключения', 'Действительно удалить подключение REST-сервис?', [['yes', 'Удалить', () => {
      deleted.push(chosen);
      rows.splice(rows.indexOf(chosen), 1);
      chosen.el.remove();
    }]]));
  button(listRoot, listTid + ';tbrActions;btnConfigConnection', 'Настроить', () => {
    configureClicks++;
    if (chosen.data.ConnectionStatus !== 1) return open(chosen);
    if (skipDeactivation) {
      chosen.data.ConnectionStatus = 0;
      return open(chosen);
    }
    cardRoot.classList.add('bg-mask-message');
    listRoot.classList.add('bg-mask-message');
    const backdrop = el(document.body, null, { className: 'x-mask' });
    if (blockDeactivation) el(listRoot, null, { className: 'x-mask-msg', text: 'Загрузка...' });
    const clearMasks = () => {
      cardRoot.classList.remove('bg-mask-message');
      listRoot.classList.remove('bg-mask-message');
      backdrop.remove();
    };
    box('Loginom 7.4.2', 'Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?', [
      ['yes', 'Да', () => { clearMasks(); chosen.data.ConnectionStatus = 0; open(chosen); }],
      [deactivationNo, 'Нет', () => { deactivationRefusals++; clearMasks(); }],
    ]);
  });

  function open(row) {
    wizardQueue = { IsEmpty: !lock };
    gridQueue = { IsEmpty: !lock };
    const wizard = el(document.body, wizardTid, { ext: { [lockQueue]: wizardQueue } });
    const draft = structuredClone(row.config);
    const returnToList = () => { wizard.remove(); move(connections, list); };
    const apply = () => {
      assert.ok(wizardQueue.IsEmpty && gridQueue.IsEmpty, 'finish must wait for both queues');
      assert.equal(pendingExample, undefined, 'finish must wait for the refreshed URL example');
      pendingExtract?.();
      row.config = structuredClone(draft);
      Object.assign(row.data, { Title: draft.title, ConnectionPath: draft.url, GeneratedTitle: draft.labelMode });
      saved++;
      returnToList();
    };
    move({ ParentNode: row.data.Data }, { FModelNode: row.data.Data.FConnectionNode });
    const refreshAuto = () => {
      if (draft.labelMode) pendingTitle = () => { draft.title = draft.url ? 'REST: ' + draft.url : 'REST-сервис'; };
    };
    editor(wizard, wizardTid + ';cbxConnectionTitleMode', draft, 'labelMode', [true, false], { onSelect: refreshAuto });
    editor(wizard, wizardTid + ';fldLabel', draft, 'title');
    button(wizard, wizardTid + ';fldLabel;trg_trgReturnDefaultConnectionTitle', '', () => { draft.title = 'REST-сервис'; });
    editor(wizard, wizardTid + ';fldDescription', draft, 'comment');
    editor(wizard, inner + 'pedURL;ValueControl', draft, 'url', null, { onEdit: refreshAuto });
    editor(wizard, inner + 'pedVerb;ValueControl', draft, 'method', [0, 1, 2, 3, 4]);
    editor(wizard, inner + 'pedRequestContentType;ValueControl', draft, 'requestType', null,
      { get disabled() { return [0, 3].includes(draft.method); } });
    editor(wizard, inner + 'pedResponseContentType;ValueControl', draft, 'responseType');
    editor(wizard, inner + 'pedTimeOut;ValueControl', draft, 'timeout', null, { numeric: true });
    editor(wizard, inner + 'pedIgnoreCertificateErrors;ValueControl', draft, 'skipCert', null, { checkbox: true });
    editor(wizard, inner + 'pedFieldType;ValueControl', draft, 'mode', [0, 1, 2]);
    let example = draft.url || '://';
    el(wizard, inner + 'txtExampleURL', { ext: { getValue: () => deferExample ? example : draft.url || '://' } });
    if (deferExample) {
      const refresh = button(wizard, inner + 'btnExampleURLRefresh', 'Обновить пример', () => {
        pendingExample = () => {
          example = draft.url || '://';
          cmp(refresh).disabled = true;
          pendingExample = undefined;
        };
      });
    }
    const gridTid = inner + 'grdParams', records = new Map();
    let activeRow, nameEditor;
    const grid = el(wizard, gridTid, { ext: {
      [lockQueue]: gridQueue,
      getStore: () => f.makeStore(draft.params.map(data => records.get(data))),
      getView: () => ({
        getNode: record => record.row,
        getRecord: row => [...records.values()].find(record => record.row === row),
      }),
      getSelectionModel: () => ({ getSelection: () => activeRow ? [records.get(activeRow)] : [] }),
      getColumnManager: () => ({ getColumns: () => ['colName', 'colDataType']
        .map(id => ({ getItemId: () => id, dataIndex: id })) }),
    } });
    const table = el(grid, gridTid + ';tbl');
    const editorTids = new Map();
    const editorTid = kind => {
      if (!editorTids.has(kind)) {
        const index = editorTids.size;
        editorTids.set(kind, gridTid + ';tbl;celleditor' + (index ? '-' + index : '') + ';' + kind);
      }
      return editorTids.get(kind);
    };
    const draw = () => {
      for (const { row } of records.values()) row.remove();
      records.clear();
      for (const data of draft.params) {
        const row = el(table, gridTid + ';row_' + data.colName);
        records.set(data, { row, get: key => data[key] });
        const cell = key => gridTid + ';tbl;' + key + '_' + data.colName;
        const select = () => { activeRow = data; };
        const name = button(row, cell('colName'), data.colName, select);
        clicks.set(name, { click: select, dblclick() {
          nameEditor?.remove();
          const input = el(table, editorTid('txt'));
          nameEditor = input;
          let nextName;
          inputs.set(input, value => { nextName = value; });
          input.commit = () => {
            pendingRename = () => {
              data.colName = nextName;
              input.style.display = 'none';
              draw();
            };
          };
        } });
        button(row, cell('colDataType'), String(data.colDataType), () => {
          const typeEditor = editor(table, editorTid('cbx'), data, 'colDataType', [1, 2, 3, 4, 5, 6], { onSelect() {
            typeEditor.remove();
            draw();
          } });
        });
      }
    };
    button(grid, gridTid + ';btnAdd', 'Добавить', () => {
      paramActions.push('add');
      let index = 0;
      while (draft.params.some(row => row.colName === 'param' + index)) index++;
      draft.params.push({ colName: 'param' + index, colDataType: 5 });
      draw();
    });
    button(grid, gridTid + ';btnDelete', 'Удалить', () => {
      paramActions.push('delete');
      draft.params.splice(draft.params.indexOf(activeRow), 1);
      activeRow = undefined;
      draw();
    });
    const moveParam = (direction, offset) => {
      paramActions.push(direction);
      const index = draft.params.indexOf(activeRow);
      draft.params.splice(index, 1);
      draft.params.splice(index + offset, 0, activeRow);
      draw();
    };
    button(grid, gridTid + ';btnMoveUp', 'Вверх', () => moveParam('up', -1));
    button(grid, gridTid + ';btnMoveDown', 'Вниз', () => moveParam('down', 1));
    const extract = button(grid, gridTid + ';btnGetURLParam', 'Получить URL параметры запроса', () => {
      pendingExtract = () => {
        draft.params = [...draft.url.matchAll(/\/:([a-z]+)/g)]
          .map(match => ({ colName: match[1], colDataType: 5 }));
        draw();
        cmp(extract).disabled = true;
        pendingExtract = undefined;
      };
    });
    draw();
    button(wizard, inner + 'txtAuth;trg_triggerAuthSettings', '', () => {
      const dialog = modal(authTid, 'Настройка аутентификации', 'bg.connections.webservice.view.AuthModalWindow');
      const auth = { ...draft.auth };
      const field = name => authTid + ';AuthenticationForm;' + name + ';ValueControl';
      editor(dialog, field('pedAuthMode'), auth, 'mode', [0, 1, 2, 3, 4, 5]);
      for (const [native, key, modes, secret] of [
        ['pedUserName', 'username', [1, 2]], ['pedPassword', 'password', [1, 2], true],
        ['pedToken', 'token', [3], true], ['pedSSLCert', 'cert_path', [5]],
        ['pedSSLKey', 'key_path', [5]], ['pedSSLKeyPassword', 'key_password', [5], true],
      ]) editor(dialog, field(native), auth, key, null, { secret, get disabled() { return !modes.includes(auth.mode); } });
      button(dialog, authTid + ';btnOK', 'OK', () => { draft.auth = auth; dialog.remove(); });
      button(dialog, authTid + ';btnCancel', 'Отмена', () => dialog.remove());
    });
    button(wizard, inner + 'btnURLTest', 'Тестировать', () => {
      if (stuckQueueOnTest) {
        stuckQueue = stuckQueueOnTest === 'wizard' ? wizardQueue : gridQueue;
        stuckQueue.IsEmpty = false;
      }
      if (row.statusAfterTest !== undefined) row.data.ConnectionStatus = row.statusAfterTest;
      if (row.missingTestResult) return;
      afterNetwork(row.wizardDelayMs, () => {
        const problem = urlError(draft.url) ?? row.wizardTestError;
        if (problem) box('Loginom 7.4.2', problem, [['ok', 'OK']], true);
        else {
          const previous = globals.Ext.Msg.cfg;
          const form = box(row.wizardTestTitle ?? 'Тестирование соединения',
            'Тестирование соединения прошло успешно', [['ok', 'OK']]);
          if (row.staleWizardTest) form.cfg = previous;
        }
      });
    });
    const done = button(wizard, wizardTid + ';btnDone', 'Готово', () => {
      const problem = urlError(draft.url);
      if (!problem || done.textContent === 'Всё равно продолжить') apply();
      else {
        done.textContent = 'Всё равно продолжить';
        el(wizard, wizardTid + ';btnError', { attrs: { 'data-qtip': problem } });
      }
    });
    button(wizard, wizardTid + ';btnExecute', 'Подключить', () => afterNetwork(row.wizardDelayMs, () => {
      row.data.ConnectionStatus = 1;
      returnToList();
    }));
    button(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      const discard = () => {
        row.onDiscard?.(row.config);
        if (row.corruptCachedTitle) row.data.Title = draft.title;
        if (row.statusAfterClose !== undefined) row.data.ConnectionStatus = row.statusAfterClose;
        returnToList();
      };
      if (JSON.stringify(draft) === JSON.stringify(row.config)) discard();
      else {
        const previous = globals.Ext.Msg.cfg;
        const form = box('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?',
          [['yes', 'Да', () => { attempts.closeYes++; discard(); }]]);
        if (row.staleClose) form.cfg = previous;
      }
    });
  }

  function enableSelectors(root) {
    if (!root.extendedQuery) {
      root.extendedQuery = true;
      const query = root.querySelectorAll.bind(root);
      root.querySelectorAll = css => {
        const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
        if (!match) return query(css);
        const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
        return query('[data-tid]').filter(node => node.getAttribute('data-tid')[method](match[2]));
      };
    }
    for (const child of root.children) enableSelectors(child);
  }
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { async evaluate(fn, args) {
        enableSelectors(document.body);
        return structuredClone(await fn(dispatch, args));
      }, async dispose() {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      if (pendingNetwork?.at <= tick) {
        const { complete } = pendingNetwork;
        pendingNetwork = undefined;
        complete();
      }
      if (wizardQueue !== stuckQueue && wizardQueue?.IsEmpty === false) wizardQueue.IsEmpty = true;
      else if (gridQueue !== stuckQueue && gridQueue?.IsEmpty === false) gridQueue.IsEmpty = true;
      pendingTitle?.();
      pendingTitle = undefined;
      pendingRename?.();
      pendingRename = undefined;
      pendingExtract?.();
      pendingExample?.();
    },
    locator(selector) {
      const css = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const found = document.querySelectorAll(css)
        .find(node => node.checkVisibility());
      assert.ok(found);
      const click = method => async options => {
        const handler = clicks.get(found);
        const tid = found.getAttribute('data-tid');
        if (tid?.startsWith(wizardTid) && tid !== wizardTid + ';btnClose' && !options.trial)
          assert.ok(wizardQueue?.IsEmpty && gridQueue?.IsEmpty, 'wizard interaction must wait for both queues');
        if (options.trial) return;
        if (tid === 'msgbox;tlb;ok') {
          attempts.resultOK++;
          if (chosen?.failResultClick) throw Error('Unknown outcome of OK click');
        }
        if (tid === wizardTid + ';btnClose') {
          attempts.close++;
          if (chosen?.failCloseClick) throw Error('Unknown outcome of Close click');
        }
        await (typeof handler === 'function' ? handler : handler[method])();
      };
      return { click: click('click'), dblclick: click('dblclick'), fill: async value => inputs.get(found)(value),
        async press(key) { if (key === 'Enter') found.commit?.(); } };
    },
  };
  const redactor = createRedactor();
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, redactor, execute: code => {
      dispatched++;
      return runInNewContext(code, { Date: globals.Date })(page);
    }, onRecord: record => journal.push(record) });
  return { rows, journal, redactor, paramActions, addBlank, deleted, attempts, saves: () => saved, secretsRead: () => secretsRead, dispatches: () => dispatched,
    configureClicks: () => configureClicks, deactivationRefusals: () => deactivationRefusals,
    async run(action, parameters, { cleanupComplete = true } = {}) {
      const result = await runtime.runStudioOp(op(), { ...request, operation_id: 'rest-' + ++operation, action, ...parameters });
      assert.equal(result.cleanup_complete, cleanupComplete, JSON.stringify(result));
      if (cleanupComplete) {
        assert.equal(controller.Node.data.node, workflow, JSON.stringify(result));
        assert.equal(document.querySelectorAll('.x-window').length, 0);
      }
      return result;
    },
  };
}

test('tests and activates an existing REST card through the toolbar without opening its wizard', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { accept_empty: true });
  const target = { connection_id: created.output.connection_id, scope: 'list' };
  const configureClicks = fixture.configureClicks();
  const failed = await fixture.run('test', target);
  assert.equal(failed.status, 'SUCCEEDED', JSON.stringify(failed));
  assert.partialDeepStrictEqual(failed.output, { test_passed: false, test_message: 'Не указан URL сервиса',
    status: 'error', active: false, package_saved: false });
  for (const key of ['settings', 'auth', 'example_url', 'tested_settings']) assert.equal(failed.output[key], undefined);
  assert.doesNotMatch(JSON.stringify(fixture.journal), /Не указан URL сервиса/);
  assert.equal(fixture.configureClicks(), configureClicks);

  const rejected = await fixture.run('connect', target);
  assert.equal(rejected.error?.code, 'REST_UNCONFIRMED');
  await fixture.run('update', { connection_id: target.connection_id, settings: { base_url: 'https://example.invalid' } });
  const afterUpdate = fixture.configureClicks();
  fixture.rows[0].listError = 'Не удалось установить соединение в течении 100 мс. Технические подробности: ' +
    'https://fixture:sample@example.invalid/?access_token=sample Authorization: Bearer sample Cookie: session=sample';
  const timeout = await fixture.run('test', target);
  assert.equal(timeout.output.test_message, 'Не удалось установить соединение');
  delete fixture.rows[0].listError;
  const tested = await fixture.run('test', target);
  assert.partialDeepStrictEqual(tested.output, { test_passed: true, test_message: 'Тестирование соединения прошло успешно',
    status: 'off', active: false });
  const connected = await fixture.run('connect', target);
  assert.partialDeepStrictEqual(connected.output, { status: 'on', active: true, package_saved: false });
  const active = await fixture.run('test', target);
  assert.equal(active.error?.code, 'REST_EDIT_UNAVAILABLE');
  await assert.rejects(() => fixture.run('test', { ...target, settings: {} }), /Invalid arguments/);
  await assert.rejects(() => fixture.run('test', { ...target, auth: { mode: 'none' } }), /Invalid arguments/);
  assert.equal(fixture.configureClicks(), afterUpdate);
});

test('accepts only a fresh wizard test dialog with the wizard title', async t => {
  for (const [name, overrides, accepted] of [
    ['wizard title after a five-second response', { wizardDelayMs: 5000 }, true],
    ['list title', { wizardTestTitle: 'Loginom 7.4.2' }, false],
    ['stale configuration', { staleWizardTest: true }, false],
  ]) {
    await t.test(name, async () => {
      const fixture = restFixture();
      const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
      Object.assign(fixture.rows[0], overrides);
      const result = await fixture.run('test', { connection_id: created.output.connection_id },
        { cleanupComplete: accepted });
      assert.equal(result.status, accepted ? 'SUCCEEDED' : 'AMBIGUOUS');
      assert.equal(result.output.test_passed, accepted ? true : undefined);
      assert.equal(fixture.attempts.resultOK, Number(accepted));
    });
  }
});

test('waits for delayed list connect and disconnect results and acknowledges each ErrorMsg', async t => {
  for (const action of ['connect', 'disconnect']) {
    await t.test(action, async () => {
      const fixture = restFixture();
      const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
      const row = fixture.rows[0];
      const target = { connection_id: created.output.connection_id, ...(action === 'connect' ? { scope: 'list' } : {}) };
      const before = action === 'connect' ? 2 : 1;
      row.data.ConnectionStatus = before;
      row.listDelayMs = 5000;
      row.listError = 'Не удалось установить соединение';
      const rejected = await fixture.run(action, target);
      assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected));
      assert.equal(rejected.error.code, 'REST_UNCONFIRMED');
      assert.equal(row.data.ConnectionStatus, before);
      assert.equal(fixture.attempts.resultOK, 1);

      delete row.listError;
      const accepted = await fixture.run(action, target);
      assert.equal(accepted.status, 'SUCCEEDED', JSON.stringify(accepted));
      assert.equal(accepted.output.status, action === 'connect' ? 'on' : 'off');
    });
  }
});

test('waits for wizard activation after a five-second network response', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  fixture.rows[0].wizardDelayMs = 5000;
  const connected = await fixture.run('connect', { connection_id: created.output.connection_id });
  assert.equal(connected.status, 'SUCCEEDED', JSON.stringify(connected));
  assert.equal(connected.output.status, 'on');
});

test('leaves a REST result dialog untouched when a foreign parent mask covers the list', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  Object.assign(fixture.rows[0], { foreignParentMask: true, listError: 'Не удалось установить соединение' });
  const result = await fixture.run('test', { connection_id: created.output.connection_id, scope: 'list' },
    { cleanupComplete: false });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(fixture.attempts.resultOK, 0);
});

test('does not retry result OK or wizard Close after an uncertain click', async t => {
  for (const [action, flag, button] of [
    ['test', 'failResultClick', 'resultOK'], ['read', 'failCloseClick', 'close'],
  ]) {
    await t.test(button, async () => {
      const fixture = restFixture();
      const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
      const before = fixture.attempts[button];
      fixture.rows[0][flag] = true;
      const result = await fixture.run(action, { connection_id: created.output.connection_id },
        { cleanupComplete: false });
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(fixture.attempts[button] - before, 1);
    });
  }
});

test('leaves a stale close confirmation untouched', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  fixture.rows[0].staleClose = true;
  const result = await fixture.run('cancel', { connection_id: created.output.connection_id,
    settings: { comment: 'unsaved draft' },
  }, { cleanupComplete: false });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(fixture.attempts.closeYes, 0);
});

test('keeps a concurrently added blank REST card when the vendor click has no confirmed GUID', async () => {
  const fixture = restFixture({ failVendorClick: true });
  const result = await fixture.run('create', { accept_empty: true });
  assert.equal(fixture.deleted.length, 0);
  assert.equal(fixture.rows.length, 1);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
});

test('rolls back only its confirmed blank REST card after a draft edit fails', async () => {
  const fixture = restFixture();
  fixture.addBlank();
  const existing = fixture.rows[0];
  const result = await fixture.run('create', { settings: {
    base_url: 'https://example.invalid', request_content_type: 'text/plain',
  } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(fixture.rows, [existing]);
  assert.equal(fixture.deleted.length, 1);
  assert.notEqual(fixture.deleted[0], existing);
});

test('closes the wizard after a network test error and returns only a safe diagnostic', async () => {
  const fixture = restFixture();
  const base_url = 'https://example.invalid/b';
  const created = await fixture.run('create', { settings: { base_url } });
  const savesBefore = fixture.saves();
  fixture.rows[0].wizardTestError = 'Не удалось установить соединение в течении 3000 мс. ' +
    'Причина: Name or service not known\nAuthorization: Bearer secret-fixture';

  const tested = await fixture.run('test', { connection_id: created.output.connection_id, scope: 'wizard' });
  assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
  assert.partialDeepStrictEqual(tested.output, { test_passed: false, test_message: 'Не удалось установить соединение',
    settings: { base_url }, tested_settings: { base_url }, package_saved: false });
  assert.equal(fixture.saves(), savesBefore);
  assert.doesNotMatch(JSON.stringify({ receipt: tested, journal: fixture.journal }),
    /Name or service not known|Authorization|secret-fixture/);
});

test('diagnoses a draft URL in the wizard and only saves it with explicit consent', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  const target = { connection_id: created.output.connection_id };
  for (const base_url of ['http://', 'example.invalid/x']) {
    const settings = { base_url };
    const tested = await fixture.run('test', { ...target, scope: 'wizard', settings });
    assert.equal(tested.status, 'SUCCEEDED', JSON.stringify(tested));
    assert.equal(tested.output.test_passed, false);
    assert.equal(tested.output.test_message, 'Неверный формат URL сервиса');
    assert.equal(tested.output.tested_settings.base_url, base_url);
    assert.equal(tested.output.settings.base_url, 'https://example.invalid');
    await assert.rejects(() => fixture.run('update', { ...target, settings }), /HTTP\(S\)/);
    const accepted = await fixture.run('update', { ...target, settings, accept_invalid_url: true });
    assert.equal(accepted.status, 'SUCCEEDED', JSON.stringify(accepted));
    assert.equal(accepted.output.settings.base_url, base_url);
    await fixture.run('update', { ...target, settings: { base_url: 'https://example.invalid' } });
  }
});

test('creates with explicit empty URL, then tests, updates, cancels and reopens without saving the package', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { accept_empty: true });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  assert.equal(created.output.example_url, '://');
  const selected = { connection_id: created.output.connection_id };
  const failed = await fixture.run('test', selected);
  assert.equal(failed.status, 'SUCCEEDED', JSON.stringify(failed));
  assert.equal(failed.output.test_passed, false, JSON.stringify(failed));
  const base_url = 'https://example.invalid/:item?lang=en';
  const settings = { base_url, method: 'PATCH', response_content_type: 'application/vnd.lab+json', request_content_type: 'text/plain',
    label_mode: 'custom', title: 'fixture title', timeout_ms: 0, skip_cert_verify: true };
  const updated = await fixture.run('update', { ...selected, settings });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.settings.method, 'PATCH');
  assert.equal(updated.output.settings.request_content_type, 'text/plain');
  assert.equal(updated.output.settings.timeout_ms, 0);
  assert.equal(updated.output.settings.skip_cert_verify, true);
  assert.equal(updated.output.example_url, base_url);
  assert.equal(updated.output.package_saved, false);
  assert.equal(fixture.rows[0].config.method, 4);
  const trial = { ...selected, settings: { base_url: 'https://example.invalid/trial' } };
  const cancelled = await fixture.run('cancel', trial);
  assert.deepEqual(cancelled.output.settings, updated.output.settings, JSON.stringify(cancelled));
  const passed = await fixture.run('test', trial);
  assert.equal(passed.output.test_passed, true, JSON.stringify(passed));
  assert.equal(passed.output.tested_settings.base_url, trial.settings.base_url);
  assert.deepEqual(passed.output.settings, updated.output.settings);
  assert.equal(fixture.saves(), 2);
  assert.doesNotMatch(JSON.stringify(fixture.journal), /example\.invalid\/(?:trial|:item)|fixture title/);
});

test('handles deactivation with panel masks only after explicit opt-in and disconnects idempotently', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  const selected = { connection_id: created.output.connection_id };
  const connected = await fixture.run('connect', selected);
  assert.equal(connected.output.active, true, JSON.stringify(connected));
  const refused = await fixture.run('read', { ...selected, allow_deactivate: false });
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  assert.equal(refused.error.code, 'REST_ACTIVE_DEACTIVATE_REQUIRED');
  assert.equal(refused.effect_possible, false);
  assert.equal(fixture.rows[0].data.ConnectionStatus, 1);
  const read = await fixture.run('read', { ...selected, allow_deactivate: true });
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
  assert.equal(read.output.active, false);
  assert.equal(read.output.enabled.request_content_type, false);
  assert.equal(read.effect_possible, true);
  await fixture.run('connect', selected);
  const disconnected = await fixture.run('disconnect', selected);
  assert.equal(disconnected.output.status, 'off');
  assert.equal((await fixture.run('disconnect', selected)).effect_possible, false);
});

test('discards a REST draft after explicitly allowing deactivation of the active card', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid/saved' } });
  const selected = { connection_id: created.output.connection_id };
  assert.equal((await fixture.run('connect', selected)).output.active, true);
  const result = await fixture.run('cancel', {
    ...selected, allow_deactivate: true, settings: { base_url: 'https://example.invalid/trial' },
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.active, false);
  assert.equal(result.output.status, 'untested');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output.settings, created.output.settings);
  assert.equal(fixture.saves(), 1);
});

test('leaves the REST card active when a loading mask blocks the deactivation dialog', async () => {
  const fixture = restFixture({ blockDeactivation: true });
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  const selected = { connection_id: created.output.connection_id };
  assert.equal((await fixture.run('connect', selected)).output.active, true);
  const blocked = await fixture.run('read', { ...selected, allow_deactivate: true }, { cleanupComplete: false });
  assert.equal(blocked.status, 'AMBIGUOUS');
  assert.equal(blocked.error.code, 'REST_EDIT_UNAVAILABLE');
  assert.equal(fixture.rows[0].data.ConnectionStatus, 1);
});

test('refuses active REST reads before configuring and declines a late deactivation prompt', async () => {
  for (const [skipDeactivation, deactivationNo] of [[true, 'cancel'], [false, 'cancel'], [false, 'no']]) {
    const fixture = restFixture({ skipDeactivation, deactivationNo });
    const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
    const selected = { connection_id: created.output.connection_id };
    const row = fixture.rows[0];
    if (skipDeactivation) await fixture.run('connect', selected);
    else row.activateOnSelect = true;
    const before = fixture.configureClicks();
    const result = await fixture.run('read', selected);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'REST_ACTIVE_DEACTIVATE_REQUIRED');
    assert.equal(result.effect_possible, false);
    assert.equal(fixture.configureClicks() - before, skipDeactivation ? 0 : 1);
    assert.equal(fixture.deactivationRefusals(), skipDeactivation ? 0 : 1);
    assert.equal(row.data.ConnectionStatus, 1);
  }
});

test('preserves valid REST URLs and masks legacy credentials when the runner VM has no URL', async () => {
  const fixture = restFixture();
  const cleanURL = 'https://example.invalid/items?lang=en';
  const created = await fixture.run('create', { settings: { base_url: cleanURL } });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  assert.equal(created.output.settings.base_url, cleanURL);
  assert.equal(created.output.settings.title, 'REST: ' + cleanURL);
  assert.equal(created.output.example_url, cleanURL);
  const row = fixture.rows[0];
  const keys = ['access_token', 'token', 'api_key', 'password', 'passwd', 'secret', 'auth', 'key', 'sig', 'signature', 'credential'];
  const query = keys.map(key => '&' + key + '=fixture-query-' + key).join('');
  const url = 'https://fixture-user:fixture-pass@example.invalid/items?lang=en' + query + '#credential=fixture-hash';
  const title = 'REST: ' + url;
  Object.assign(row.config, { url, title, labelMode: false,
    params: [{ colName: 'key=fixture-param', colDataType: 5 }],
    comment: 'Bearer fixture-bearer; Basic fixture-basic; key="fixture inline"; passwd=fixture-passwd' });
  Object.assign(row.data, { Title: title, ConnectionPath: url, GeneratedTitle: false });

  const read = await fixture.run('read', { label: title });
  const selected = { connection_id: created.output.connection_id };
  const updated = await fixture.run('update', { ...selected, settings: { label_mode: 'auto' } });
  const tested = await fixture.run('test', selected);
  for (const result of [read, updated, tested]) {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(result.output), /fixture[- ]/);
    for (const key of keys) assert.ok(result.output.settings.base_url.includes(key + '=[redacted]'));
    assert.ok(result.output.example_url.includes(cleanURL));
    assert.ok(result.output.label.endsWith('#[redacted]'));
    assert.equal(result.output.settings.title, result.output.label);
    assert.deepEqual(result.output.settings.url_parameters, [{ name: 'key=[redacted]', type: 'string' }]);
    assert.doesNotMatch(JSON.stringify(fixture.journal), /fixture[- ]/);
  }
  assert.equal(updated.output.settings.label_mode, 'auto');
  assert.deepEqual(tested.output.tested_settings, tested.output.settings);
  assert.equal(row.config.url, url);

  const base_url = cleanURL + '&access_token=fixture-replacement';
  const patched = await fixture.run('update', { ...selected, settings: { base_url } });
  assert.equal(patched.status, 'SUCCEEDED', JSON.stringify(patched));
  assert.equal(patched.output.settings.base_url, cleanURL + '&access_token=[redacted]');
  assert.equal(row.config.url, base_url);
});

test('masks REST URL codes, camelCase credentials and token values in receipts', async () => {
  const fixture = restFixture();
  const base = 'https://example.invalid/api/:code';
  const created = await fixture.run('create', { settings: { base_url: base } });
  assert.equal(created.status, 'SUCCEEDED', JSON.stringify(created));
  const selected = { connection_id: created.output.connection_id };
  const row = fixture.rows[0];
  const fixtureSuffix = 'fixture'.repeat(3);
  const url = base + '?code=fixture-code&authKey=fixture-key&q=Bearer%20fixture-bearer&q=plain'
    + '&basic=Basic%20fixture-basic&client=sk-' + fixtureSuffix + '&git=glpat-' + fixtureSuffix
    + '#ghp_' + fixtureSuffix;
  const expected = base + '?code=[redacted]&authKey=[redacted]&q=[redacted]&q=plain'
    + '&basic=[redacted]&client=[redacted]&git=[redacted]#[redacted]';

  const cases = [
    [base + '?q=Bearer%20~synthetic-tilde-token#Bearer%20~synthetic-tilde-token', base + '?q=[redacted]#[redacted]'],
    [base + '?q=Basic%20synthetic~value#Bearer%20~synthetic-fragment', base + '?q=[redacted]#[redacted]'],
    [url, expected],
    [base + ';code=fixture-matrix', 'https://example.invalid/'],
  ];
  for (const [savedUrl, safeUrl] of cases) {
    const title = 'REST: ' + savedUrl;
    Object.assign(row.config, { url: savedUrl, title, comment: 'error code=6; Basic synthetic~value' });
    Object.assign(row.data, { Title: title, ConnectionPath: savedUrl });

    const result = await fixture.run('read', selected);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.label, 'REST: ' + safeUrl);
    assert.equal(result.output.settings.title, 'REST: ' + safeUrl);
    assert.equal(result.output.settings.base_url, safeUrl);
    assert.equal(result.output.example_url, safeUrl);
    assert.equal(result.output.settings.comment, 'error code=6; [redacted]');
  }
});

test('reports actual REST status and possible effects after a URL test', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
  const row = fixture.rows[0];
  const selected = { connection_id: created.output.connection_id };
  for (const [status, wire] of [['off', 2], ['untested', 0], ['error', 3]]) {
    row.data.ConnectionStatus = 2;
    row.statusAfterTest = wire;
    const outcome = await fixture.run('test', { ...selected, settings: { base_url: '' } });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.test_passed, false);
    assert.equal(outcome.output.status, status);
    assert.equal(outcome.effect_possible, status !== 'off');
    assert.equal(outcome.output.settings.base_url, 'https://example.invalid');
  }
  row.missingTestResult = true;
  const unconfirmed = await fixture.run('test', selected);
  assert.equal(unconfirmed.status, 'AMBIGUOUS');
  assert.equal(unconfirmed.effect_possible, true);
});

test('discards a draft after a failed REST test even when the wizard or grid queue is stuck', async () => {
  for (const stuckQueueOnTest of ['wizard', 'grid']) {
    const fixture = restFixture({ stuckQueueOnTest });
    const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid/saved' } });
    assert.equal(created.status, 'SUCCEEDED');
    const row = fixture.rows[0];
    const before = structuredClone(row.config);
    row.missingTestResult = true;

    const outcome = await fixture.run('test', { connection_id: created.output.connection_id,
      settings: { base_url: 'https://example.invalid/trial' } });

    assert.equal(outcome.status, 'AMBIGUOUS');
    assert.equal(outcome.error.code, 'REST_UNCONFIRMED');
    assert.deepEqual(row.config, before);
    assert.equal(fixture.saves(), 1);
  }
});

test('reports unexpected status changes when reading or discarding a draft', async () => {
  for (const action of ['read', 'cancel']) {
    const fixture = restFixture();
    const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' } });
    const row = fixture.rows[0];
    row.statusAfterClose = 3;
    row.data.ConnectionStatus = 2;
    const outcome = await fixture.run(action, { connection_id: created.output.connection_id });
    assert.equal(outcome.status, 'AMBIGUOUS');
    assert.equal(outcome.error.code, 'REST_UNCONFIRMED');
    assert.equal(outcome.effect_possible, true);
  }
});

test('waits for wizard queues, clears the timeout and verifies cancellation of URL, parameters and auth', async () => {
  const fixture = restFixture({ lock: true });
  const settings = { base_url: 'https://example.invalid/saved', timeout_ms: 2147483647,
    url_parameters: [{ name: 'saved', type: 'integer' }] };
  const created = await fixture.run('create', { settings, auth: { mode: 'basic', username: 'qa-user' } });
  assert.equal(created.status, 'SUCCEEDED');
  const target = { connection_id: created.output.connection_id };
  const cleared = await fixture.run('update', { ...target, settings: { timeout_ms: 0 } });
  assert.equal(cleared.output.settings.timeout_ms, 0);
  assert.equal(fixture.rows[0].config.timeout, null);
  const before = structuredClone(fixture.rows[0].config);
  const trial = { ...target, settings: { base_url: 'http://', url_parameters: [
    { name: 'trial', rename_from: 'saved' },
  ] }, auth: { mode: 'oauth' } };
  const cancelled = await fixture.run('cancel', trial);
  assert.equal(cancelled.status, 'SUCCEEDED');
  assert.equal(cancelled.output.label, cleared.output.label);
  assert.deepEqual(cancelled.output.settings, cleared.output.settings);
  assert.deepEqual(fixture.rows[0].config, before);
  assert.equal(fixture.saves(), 2);

  fixture.rows[0].corruptCachedTitle = true;
  const corrupt = await fixture.run('cancel', trial);
  assert.equal(corrupt.status, 'AMBIGUOUS');
  assert.equal(corrupt.error.code, 'REST_UNCONFIRMED');
});

test('reports exact saved settings and auth drift after cancel without exposing field values', async t => {
  for (const [field, auth] of [
    ['comment', { mode: 'none' }],
    ['username', { mode: 'basic', username: 'fixture-user-before' }],
    ['cert_path', { mode: 'client_cert_files', cert_path: '/demo/before.crt', key_path: '/demo/before.key' }],
    ['key_path', { mode: 'client_cert_files', cert_path: '/demo/before.crt', key_path: '/demo/before.key' }],
  ]) {
    await t.test(field, async () => {
      const fixture = restFixture();
      const created = await fixture.run('create', { settings: {
        base_url: 'https://example.invalid/saved', comment: 'Bearer fixture-before',
      }, auth });
      const row = fixture.rows[0];
      const changed = 'Bearer fixture-after';
      row.config.auth.password = 'fixture-unread-password';
      row.config.auth.token = 'fixture-unread-token';
      row.config.auth.key_password = 'fixture-unread-key';
      row.onDiscard = config => { (field === 'comment' ? config : config.auth)[field] = changed; };
      const result = await fixture.run('cancel', { connection_id: created.output.connection_id,
        settings: { base_url: 'https://example.invalid/trial' } });
      assert.equal(result.status, 'AMBIGUOUS', field + ' ' + JSON.stringify(result));
      assert.equal(result.effect_possible, true, field);
      assert.deepEqual(result.output, {});
      assert.equal(fixture.secretsRead(), 0);
      assert.doesNotMatch(JSON.stringify({ result, journal: fixture.journal }), /fixture-(?:before|after|unread)/);
    });
  }
});

test('primes redaction, never reads the OAuth field, and cleans up a failed secret fill', async t => {
  const key = 'LOGINOM_REST_SECRET_FIXTURE_OAUTH';
  const old = process.env[key], value = 'fixture-value-env';
  process.env[key] = value;
  t.after(() => {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  });
  const request = { settings: { base_url: 'https://example.invalid' }, auth: { mode: 'oauth', token_ref: { env: key } } };
  const fixture = restFixture();
  const outcome = await fixture.run('create', request);
  assert.equal(outcome.output.auth.secret_applied, true, JSON.stringify(outcome));
  assert.equal(fixture.rows[0].config.auth.token, value);
  const selected = { connection_id: outcome.output.connection_id };
  const read = await fixture.run('read', selected);
  assert.equal(read.output.auth.auth_mode, 'oauth');
  assert.equal(fixture.secretsRead(), 0);
  assert.ok(!fixture.redactor.text(value).includes(value));
  assert.ok(!JSON.stringify({ outcome, read, journal: fixture.journal }).includes(value));

  const failed = restFixture({ refuseFill: true });
  const result = await failed.run('create', request);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'REST_AUTH_SECRET_FILL_FAILED');
  assert.equal(failed.rows.length, 0);
  assert.ok(!JSON.stringify({ result, journal: failed.journal }).includes(value));

  const trial = restFixture();
  const blank = await trial.run('create', { settings: request.settings });
  for (const action of ['cancel', 'test']) {
    const outcome = await trial.run(action, { connection_id: blank.output.connection_id, auth: request.auth });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(outcome.output.auth.auth_mode, 'none');
    assert.equal(outcome.output.auth.secret_applied, false);
    assert.equal(trial.rows[0].config.auth.token, '');
    assert.ok(!JSON.stringify({ outcome, journal: trial.journal }).includes(value));
  }
});

test('synchronizes URL parameter membership, types and order and preserves replace-mode names', async () => {
  const fixture = restFixture();
  const base_url = 'https://example.invalid/:alpha/:beta';
  const create = await fixture.run('create', { settings: { base_url, url_parameters: [
    { name: 'first', type: 'integer' }, { name: 'second', type: 'boolean' }, { name: 'removed' },
  ] } });
  assert.equal(create.status, 'SUCCEEDED', JSON.stringify(create));
  assert.deepEqual(create.output.settings.url_parameters, [
    { name: 'first', type: 'integer' }, { name: 'second', type: 'boolean' }, { name: 'removed', type: 'string' },
  ]);
  const target = { connection_id: create.output.connection_id };
  const ordered = [{ name: 'second', type: 'real' }, { name: 'first', type: 'integer' }];
  const moved = await fixture.run('update', { ...target, settings: { url_param_mode: 'segments', url_parameters: ordered } });
  assert.deepEqual(moved.output.settings.url_parameters, ordered, JSON.stringify(moved));
  const extracted = [{ name: 'beta', type: 'integer' }, { name: 'alpha', type: 'variant' }];
  const replace = await fixture.run('update', { ...target, settings: {
    url_param_mode: 'replace', extract_url_params: true, url_parameters: extracted,
  } });
  assert.deepEqual(replace.output.settings.url_parameters, extracted, JSON.stringify(replace));
  const refused = await fixture.run('update', { ...target, settings: { url_parameters: [{ name: 'extra' }] } });
  assert.equal(refused.status, 'NOT_APPLIED', JSON.stringify(refused));
  const read = await fixture.run('read', target);
  assert.deepEqual(read.output.settings.url_parameters, extracted);
});

test('renames typed URL parameters in place and moves rows in both directions', async () => {
  const fixture = restFixture();
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid',
    url_parameters: [{ name: 'b', type: 'integer' }, { name: 'a', type: 'boolean' }, { name: 'q' }] } });
  const target = { connection_id: created.output.connection_id };
  const changes = () => fixture.paramActions.splice(0);
  changes();
  const up = await fixture.run('update', { ...target, settings: { url_parameters: [
    { name: '1имя', rename_from: 'a' }, { name: '$last', rename_from: 'b' }, { name: 'q' },
  ] } });
  assert.deepEqual(up.output.settings.url_parameters, [
    { name: '1имя', type: 'boolean' }, { name: '$last', type: 'integer' }, { name: 'q', type: 'string' },
  ]);
  assert.deepEqual(changes(), ['up']);
  const down = await fixture.run('update', { ...target, settings: { url_param_mode: 'segments', url_parameters: [
    { name: '$last', type: 'integer' }, { name: 'q' }, { name: '1имя', type: 'boolean' },
  ] } });
  assert.deepEqual(down.output.settings.url_parameters.map(row => row.name), ['$last', 'q', '1имя']);
  assert.deepEqual(changes(), ['down', 'down']);
});

test('waits for asynchronous extraction without an explicit parameter list', async () => {
  const fixture = restFixture();
  const outcome = await fixture.run('create', { settings: {
    base_url: 'https://example.invalid/:alpha/:beta', url_param_mode: 'replace', extract_url_params: true,
  } });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.settings.url_parameters, [
    { name: 'alpha', type: 'string' }, { name: 'beta', type: 'string' },
  ]);
});

test('resets a custom title and waits for the URL example before finishing', async () => {
  const fixture = restFixture({ deferExample: true });
  const created = await fixture.run('create', { settings: {
    base_url: 'https://example.invalid/original', label_mode: 'custom', title: 'custom title',
  } });
  const base_url = 'https://example.invalid/updated';
  const outcome = await fixture.run('update', {
    connection_id: created.output.connection_id, refresh_title: true, settings: { base_url, refresh_example: true },
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.settings.label_mode, 'custom');
  assert.equal(outcome.output.settings.title, 'REST-сервис');
  assert.equal(outcome.output.example_url, base_url);
});

test('omitted secret fields survive auth edits and explicit none cleanup clears all retained fields', async t => {
  const variable = 'LOGINOM_REST_SECRET_FIXTURE_AUTH';
  const old = process.env[variable];
  process.env[variable] = 'fixture-auth-value';
  t.after(() => {
    if (old === undefined) delete process.env[variable];
    else process.env[variable] = old;
  });
  const fixture = restFixture();
  const ref = { env: variable };
  const created = await fixture.run('create', { settings: { base_url: 'https://example.invalid' },
    auth: { mode: 'basic', username: 'fixture user', password_ref: ref } });
  assert.equal(created.output.auth.username_set, true, JSON.stringify(created));
  const select = { connection_id: created.output.connection_id };
  const updated = await fixture.run('update', { ...select, auth: { mode: 'basic', username: 'another user' } });
  assert.equal(updated.output.auth.secret_applied, false, JSON.stringify(updated));
  assert.equal(fixture.rows[0].config.auth.password, 'fixture-auth-value');
  await fixture.run('update', { ...select, auth: { mode: 'oauth', token_ref: ref } });
  const files = await fixture.run('update', { ...select, auth: { mode: 'client_cert_files',
    cert_path: '/demo/client.crt', key_path: '/demo/client.key', key_password_ref: ref } });
  assert.equal(files.output.auth.client_cert_configured, true, JSON.stringify(files));
  const cleared = await fixture.run('update', { ...select, auth: { mode: 'none', clear_auth_fields: true } });
  assert.equal(cleared.output.auth.auth_mode, 'none', JSON.stringify(cleared));
  assert.deepEqual(fixture.rows[0].config.auth, {
    mode: 0, username: '', password: '', token: '', cert_path: '', key_path: '', key_password: '',
  });
  assert.equal(fixture.secretsRead(), 0);
  assert.doesNotMatch(JSON.stringify(fixture.journal), /another user|client\.(crt|key)|fixture-auth-value/);
});
