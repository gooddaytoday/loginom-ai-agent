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
const derivedId = '00000000-0000-4000-8000-000000000003';
const consumerId = '00000000-0000-4000-8000-000000000004';
const sqliteNodeId = '00000000-0000-4000-8000-000000000005';
const sqliteConnectionId = '00000000-0000-4000-8000-000000000006';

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

function bigQueryFixture({ systemTrust = false, reject = false, active = false, delayed = false, boundProject = false,
  derived = false, consumer = false, unlinked = false, empty = false, replaceable = false, deleteReference = false,
  orphaned = false, importWorkflow = false, exportMapping, originMarker, paletteRoute = false,
  sourceStatus = empty ? 0 : 2, sourceRunning = false } = {}) {
  const f = createStudioFixture();
  const { document, globals, pkg, workflow, controller, components } = f;
  const prefix = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const graphWizard = derived || consumer || originMarker;
  const F = prefix + (graphWizard ? ';WizrdMCF' : ';WizardModelConnectionForm');
  const W = F + ';BigQueryODBCUniDACDBConnectionWizard';
  const C = prefix + ';ConnectionsViewWizard';
  const model = controller.FController;
  model.FDiagram = {};
  const connections = {};
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;

  const handlers = new Map(), writes = [];
  let importSettings = { sqlMode: false, ignoreErrors: false, query: '' };
  let savedExportMode = exportMapping === 'empty' ? 0 : 5;
  let editQuery;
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
  if (empty) Object.assign(saved, { project: '', key_path: '', label: 'BigQuery' });
  let projectVariable = boundProject ? 'VarPath ( synthetic-project )' : null;
  const data = {
    Data: { Guid: request.connection_id }, Title: saved.label, ConnectionPath: saved.project,
    Group: 'BigQuery', IconCls: 'bg-vendor-icon-bigqueryodbcunidacdbconnection', ConnectionStatus: active ? 1 : 0,
    GeneratedTitle: true,
  };
  const nodeData = { Vendor: { Guid: request.connection_id }, Status: sourceStatus };
  class ConnectionReference {}
  const derivedNode = Object.assign(deleteReference || originMarker === 'reference' ? new ConnectionReference() : {},
    { FGuid: derivedId, FCell: {}, data: nodeData, FIconCls: data.IconCls, FRunning: sourceRunning, GetData: () => nodeData });
  const consumerNode = { FGuid: consumerId, FCell: {}, data: {},
    FIconCls: consumer === 'export' ? 'bg-vendor-icon-dbexport' : 'bg-vendor-icon-dbimport' };
  const record = { data };
  const neighbor = { data: { ...data, Data: { Guid: '00000000-0000-4000-8000-000000000002' }, ConnectionStatus: 0 } };
  let selection = [], openings = 0, tick = Date.now(), index = 0, loadUntil = 0, mask;
  const row = add(listRoot, C + ';row', '', () => { selection = [record]; });
  const neighborRow = add(listRoot, C + ';neighbor', '', () => { selection = [neighbor]; });
  view.Store = { getCount: () => 2, getRange: () => [record, neighbor], isFiltered: () => false, isLoading: () => false };
  view.ListView = {
    el: { dom: listRoot }, getNode: item => item === record ? row : neighborRow,
    getRecord: node => node === row ? record : node === neighborRow ? neighbor : null,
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
  const simba = 'ODBC-драйвер "Simba ODBC Driver for Google BigQuery 64-bit" для подключения к BigQuery не установлен. '
    + 'Диагностика: test-diagnostic.json';
  const names = {
    project: 'pedDatabasePath', label_mode: 'cbxConnectionTitleMode', label: 'fldLabel', comment: 'fldDescription',
    email: 'pedEmail', key_path: 'pedKeyFilePath', ca_path: 'pedSSLCA', system_trust: 'pedUseSystemTrustStore',
    google_drive: 'pedIsRequestGoogleDrive', quote_names: 'pedQuotedObjectNames', clear_pool: 'pedClearPoolOnDeactivate',
    single_session: 'pedSingleConnectionMode', busy_timeout: 'pedBusyTimeout',
  };
  function open() {
    if (!graphWizard) assert.deepEqual(selection, [record]);
    openings++;
    const draft = { ...saved };
    let variableCaption = projectVariable;
    const shell = f.addWizard(F);
    if (!importWorkflow && !exportMapping) shell.className = 'bg-mask-message';
    if (delayed) {
      loadUntil = tick + 240;
      mask = f.addElement(shell, 'div', { className: 'x-mask-msg' });
    }
    const panel = add(shell, W);
    const heading = add(shell, F + ';cardWizardPanel;p.h;p.t',
      importWorkflow ? 'Импорт из базы данных' : exportMapping ? 'Настройка входных столбцов' : 'BigQuery (параметры подключения)');
    const node = consumer ? consumerNode : derivedNode;
    const parent = graphWizard ? { ParentNode: workflow, FGuid: node.FGuid, FModelNode: node.data }
      : { ParentNode: connections, FConnectionNode: data.Data, Guid: data.Data.Guid };
    const wizard = Object.assign(new globals.bg.app.WizardTreeNode(), { ParentNode: parent });
    navigate(wizard, { FView: { el: { dom: shell } }, FModelNode: graphWizard ? node.data : data.Data });
    const close = () => {
      shell.remove();
      selection = [];
      if (graphWizard) navigate(workflow, model);
      else toList();
    };
    add(panel, W + ';btnTestConnection', 'Тестировать', () => {
      writes.push('test-wizard:' + draft.comment);
      msg('Loginom 7.4.2', 'Ошибка проверки подключения ' + simba, [['ok', 'OK', () => {}]]);
    });
    add(shell, F + ';btnExecute', 'Подключить', () => { writes.push('connect-wizard'); close(); });
    add(shell, F + ';btnClose', 'Закрыть', () => msg('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', [
      ['no', 'Нет', () => {}], ['yes', 'Да', close],
    ]));
    if (consumer) {
      const base = F + ({ export: ';DBExportParamsWizard', sql_script: ';SQLScriptQueryWizard' }[consumer] ?? ';DBImportWizard');
      const importer = add(shell, base);
      const connection = add(importer, base + ';edtConnection');
      const missing = !links.length || orphaned;
      Object.assign(native(connection), { disabled: true, readOnly: true,
        getValue: () => missing ? consumer === 'export' ? 'Нет подключения к базе данных' : ''
          : empty ? 'Не активировано' : saved.project });
      const activate = add(importer, base + ';btnConnect', 'Подключить', () => assert.fail('Unexpected connection'));
      if (missing && consumer !== 'export') {
        native(activate).disabled = true;
        add(importer, base + ';lblNoDBConnection', 'Нет подключения к базе данных');
      }
      panel.remove();
      if (consumer === 'sql_script') {
        const args = add(importer, base + ';pnlArguments');
        let current = { title: 'Поля входного набора' };
        native(args).getActiveTab = () => current;
        add(args, base + ';tabFields', current.title, () => {}, { className: 'x-tab' });
        add(args, base + ';tabVariables', 'Переменные', () => {
          current = { title: 'Переменные' };
          writes.push('script-variables');
        }, { className: 'x-tab' });
        for (const [field, initial] of Object.entries({
          pedRun4EachRow: true, pedSplitQuery: true, pedTimeout: -1, pedSilentActivation: false, pedTransactionBlockSize: 0,
        })) {
          const entry = add(importer, base + ';' + field);
          const control = add(entry, base + ';' + field + ';ValueControl');
          let value = initial;
          native(control).getValue = () => value;
          if (typeof value === 'boolean') add(control, base + ';' + field + ';ValueControl;DisplayEl', '', () => {
            writes.push(field);
            value = !value;
          });
        }
        return;
      }
      if (consumer === 'export') {
        const first = add(shell, F + ';' + (exportMapping ? 'TuneDataSourceInputPortWizard' : 'FixtureInputFields'));
        importer.style.display = 'none';
        let current = native(first);
        const view = controller.FController;
        class DBExportParamsWizard {}
        view.FWizardItems = [{ FWizard: new DBExportParamsWizard() }];
        view.FCardLayout = { getActiveItem: () => current };
        let variableMode = false, bound = '';
        let mode = savedExportMode;
        const next = add(shell, F + ';btnNext', 'Далее', () => {
          if (exportMapping && current === native(importer)) {
            importer.remove();
            const mapping = add(shell, F + ';DBExportMappingWizard');
            current = native(mapping);
            heading.textContent = 'Укажите соответствие исходных столбцов полям таблицы';
            return;
          }
          if (exportMapping && !first.isConnected) {
            if (exportMapping === 'empty') {
              const error = add(shell, F + ';btnError', '', () =>
                msg('Loginom 7.4.2', 'Не указано ни одного соответствия с источником данных',
                  [['ok', 'OK', () => error.remove()]]));
              return;
            }
            next.remove();
            current.el.dom.remove();
            add(shell, F + ';DoneWizard');
            heading.textContent = 'Описание узла';
            add(shell, F + ';btnDone', 'Готово', () => {
              savedExportMode = mode;
              writes.push('apply-export');
              close();
            });
            return;
          }
          if (current === native(importer)) {
            assert.equal(bound, 'ExportTypeVar ( 5 )');
            writes.push('export-validate');
            const error = add(shell, F + ';btnError', '', () =>
              msg('Loginom 7.4.2', 'Операция обновления записей по ключу не поддерживается текущей базой данных',
                [['ok', 'OK', () => { error.remove(); }]]));
            return;
          }
          writes.push('export-next');
          importer.style.display = '';
          first.remove();
          current = native(importer);
          if (exportMapping) heading.textContent = 'Экспорт в базу данных';
        });
        const sqlite = links[0]?.FSourcePort.parent.FGuid === sqliteNodeId;
        const group = add(importer, base + ';rbgExportType');
        for (let i = 0; i < 6; i++) {
          const tid = base + ';rbgExportType;radiofield' + (i ? '-' + i : '');
          const button = add(group, tid);
          native(button).getValue = () => !missing && !variableMode && mode === i;
          Object.defineProperty(native(button), 'disabled', { get: () => missing || variableMode || i === (sqlite ? 2 : 5) });
          add(button, tid + ';DisplayEl', '', () => {
            assert.notEqual(i, 5);
            writes.push('export-draft-' + i);
            mode = i;
          });
        }
        for (const name of ['btnCreateTable', 'pedMaxParamSets', 'pedRecordCountForCommit']) {
          native(add(importer, base + ';' + name)).disabled = true;
        }
        const varBase = base + ';pedExportType';
        const local = add(importer, varBase + ';VariableControl');
        local.style.display = 'none';
        const sw = add(importer, varBase + ';SwitchButton', '', () => {
          variableMode = !variableMode;
          native(sw).pressed = variableMode;
          local.style.display = variableMode ? '' : 'none';
          if (!variableMode) mode = 0;
        });
        native(sw).pressed = false;
        const combo = native(local);
        combo.getRawValue = () => bound;
        combo.getValue = () => assert.fail('Variable thenable must not be read');
        add(local, varBase + ';VariableControl;trg_picker', '', () => {
          const menu = add(document.body, varBase + ';VariableControl;boundlist', '', undefined, { className: 'x-menu' });
          const choice = { data: { field2: 'ExportTypeVar ( 5 )' } };
          const item = add(menu, varBase + ';VariableControl;boundlist;ExportTypeVar', '', () => {
            bound = choice.data.field2;
            combo.isExpanded = false;
            menu.remove();
          });
          Object.assign(combo, { isExpanded: true, getPicker: () => native(menu), getStore: () => ({
            isLoading: () => false, getCount: () => 1, getRange: () => [choice],
          }) });
          Object.assign(native(menu), { getNode: () => item, getRecord: () => choice });
        });
        return;
      }
      const table = add(importer, base + ';rbTable');
      const sql = add(importer, base + ';rbSQL');
      let { sqlMode, ignoreErrors, query } = importSettings;
      const mountQuery = () => {
        const editor = add(add(importer, base + ';cmpQueryCM'), base + ';fixture-editor', '', () => {
          document.activeElement = editor;
          editQuery = value => { query = value; };
        }, { className: 'CodeMirror' });
        editor.CodeMirror = { getValue: () => query, getOption: () => false };
      };
      const ignore = add(importer, base + ';pedSilentActivation;ValueControl');
      native(ignore).getValue = () => ignoreErrors;
      add(ignore, base + ';pedSilentActivation;ValueControl;DisplayEl', '', () => {
        ignoreErrors = !ignoreErrors;
        writes.push('ignore-draft');
      });
      native(table).getValue = () => !sqlMode;
      native(sql).getValue = () => sqlMode;
      Object.defineProperty(native(sql), 'checked', { get: () => sqlMode });
      if (sqlMode) mountQuery();
      add(sql, base + ';rbSQL;DisplayEl', '', () => {
        writes.push('sql-draft');
        sqlMode = true;
        mountQuery();
      });
      if (importWorkflow) {
        const applyMask = () => {
          shell.classList.add('bg-mask-message');
          loadUntil = tick + 240;
          mask = { remove: () => shell.classList.remove('bg-mask-message') };
        };
        const next = add(shell, F + ';btnNext', 'Далее', () => {
          assert.ok(!shell.classList.contains('bg-mask-message'));
          applyMask();
          if (importer.isConnected) {
            importer.remove();
            add(shell, F + ';ColumnsMappingEngineOutputPortWizard');
            heading.textContent = 'Настройка соответствия между столбцами';
            return;
          }
          next.remove();
          add(shell, F + ';DoneWizard');
          heading.textContent = 'Описание узла';
          add(shell, F + ';btnDone', 'Готово', () => {
            assert.ok(!shell.classList.contains('bg-mask-message'));
            writes.push('apply-import');
            importSettings = { sqlMode, ignoreErrors, query };
            const tab = add(document.body, prefix, '', undefined, { className: 'bg-mask-message' });
            loadUntil = tick + 240;
            mask = { remove: () => tab.remove() };
            close();
          });
        });
      }
      return;
    }
    add(shell, F + ';btnDone', 'Готово', () => {
      writes.push('done');
      if (empty && !draft.project && !draft.key_path) {
        const detail = add(shell, F + ';btnError', '', () => msg('Loginom 7.4.2',
          'Не указана строка подключения. Не указан путь к файлу секретного ключа',
          [['ok', 'OK', () => { detail.remove(); }]]));
        return;
      }
      if (reject) {
        add(shell, F + ';btnError', '', () => msg('Loginom 7.4.2',
          'В процессе обработки возникли исключения. Файл сертификата bq-private-placeholder.pem не найден', [['ok', 'OK', () => {}]]));
        return;
      }
      Object.assign(saved, draft, { ca_path: draft.system_trust ? saved.ca_path : draft.ca_path });
      projectVariable = variableCaption;
      Object.assign(data, { Title: saved.label, ConnectionPath: saved.project, GeneratedTitle: saved.label_mode });
      close();
    });
    for (const [name, editor] of Object.entries(names)) {
      const fieldTid = W + ';' + editor + (editor.startsWith('ped') ? ';ValueControl' : '');
      const field = add(panel, fieldTid);
      const cmp = native(field);
      if (name === 'project' && (derived || boundProject)) {
        const base = W + ';' + editor;
        const variable = add(panel, base + ';VariableControl');
        const combo = native(variable);
        combo.getRawValue = () => variableCaption ?? '';
        combo.getValue = () => assert.fail('Variable thenable must not be read');
        const refresh = pressed => {
          native(switcher).pressed = pressed;
          field.className = pressed ? 'x-hidden-offsets' : '';
          variable.className = pressed ? '' : 'x-hidden-offsets';
        };
        const switcher = add(panel, base + ';SwitchButton', '', () => {
          const pressed = !native(switcher).pressed;
          if (!pressed && variableCaption) draft.project = 'synthetic-project';
          if (!pressed) variableCaption = null;
          refresh(pressed);
        });
        refresh(Boolean(variableCaption));
        add(variable, base + ';VariableControl;trg_picker', '', () => {
          const picker = add(document.body, base + ';VariableControl;boundlist', '', undefined, { className: 'x-menu' });
          const choice = { data: { field2: 'VarPath ( synthetic-project )' } };
          const item = add(picker, base + ';VariableControl;boundlist;VarPath', '', () => {
            variableCaption = choice.data.field2;
            combo.isExpanded = false;
            picker.remove();
          });
          Object.assign(combo, { isExpanded: true, getPicker: () => native(picker), getStore: () => ({
            isLoading: () => false, getCount: () => 1, getRange: () => [choice],
          }) });
          Object.assign(native(picker), { getNode: () => item, getRecord: () => choice });
        });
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
  add(listRoot, C + ';tbrActions;btnTestConnection', 'Тестировать', () => {
    assert.deepEqual(selection, [record]);
    writes.push('test-list');
    data.ConnectionStatus = 3;
    msg('Loginom 7.4.2', 'Ошибка проверки подключения ' + simba, [['ok', 'OK', () => {}]]);
  });
  add(listRoot, C + ';btnTable');
  if (paletteRoute) {
    const root = add(document.body, prefix + ';ModelForm;pnlConnections');
    let selected = [];
    const group = { data: { text: 'Текущий модуль' } };
    const leaf = { data: { Title: 'Fixture source', node: data.Data, leaf: true }, parentNode: group, isLeaf: () => true };
    group.cascadeBy = callback => [group, leaf].forEach(callback);
    const treeRoot = { childNodes: [group], cascadeBy: group.cascadeBy };
    const row = add(root, prefix + ';ModelForm;pnlConnections;row', '', ({ button }) => {
      selected = [leaf];
      if (button !== 'right') return;
      const menu = add(document.body, 'mn', '', undefined, { className: 'x-menu' });
      native(menu).ownerCmp = native(root);
      add(menu, 'mn;mniSetupConnection', 'Настроить', () => {
        menu.remove();
        toList();
        selection = [record];
        open();
      });
    });
    const render = { getNode: value => value === leaf && row, getRecord: value => value === row && leaf };
    const tree = Object.assign(native(root), {
      getStore: () => ({ getRoot: () => treeRoot }), getView: () => render,
      getSelectionModel: () => ({ getSelection: () => selected,
        select: records => { selected = records; }, deselectAll: () => { selected = []; } }),
    });
    model.Items = { pnlConnections: tree, pnlVendorsAccordeon: { collapsed: false },
      pnlConnectionsContainer: { collapsed: false } };
  }
  let linkMouse, links;
  if (graphWizard) {
    const base = prefix + ';ModelForm';
    const canvas = add(document.body, base + ';cmpDiagram');
    native(add(document.body, base + ';btnWorkFlow')).pressed = true;
    add(document.body, base + ';btnSetup', 'Настроить', open);
    const graph = { container: canvas, getSelectionCells: () => deleteReference && !links.length ? []
      : [deleteReference || !consumer ? derivedNode.FCell : consumerNode.FCell] };
    const from = { parent: derivedNode, FType: 1, FSubType: 6, FGuid: 'port-from', FCell: { parent: derivedNode.FCell, id: 'from' } };
    if (orphaned) {
      from.FSubType = 0;
      delete nodeData.Vendor;
    }
    const to = { parent: consumerNode, FType: 0, FSubType: 6, FGuid: 'port-to', FCell: { parent: consumerNode.FCell, id: 'to' } };
    derivedNode.FPorts = [{ FCollection: [from] }];
    consumerNode.FPorts = [{ FCollection: [to] }];
    const link = { FGuid: 'link-1', FSourcePort: from, FTargetPort: to, FCell: { source: from.FCell, target: to.FCell } };
    links = consumer && !unlinked ? [link] : [];
    const nodes = consumer ? [derivedNode, consumerNode] : [derivedNode];
    let sqliteLink;
    if (replaceable) {
      const old = { FGuid: sqliteNodeId, FCell: {}, FIconCls: 'bg-vendor-icon-sqliteunidacdbconnection',
        data: { Vendor: { Guid: sqliteConnectionId } } };
      const port = { parent: old, FGuid: 'old-port', FType: 1, FSubType: 6, FCell: { parent: old.FCell, id: 'sqlite-from' } };
      old.FPorts = [{ FCollection: [port] }];
      nodes.push(old);
      sqliteLink = { FGuid: 'old-link', FSourcePort: port, FTargetPort: to, FCell: { source: port.FCell, target: to.FCell } };
      links = [sqliteLink];
    }
    Object.assign(model.FDiagram, { FmxGraph: graph, FNodes: { FCollection: nodes },
      FLinks: { FCollection: links } });
    if (originMarker) {
      if (originMarker === 'reference') {
        delete nodeData.Vendor;
        nodeData.SourceNode = data.Data;
      }
      const base = prefix + ';Graph;fixture-derived';
      const drawing = add(canvas, base);
      graph.view = { getState: cell => cell === derivedNode.FCell ? { shape: { node: drawing } } : null };
      add(canvas, base + (originMarker === 'reference' ? ';ReferenceInfo' : ';InheritanceInfo'), '', () => {
        toList();
        selection = [record];
        writes.push('open-source');
      });
    }
    if (deleteReference) {
      delete nodeData.Vendor;
      nodeData.SourceNode = data.Data;
      add(document.body, base + ';btnRemoveSelected', '', () =>
        msg('Подтвердить', 'Удалить выделенный узел?', [['yes', 'Удалить', () => {
          nodes.splice(nodes.indexOf(derivedNode), 1);
          links.splice(0, links.length);
          writes.push('delete-reference');
        }]]));
    }
    if (consumer) {
      const output = add(canvas, prefix + ';Graph;fixture-derived;' + (orphaned ? 'Output_Undefined-0' : 'Output_Connection-0'));
      const sqliteOutput = sqliteLink && add(canvas, prefix + ';Graph;fixture-sqlite;Output_Connection-0');
      const input = add(canvas, prefix + ';Graph;fixture-import;Input_Connection-0');
      canvas.rect = { x: 0, y: 0, width: 800, height: 600 };
      output.rect = { x: 250, y: 220, width: 12, height: 12 };
      if (sqliteOutput) sqliteOutput.rect = { x: 250, y: 280, width: 12, height: 12 };
      input.rect = { x: 500, y: 220, width: 12, height: 12 };
      graph.view = { getState: cell => ({ shape: {
        node: cell === from.FCell ? output : cell === sqliteLink?.FSourcePort.FCell ? sqliteOutput : input,
      } }) };
      const handler = { reset: () => { handler.first = null; } };
      graph.connectionHandler = handler;
      model.FDiagram.FValidatedConnectionsCache = { FCache: { from: { to: true }, 'sqlite-from': { to: true } } };
      let pointer;
      linkMouse = {
        async move(x, y) {
          pointer = document.elementFromPoint(x, y);
          if (graph.isMouseDown) handler.marker = { validState: { cell: pointer === input ? to.FCell : null } };
        },
        async down() {
          assert.ok(pointer === output || pointer === sqliteOutput);
          graph.isMouseDown = true;
          handler.previous = { cell: pointer === output ? from.FCell : sqliteLink.FSourcePort.FCell };
          handler.first = {};
        },
        async up() {
          if (handler.first && pointer === input) {
            writes.push('link-consumer');
            links.splice(0, links.length, handler.previous.cell === from.FCell ? link : sqliteLink);
          }
          handler.reset();
          graph.isMouseDown = false;
        },
      };
    }
    globals.bg.IBGVendorInfo = {};
    globals.bg.TBGModelNodeStatus = { mnsNotInitialized: 0, mnsInactive: 2, mnsActive: 4 };
    globals.safeCast = value => value;
    if (derived) {
      globals.bg.app.ModelForm.prototype.OnResetConfiguration = async function () {
        assert.equal(this, model);
        writes.push('reset-derived');
        saved.project = 'base-project';
        saved.label = 'base-project';
      };
      model.FNodeContextMenu = { getComponent: name => name === 'mniResetConfiguration' && {
        handler: model.OnResetConfiguration, scope: model, disabled: false,
      } };
    }
  }
  navigate(workflow, model);
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.Ext.Ajax = { isLoading: () => tick < loadUntil };
  const page = {
    mouse: linkMouse,
    keyboard: {
      async press(key) { assert.equal(key, 'ControlOrMeta+a'); assert.ok(editQuery); },
      async insertText(value) { assert.ok(editQuery); editQuery(value); },
    },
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
      const click = async options => { if (!options.trial) await handlers.get(locate())(options); };
      return { click, dblclick: click, fill: async value => { locate().value = value; }, press: async key => {
        const node = locate();
        await handlers.get(node)({ key, value: node.value });
      } };
    },
  };
  const journal = [];
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { saved, writes, journal, data, neighbor: neighbor.data, openings: () => openings, async run(args) {
    const result = await runtime.runStudioOp(findStudioOp('dock_connection_bigquery'),
      { ...request, operation_id: 'bq-' + ++index, ...args });
    assert.equal(result.cleanup_complete, true, JSON.stringify(result));
    assert.equal(controller.Node.data.node, workflow);
    return result;
  } };
}

test('explicit list test reports the selected BigQuery row’s Simba error without exposing details', async () => {
  const f = bigQueryFixture();
  const outcome = await f.run({ action: 'test', scope: 'list', allow_network: true });
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.effect_possible, true);
  assert.equal(outcome.output.network_result, 'simba_driver_missing');
  assert.equal(outcome.output.status, 'error');
  assert.deepEqual(f.writes, ['test-list']);
  assert.equal(f.neighbor.ConnectionStatus, 0);
  assert.doesNotMatch(JSON.stringify([outcome, f.journal]), /test-diagnostic/);
});

test('wizard test observes Simba while discarding and reopening the edited draft', async () => {
  const f = bigQueryFixture();
  const result = await f.run({ action: 'test', scope: 'wizard', allow_network: true, settings: { comment: 'draft' } });
  assert.equal(result.output.network_result, 'simba_driver_missing');
  assert.equal(result.output.status, 'untested');
  assert.equal(result.output.settings.comment, 'demo');
  assert.deepEqual(f.writes, ['comment', 'test-wizard:draft']);
  assert.equal(f.openings(), 2);
});

test('wizard test applies an explicit comment after the native error without claiming activation', async () => {
  const f = bigQueryFixture();
  const outcome = await f.run({ action: 'test', scope: 'wizard', allow_network: true, after_test_comment: 'after test' });
  assert.equal(outcome.output.network_result, 'simba_driver_missing');
  assert.equal(outcome.output.settings_applied, true);
  assert.equal(outcome.output.status, 'untested');
  assert.equal(outcome.output.settings.comment, 'after test');
  assert.deepEqual(f.writes, ['test-wizard:demo', 'comment', 'done']);
});

test('wizard Connect returns unverified after native closure and rereads the inactive card', async () => {
  const f = bigQueryFixture();
  const result = await f.run({ action: 'connect', scope: 'wizard', allow_network: true });
  assert.equal(result.output.network_result, 'closed_unverified');
  assert.equal(result.output.status, 'untested');
  assert.equal(result.output.settings.comment, 'demo');
  assert.equal(f.openings(), 2);
  assert.deepEqual(f.writes, ['connect-wizard']);
});

test('wizard Connect can observe the two validation errors first and distinguish later unverified closure', async () => {
  const f = bigQueryFixture({ empty: true });
  const result = await f.run({ action: 'connect', scope: 'wizard', allow_network: true, validate_before_connect: true });
  assert.equal(result.output.validation_code, 'BIGQUERY_STUDIO_PROJECT_AND_KEY_REQUIRED');
  assert.equal(result.output.network_result, 'closed_unverified');
  assert.equal(result.output.status, 'untested');
  assert.deepEqual(f.writes, ['done', 'connect-wizard']);
});

test('derived BigQuery settings are applied through the selected node wizard and read back', async () => {
  const f = bigQueryFixture({ derived: true });
  const result = await f.run({ node_id: derivedId, settings: { project: 'derived-project', quote_names: false } });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.node_id, derivedId);
  assert.equal(result.output.settings.project, 'derived-project');
  assert.equal(result.output.settings.quote_names, false);
  assert.deepEqual(f.writes, ['project', 'quote_names', 'done']);
  assert.equal(f.openings(), 2);
});

test('derived BigQuery binds a named project variable and restores its literal through the native switch', async () => {
  const f = bigQueryFixture({ derived: true });
  const bound = await f.run({ node_id: derivedId, project_variable: 'VarPath' });
  assert.deepEqual(bound.output.settings.bound_fields, ['project']);
  assert.equal(bound.output.settings.project, undefined);
  assert.doesNotMatch(JSON.stringify(bound), /synthetic-project/);
  const unbound = await f.run({ node_id: derivedId, project_variable: null });
  assert.deepEqual(unbound.output.settings.bound_fields, []);
  assert.equal(unbound.output.settings.project, 'synthetic-project');
});

test('derived BigQuery reads variable editor availability while leaving the binding untouched', async () => {
  const f = bigQueryFixture({ derived: true });
  const result = await f.run({ action: 'read', node_id: derivedId });
  assert.equal(Object.keys(result.output.settings.variable_controls).length, 22);
  assert.equal(result.output.settings.variable_controls.project, 'available');
  assert.equal(result.output.settings.variable_controls.password, 'hidden');
  assert.equal(result.output.settings.variable_controls.label, 'no_switch');
  assert.deepEqual(result.output.settings.bound_fields, []);
  assert.deepEqual(f.writes, []);
});

test('follows the selected BigQuery node provenance marker and verifies the card GUID after a rename', async () => {
  for (const origin_marker of ['reference', 'inheritance']) {
    const f = bigQueryFixture({ originMarker: origin_marker });
    f.data.Title = 'Renamed fixture';
    const result = await f.run({ action: 'open_origin', node_id: derivedId, origin_marker });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.origin_verified, true);
    assert.equal(result.output.connection_id, request.connection_id);
    assert.equal(result.output.origin_marker, origin_marker);
    assert.deepEqual(f.writes, ['open-source']);
  }
});

test('opens the exact BigQuery wizard from the scenario tree and cancels it', async () => {
  const f = bigQueryFixture({ paletteRoute: true });
  const result = await f.run({ action: 'read', open_via: 'palette' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.open_via, 'palette');
  assert.equal(result.output.settings.project, f.saved.project);
  assert.equal(f.openings(), 1);
  assert.deepEqual(f.writes, []);
});

test('derived BigQuery invokes the native reset and verifies the expected inherited project', async () => {
  const f = bigQueryFixture({ derived: true });
  const result = await f.run({ action: 'reset_derived', node_id: derivedId, expected_project: 'base-project' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.settings.project, 'base-project');
  assert.deepEqual(f.writes, ['reset-derived']);
  assert.equal(f.openings(), 2);
});

test('import previews SQL mode on its linked BigQuery input and discards the wizard without activating it', async () => {
  const f = bigQueryFixture({ consumer: true });
  const args = { action: 'inspect_consumer', node_id: consumerId, consumer: 'import', expected_project: f.saved.project };
  const sql = await f.run({ ...args, import_mode: 'sql', import_ignore_errors: true });
  assert.equal(sql.status, 'SUCCEEDED');
  assert.equal(sql.output.consumer_state.import_mode, 'sql');
  assert.equal(sql.output.consumer_state.query_editor_visible, true);
  assert.equal(sql.output.consumer_state.matches_expected_project, true);
  assert.equal(sql.output.consumer_state.source_node_id, derivedId);
  assert.equal(sql.output.consumer_state.ignore_errors.value, true);
  assert.doesNotMatch(JSON.stringify(sql), /demo-project/);
  assert.deepEqual(f.writes, ['sql-draft', 'ignore-draft']);
  const original = await f.run(args);
  assert.equal(original.output.consumer_state.import_mode, 'table');
  assert.equal(original.output.consumer_state.ignore_errors.value, false);
});

test('import explicitly applies the synthetic SQL and ignore-errors flag, then reopens the same linked node', async () => {
  const f = bigQueryFixture({ consumer: 'import', importWorkflow: true, empty: true });
  const result = await f.run({ action: 'apply_import', node_id: consumerId, consumer: 'import',
    import_query: 'SELECT 1', import_ignore_errors: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify({ result, writes: f.writes }));
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.consumer_state.import_mode, 'sql');
  assert.equal(result.output.consumer_state.ignore_errors.value, true);
  assert.equal(result.output.consumer_state.query_verified, true);
  assert.equal(result.output.consumer_state.link_id, 'link-1');
  assert.equal(result.output.consumer_state.source_node_id, derivedId);
  assert.equal(result.output.package_saved, false);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /SELECT 1/);
  assert.equal(f.openings(), 2);
  assert.deepEqual(f.writes, ['sql-draft', 'ignore-draft', 'apply-import']);
  const observed = await f.run({ action: 'inspect_consumer', node_id: consumerId, consumer: 'import',
    expected_project: 'Не активировано' });
  assert.equal(observed.output.consumer_state.matches_expected_project, false);
  assert.equal(observed.output.consumer_state.source_node_id, derivedId);
  const updated = await f.run({ action: 'apply_import', node_id: consumerId, consumer: 'import',
    import_query: 'SELECT 1', import_ignore_errors: false });
  assert.equal(updated.output.consumer_state.ignore_errors.value, false);
  assert.deepEqual(f.writes, ['sql-draft', 'ignore-draft', 'apply-import', 'ignore-draft', 'apply-import']);
});

test('import applies SQL and rereads it when the linked inactive BigQuery displays its configured address', async () => {
  const f = bigQueryFixture({ consumer: 'import', importWorkflow: true });
  const result = await f.run({ action: 'apply_import', node_id: consumerId, consumer: 'import',
    import_query: 'SELECT 1', import_ignore_errors: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.consumer_state.import_mode, 'sql');
  assert.equal(result.output.consumer_state.query_verified, true);
  assert.equal(result.output.consumer_state.ignore_errors.value, true);
  assert.equal(result.output.consumer_state.source_node_id, derivedId);
  assert.equal(result.output.consumer_state.link_id, 'link-1');
  assert.equal(result.output.package_saved, false);
  assert.equal(f.openings(), 2);
  assert.deepEqual(f.writes, ['sql-draft', 'ignore-draft', 'apply-import']);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /demo-project|SELECT 1/);
});

test('import refuses to change settings until the linked BigQuery is confirmed inactive', async () => {
  for (const [options, code, connection_id] of [
    [{ sourceStatus: 4, empty: true }, 'BIGQUERY_INACTIVE_IMPORT_REQUIRED'],
    [{ sourceRunning: true }, 'BIGQUERY_ACTIVE_CONNECTION'],
    [{ sourceStatus: null }, 'BIGQUERY_INACTIVE_IMPORT_REQUIRED'],
    [{ unlinked: true }, 'BIGQUERY_CONSUMER_SOURCE_MISMATCH'],
    [{ orphaned: true }, 'BIGQUERY_CONSUMER_SOURCE_MISMATCH'],
    [{}, 'BIGQUERY_CONSUMER_SOURCE_MISMATCH', sqliteConnectionId],
  ]) {
    const f = bigQueryFixture({ consumer: 'import', importWorkflow: true, ...options });
    const result = await f.run({ action: 'apply_import', node_id: consumerId, consumer: 'import',
      import_query: 'SELECT 1', import_ignore_errors: true, connection_id: connection_id ?? request.connection_id });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, code);
    assert.equal(result.effect_possible, false);
    assert.equal(f.openings(), 0);
    assert.deepEqual(f.writes, []);
  }
});

test('import rejects arbitrary SQL or a synthetic query passed to inspection before opening the wizard', async () => {
  const f = bigQueryFixture({ consumer: 'import', importWorkflow: true });
  const args = { node_id: consumerId, consumer: 'import', import_ignore_errors: false };
  await assert.rejects(f.run({ ...args, action: 'apply_import', import_query: 'SELECT 2' }), /Invalid parameters.import_query/);
  await assert.rejects(f.run({ ...args, action: 'inspect_consumer', import_query: 'SELECT 1' }),
    { code: 'BIGQUERY_INVALID_ACTION_ARGUMENTS' });
  assert.equal(f.openings(), 0);
});

test('export reports the retained disabled mode independently of selection and previews an available mode', async () => {
  const f = bigQueryFixture({ consumer: 'export' });
  const args = { action: 'inspect_consumer', node_id: consumerId, consumer: 'export' };
  const original = (await f.run(args)).output.consumer_state;
  assert.deepEqual(original.export_modes[5], { mode: 5, selected: true, available: false });
  assert.deepEqual(original.export_modes[2], { mode: 2, selected: false, available: true });
  assert.equal(original.create_table, 'disabled');
  assert.equal(original.fast_loader, 'hidden');
  const preview = (await f.run({ ...args, export_mode: 2 })).output.consumer_state;
  assert.deepEqual(preview.export_modes[2], { mode: 2, selected: true, available: true });
  assert.deepEqual(f.writes, ['export-next', 'export-next', 'export-draft-2']);
});

test('a new export with no target mapping reports Studio validation without applying append mode', async () => {
  const f = bigQueryFixture({ consumer: 'export', exportMapping: 'empty' });
  const result = await f.run({ action: 'apply_export', node_id: consumerId, consumer: 'export', export_mode: 0 });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'BIGQUERY_EXPORT_MAPPING_REQUIRED');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.writes, ['export-next']);
});

test('mapped export retains its disabled update mode, applies append and rechecks the modes after return to SQLite', async () => {
  const f = bigQueryFixture({ consumer: 'export', exportMapping: 'retained', replaceable: true });
  const args = { node_id: consumerId };
  const sqlite = { sqlite_connection_id: sqliteConnectionId };
  const toBigQuery = await f.run({ ...args, ...sqlite, action: 'link_consumer', source_node_id: derivedId,
    previous_source_node_id: sqliteNodeId, replace_link_id: 'old-link' });
  const configure = { ...args, action: 'apply_export', consumer: 'export' };
  const retained = (await f.run(configure)).output.consumer_state;
  assert.equal(retained.export_verified, true);
  assert.deepEqual(retained.export_modes[5], { mode: 5, selected: true, available: false });
  assert.equal(retained.export_modes[2].available, true);
  const appended = (await f.run({ ...configure, export_mode: 0 })).output.consumer_state;
  assert.equal(appended.export_verified, true);
  assert.deepEqual(appended.export_modes[0], { mode: 0, selected: true, available: true });
  await f.run({ ...args, ...sqlite, action: 'link_consumer', source_node_id: sqliteNodeId, previous_source_node_id: derivedId,
    replace_link_id: toBigQuery.output.link_id });
  const back = (await f.run({ ...args, ...sqlite, action: 'inspect_consumer', consumer: 'export' })).output.consumer_state;
  assert.equal(back.source_node_id, sqliteNodeId);
  assert.equal(back.export_modes[0].selected, true);
  assert.equal(back.export_modes[2].available, false);
  assert.equal(back.export_modes[5].available, true);
  assert.equal(f.writes.filter(write => write === 'apply-export').length, 2);
});

test('export previews a named variable, observes the blocked Next and restores manual mode', async () => {
  const f = bigQueryFixture({ consumer: 'export' });
  const result = await f.run({ action: 'inspect_consumer', node_id: consumerId, consumer: 'export',
    export_variable: 'ExportTypeVar', check_export_next: true, return_to_manual: true });
  assert.equal(result.output.consumer_state.export_next, 'update_not_supported');
  assert.equal(result.output.consumer_state.modes_locked_with_variable, true);
  assert.deepEqual(result.output.consumer_state.export_modes[0], { mode: 0, selected: true, available: true });
  assert.deepEqual(f.writes, ['export-next', 'export-validate']);
  assert.doesNotMatch(JSON.stringify(result), /ExportTypeVar|Операция обновления/);
});

test('SQL script previews the variables tab and run modes without executing SQL', async () => {
  const f = bigQueryFixture({ consumer: 'sql_script' });
  const result = await f.run({ action: 'inspect_consumer', node_id: consumerId, consumer: 'sql_script',
    script_tab: 'variables', script_modes: { run_each_row: false } });
  const state = result.output.consumer_state;
  assert.equal(state.argument_fields, true);
  assert.equal(state.argument_variables, true);
  assert.equal(state.argument_tab, 'variables');
  assert.deepEqual(state.run_each_row, { availability: 'available', value: false });
  assert.deepEqual(state.split_query, { availability: 'available', value: true });
  assert.deepEqual(state.transaction_block_size, { availability: 'available', value: 0 });
  assert.deepEqual(f.writes, ['pedRun4EachRow', 'script-variables']);
});

test('links the explicitly named BigQuery output to a free native consumer connection input', async () => {
  const f = bigQueryFixture({ consumer: 'import', unlinked: true });
  const result = await f.run({ action: 'link_consumer', node_id: consumerId, source_node_id: derivedId });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.link_id, 'link-1');
  assert.equal(result.output.source_node_id, derivedId);
  assert.deepEqual(f.writes, ['link-consumer']);
  const occupied = await f.run({ action: 'link_consumer', node_id: consumerId, source_node_id: derivedId });
  assert.equal(occupied.status, 'NOT_APPLIED');
  assert.equal(occupied.error.code, 'BIGQUERY_CONSUMER_INPUT_OCCUPIED');
  assert.deepEqual(f.writes, ['link-consumer']);
});

test('requires the current native link ID before replacing an occupied consumer input', async () => {
  const f = bigQueryFixture({ consumer: 'export', replaceable: true });
  const args = { action: 'link_consumer', node_id: consumerId, source_node_id: derivedId };
  const stale = await f.run({ ...args, replace_link_id: 'stale-link' });
  assert.equal(stale.error.code, 'BIGQUERY_LINK_REPLACEMENT_MISMATCH');
  assert.deepEqual(f.writes, []);
  const replaced = await f.run({ ...args, replace_link_id: 'old-link' });
  assert.equal(replaced.output.replaced_link_id, 'old-link');
  assert.equal(replaced.output.link_id, 'link-1');
  assert.deepEqual(f.writes, ['link-consumer']);
});

test('switches an export from the identified SQLite source to BigQuery and back without removing either node', async () => {
  const f = bigQueryFixture({ consumer: 'export', replaceable: true });
  const args = { action: 'link_consumer', node_id: consumerId, sqlite_connection_id: sqliteConnectionId };
  const toBigQuery = await f.run({ ...args, source_node_id: derivedId, previous_source_node_id: sqliteNodeId,
    replace_link_id: 'old-link' });
  assert.equal(toBigQuery.status, 'SUCCEEDED');
  const wrongPrevious = await f.run({ ...args, source_node_id: sqliteNodeId, previous_source_node_id: request.connection_id,
    replace_link_id: toBigQuery.output.link_id });
  assert.equal(wrongPrevious.status, 'NOT_APPLIED');
  assert.equal(wrongPrevious.error.code, 'BIGQUERY_LINK_REPLACEMENT_MISMATCH');
  const toSqlite = await f.run({ ...args, source_node_id: sqliteNodeId, previous_source_node_id: derivedId,
    replace_link_id: toBigQuery.output.link_id });
  assert.equal(toSqlite.status, 'SUCCEEDED');
  assert.equal(toSqlite.output.source_node_id, sqliteNodeId);
  assert.equal(toSqlite.output.previous_source_node_id, derivedId);
  assert.equal(toSqlite.output.package_saved, false);
  assert.deepEqual(f.writes, ['link-consumer', 'link-consumer']);
});

test('checks a disconnected consumer and its activation control without activating it', async () => {
  const f = bigQueryFixture({ consumer: 'import', unlinked: true });
  const result = await f.run({ action: 'inspect_consumer', node_id: consumerId, consumer: 'import', missing_source: true });
  assert.equal(result.output.consumer_state.missing_source, true);
  assert.equal(result.output.consumer_state.activation_available, false);
  assert.equal(result.output.consumer_state.source_node_id, undefined);
  assert.deepEqual(f.writes, []);
});

test('reports the missing source even when the broken line remains on the consumer input', async () => {
  const f = bigQueryFixture({ consumer: 'export', orphaned: true });
  const result = await f.run({ action: 'inspect_consumer', node_id: consumerId, consumer: 'export', missing_source: true });
  assert.equal(result.output.consumer_state.missing_source, true);
  assert.equal(result.output.consumer_state.source_node_id, derivedId);
  assert.equal(result.output.consumer_state.link_id, 'link-1');
  assert.equal(result.output.consumer_state.activation_available, true);
  assert.ok(result.output.consumer_state.export_modes.every(mode => !mode.available));
  assert.deepEqual(f.writes, ['export-next']);
});

test('deletes only the selected BigQuery reference and reports its removed connection link', async () => {
  const f = bigQueryFixture({ consumer: 'import', deleteReference: true });
  const result = await f.run({ action: 'delete_reference', node_id: derivedId, confirm_delete: true });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.removed_link_ids, ['link-1']);
  assert.deepEqual(f.writes, ['delete-reference']);
  assert.equal(f.data.ConnectionStatus, 0);
});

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
