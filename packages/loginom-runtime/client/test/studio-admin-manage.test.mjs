import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const op = findStudioOp('dock_admin_manage');
const identity = {operation_id: 'manage-1', document_id: 'doc-1', workflow_id: 'wf-1'};
const isolated = {allow_server_mutation: true, confirm_isolated_stand: true};
function prepare(request, fixture = createStudioFixture()) {
  return op.prepare({...identity, ...request}, fixture.workspaceContext);
}

test('admin.manage is registered and requires both explicit E299 acknowledgements', () => {
  assert.equal(op?.action.action_key, 'admin.manage');
  assert.equal(op.mutates_package, false);
  assert.equal(op.connectionGuard, 'in-receipt');
  for (const request of [
    {command: 'user_delete', login: 'test-user', mode: 'user_and_data'},
    {command: 'shared_dir_create', name: 'Test-folder'},
    {command: 'shared_dir_delete', name: 'Test-folder', mode: 'unregister_only'},
    {command: 'shared_dir_delete', name: 'Test-folder', mode: 'with_data'},
    {command: 'pool_clean'},
    {command: 'maintenance_set', enabled: false},
    {command: 'server_settings_save'},
  ]) {
    for (const flags of [{}, {allow_server_mutation: true}, {confirm_isolated_stand: true},
      {allow_server_mutation: true, confirm_isolated_stand: false}]) {
      assert.throws(() => prepare({...request, ...flags}), /E299/, request.command);
    }
    assert.equal(prepare({...request, ...isolated}).browserTask.writable, false);
  }
  for (const [command, target] of [
    ['user_delete', {login: 'test-user'}],
    ['shared_dir_delete', {name: 'Test-folder'}],
  ]) {
    assert.throws(() => prepare({command, ...target}), /mode/);
    assert.doesNotThrow(() => prepare({command, ...target, mode: 'cancel'}));
  }
  assert.doesNotThrow(() => prepare({command: 'user_delete', login: 'test-user', mode: 'user_only'}));
});

function adminFixture(formName) {
  const fix = createStudioFixture({readOnly: true});
  const form = fix.addElement(fix.document.body, 'div', {tid: 'MF;TF-1;' + formName});
  fix.controller.FController = {FView: {el: {dom: form}}};
  let ticks = 0;
  let time = Date.now();
  const timers = [];
  const controls = {
    add(root, tid, ext, attrs = {}) {
      return fix.addElement(root, 'div', {tid, ext, ...attrs});
    },
    button(root, tid, action, text = '') {
      const el = controls.add(root, tid, {}, {text});
      el.click = action;
      return el;
    },
    field(root, tid, initial, extra = {}) {
      let value = initial;
      const el = controls.add(root, tid, {
        getValue: () => value,
        setValue(next) { value = next; },
        ...extra,
      });
      return fix.components.get(el.id);
    },
    modal(tid, className, classAttr = 'x-window', parent = fix.document.body) {
      return controls.add(parent, tid, {$className: className}, {className: classAttr});
    },
    message(labels, onChoice, textarea) {
      const box = controls.modal(null, 'Ext.window.MessageBox', 'x-window x-message-box');
      const area = (textarea === undefined ? null : controls.field(box, 'msgbox;cnt;cnt;txtarea', textarea));
      for (const [id, label] of Object.entries(labels)) {
        controls.button(box, 'msgbox;tlb;' + id, () => {
          box.remove();
          onChoice(id, area?.getValue());
        }, label);
      }
      return box;
    },
    grid(root, tid, records, columns = [], extra = {}) {
      let selection = [];
      const sel = {select: row => { selection = [row]; }, getSelection: () => selection};
      const el = controls.add(root, tid, {
        getStore: () => fix.makeStore(records),
        getColumnManager: () => ({getColumns: () => columns}),
        getSelectionModel: () => sel,
        ...extra,
      });
      return fix.components.get(el.id);
    },
  };
  return {
    ...fix, ...controls, form, timers, tickCount: () => ticks,
    async run(request) {
      validateActionParameters(op.tool.inputSchema, {...identity, ...request});
      const {parameters, browserTask, checkpoint} = prepare(request, fix);
      const operation = {id: identity.operation_id, parameters, browserTask, checkpoint};
      const page = {evaluate: expr => runInNewContext(expr, {...fix.globals,
        Date: {now: () => time}, setTimeout: (callback, ms) => {
          ticks += 1;
          time += ms;
          timers.forEach(tick => tick(ticks));
          callback();
        },
      })};
      try {
        await op.beforeExecute?.(operation, fix.workspaceContext.studioWorkspace, createRedactor());
        const code = op.browserCode({...browserTask, operationId: identity.operation_id, deadline: time + 30000});
        const result = await runInNewContext(code, {page});
        if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output);
        op.validateReceipt(operation, result);
        return result;
      } finally {
        await op.cleanup?.(operation);
      }
    },
  };
}

test('delete chooses the exact MessageBox button by mode, including no versus cancel', async () => {
  const deletionCases = [
    ['user_delete', 'user_only', 'no'], ['user_delete', 'user_and_data', 'yes'], ['user_delete', 'cancel', 'cancel'],
    ['shared_dir_delete', 'unregister_only', 'no'], ['shared_dir_delete', 'with_data', 'yes'], ['shared_dir_delete', 'cancel', 'cancel'],
  ];
  for (const [command, mode, choice] of deletionCases) {
    const user = command === 'user_delete';
    const fix = adminFixture(user ? 'UserListForm' : 'SharedDirectoriesForm');
    const target = user ? 'test-user' : 'Test-folder';
    const records = [{data: {Title: target}}];
    let actual;
    fix.grid(fix.form, user ? 'cntTile;ListView' : 'grdSharedDirectories', records, [{itemId: 'colDirName', dataIndex: 'Title'}]);
    const labels = user ? {yes: 'Удалить пользователя и данные', no: 'Удалить только пользователя', cancel: 'Отмена'}
      : {yes: 'Да', no: 'Нет', cancel: 'Отмена'};
    fix.button(fix.form, 'btnDelete', () => fix.message(labels, id => {
      actual = id;
      if (id !== 'cancel') records.length = 0;
    }));
    const guarded = ['user_and_data', 'unregister_only', 'with_data'].includes(mode);
    const result = await fix.run({command, mode, ...(user ? {login: target} : {name: target}), ...(guarded ? isolated : {})});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(actual, choice);
    assert.equal(result.effect_possible, choice !== 'cancel');
    assert.equal(records.length, choice === 'cancel' ? 1 : 0);
  }
  for (const login of ['analyst', ' Analyst ', 'ANALYST']) {
    assert.throws(() => prepare({command: 'user_delete', login, mode: 'cancel'}), /Self-deletion/);
  }
});

test('wrong deletion captions never trigger a MessageBox button', async () => {
  const fix = adminFixture('UserListForm');
  fix.grid(fix.form, 'cntTile;ListView', [{data: {Title: 'test-user'}}]);
  fix.button(fix.form, 'btnDelete', () => fix.message({yes: 'Да', no: 'Отмена', cancel: 'Нет'}, () => {
    assert.fail('an unverified MessageBox button was clicked');
  }));
  const outcome = await fix.run({command: 'user_delete', login: 'test-user', mode: 'user_only'});
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.effect_possible, false);
  assert.equal(outcome.error.code, 'ADMIN_DIALOG_UNVERIFIED');
});

test('session close cancels the owned confirmation if the selected node changes before confirmation', async () => {
  const fix = adminFixture('SessionsManagerForm');
  const row = {getId: () => 'client-1', data: {NodeType: 1}, childNodes: []};
  const choices = [];
  fix.grid(fix.form, 'trpSessions', [row], [], {getStore: () => ({getNodeById: () => row})});
  fix.button(fix.form, 'btnClose', () => {
    fix.message({yes: 'Да', no: 'Нет'}, id => choices.push(id));
    row.childNodes.push({});
  });
  const result = await fix.run({command: 'session_close', mode: 'confirm', session_key: 'client-1', node_type: 1, child_count: 0});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'ADMIN_TARGET_CHANGED');
  assert.deepEqual(choices, ['no']);
});

test('maintenance waits for the toggle, warning and blocking mask and enforces the 512 limit', async () => {
  const message = 'x'.repeat(512);
  assert.throws(() => prepare({command: 'maintenance_set', enabled: true, message: message + 'x', ...isolated}), /512/);
  for (const {enabled, pressedAt, warningAt, unmaskAt} of [
    {enabled: true, pressedAt: 2, warningAt: 4, unmaskAt: 300},
    {enabled: false, pressedAt: 2, warningAt: 300, unmaskAt: 4},
    {enabled: true, pressedAt: 300, warningAt: 2, unmaskAt: 4},
  ]) {
    const fix = adminFixture('SessionsManagerForm');
    const admin = fix.addElement(fix.document.body, 'div', {
      tid: 'MF;cntMain;tlbMainToolbar;btnAdmin', className: enabled ? '' : 'x-border-warning',
    });
    let accepted = false;
    const toggle = fix.button(fix.form, 'btnMaintenance', () => fix.message(
      enabled ? {ok: 'OK', cancel: 'Отмена'} : {yes: 'Да', no: 'Нет'},
      (id, value) => {
        assert.equal(id, enabled ? 'ok' : 'yes');
        assert.equal(value, enabled ? message : undefined);
        accepted = true;
        const mask = fix.addElement(fix.document.body, 'div', {className: 'bg-mask-message'});
        fix.timers.push(tick => {
          if (tick === pressedAt) {
            if (enabled) toggle.classList.add('x-btn-pressed');
            else toggle.classList.remove('x-btn-pressed');
          }
          if (tick === warningAt) {
            if (enabled) admin.classList.add('x-border-warning');
            else admin.classList.remove('x-border-warning');
          }
          if (tick === unmaskAt) mask.remove();
        });
      }, enabled ? 'Default message' : undefined,
    ));
    if (!enabled) toggle.classList.add('x-btn-pressed');
    const result = await fix.run({command: 'maintenance_set', enabled, ...(enabled ? {message} : {}), ...isolated});
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.enabled, enabled);
    assert.equal(accepted, true);
    assert.ok(fix.tickCount() >= Math.max(pressedAt, warningAt, unmaskAt));
  }
});

test('maintenance reports safe state when a blocking mask persists beyond the confirmation budget', async () => {
  const fix = adminFixture('SessionsManagerForm');
  fix.addElement(fix.document.body, 'div', {
    tid: 'MF;cntMain;tlbMainToolbar;btnAdmin', className: 'x-border-warning',
  });
  const toggle = fix.button(fix.form, 'btnMaintenance', () => fix.message({yes: 'Да', no: 'Нет'}, () => {
    toggle.classList.remove('x-btn-pressed');
    fix.addElement(fix.document.body, 'div', {className: 'bg-mask-message', text: 'Private fixture text'});
  }));
  toggle.classList.add('x-btn-pressed');
  const result = await fix.run({command: 'maintenance_set', enabled: false, ...isolated});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.error.code, 'ADMIN_MAINTENANCE_STATE_UNCONFIRMED');
  assert.equal(result.error.message,
    'ADMIN_MAINTENANCE_STATE_UNCONFIRMED {"pressed":false,"warning":true,"blockingMasks":1}');
});

test('broadcast requires opt-in, respects the 5000 limit and waits for the sender notification', async () => {
  const message = 'x'.repeat(5000);
  assert.throws(() => prepare({command: 'send_message_to_all', message}), /allow_broadcast/);
  assert.throws(() => prepare({command: 'send_message_to_all', message: message + 'x', allow_broadcast: true}), /5000/);
  const fix = adminFixture('SessionsManagerForm');
  let closed = false;
  fix.button(fix.form, 'btnSendMessageToAll', () => fix.message({ok: 'OK', cancel: 'Отмена'}, (id, value) => {
    assert.equal(id, 'ok');
    assert.equal(value, message);
    const notice = fix.message({ok: 'OK'}, () => { closed = true; });
    fix.add(notice, 'msgbox;p.h;p.t', null, {text: 'Сообщение от Администратора'});
    fix.add(notice, 'msgbox;cnt;cnt;cmp', null, {text: message});
  }, ''));
  const outcome = await fix.run({command: 'send_message_to_all', message, allow_broadcast: true});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
  assert.equal(closed, true);
  assert.equal(JSON.stringify(outcome).includes(message), false);
});

function cellEditor(fix, onEdit) {
  const plugin = {
    startEdit(record, column) {
      plugin.editing = true;
      plugin.context = {record, column};
      plugin.activeEditor = {field: onEdit(record, column)};
    },
    completeEdit() {
      const {record, column} = plugin.context;
      record.data[column.dataIndex] = plugin.activeEditor.field.getValue();
      plugin.cancelEdit();
    },
    cancelEdit() {
      if (!plugin.editing) return;
      plugin.activeEditor.field.el.dom.remove();
      plugin.editing = false;
    },
  };
  return plugin;
}

test('settings bind category and name, strip leading zero-width space, and refuse integer rounding', async () => {
  const fix = adminFixture('ServerSettingsForm');
  const ldap = {data: {Category: 'Параметры LDAP', Name: 'Port', Value: 389}};
  const tcp = {data: {Category: 'Параметры подключения', Name: 'Port', Value: 4580}};
  const python = {data: {Category: '\u200BПараметры компонента: Python', Name: 'Disabled', Value: true}};
  const plugin = cellEditor(fix, record => fix.field(fix.form, 'num', record.data.Value, {
    isXType: type => type === 'numberfield' && typeof record.data.Value === 'number', allowDecimals: false,
    setValue(value) { this.getValue = () => typeof value === 'number' ? Math.round(value) : value; },
  }));
  const settings = {itemId: 'colValue', dataIndex: 'Value'};
  fix.grid(fix.form, 'grdSettings', [ldap, tcp, python], [settings], {findPlugin: () => plugin});
  const request = {command: 'server_settings_edit', category: 'Параметры LDAP', name: 'Port'};
  const refused = await fix.run({...request, value: 1.5});
  assert.equal(refused.error.code, 'ADMIN_NUMERIC_VALUE_REJECTED');
  assert.equal(ldap.data.Value, 389);
  assert.equal(plugin.editing, false);
  assert.equal((await fix.run({...request, value: 390})).output.result, 'draft');
  assert.equal(ldap.data.Value, 390);
  assert.equal(tcp.data.Value, 4580);
  const edited = await fix.run({...request, category: 'Параметры компонента: Python', name: 'Disabled', value: false});
  assert.equal(edited.output.result, 'draft');
  assert.equal(python.data.Value, false);
  const ambiguous = await fix.run({...request, category: 'Параметры', value: 391});
  assert.equal(ambiguous.error.code, 'ADMIN_TARGET_UNVERIFIED');
});

test('user role edits reread the Designer defaults before applying explicit permissions', async () => {
  const fix = adminFixture('UserListForm');
  const data = {Title: 'test-user', chkDesigner: false, chkAllowPublish: false, chkAllowPasswordSave: false,
    chkViewer: false, chkRunner: false, chkAdmin: false, chkBlocked: false, chkGlobalFileStorage: false,
    chkSchedulerFullAccess: false, chkMustChangePassword: false};
  fix.grid(fix.form, 'cntTile;ListView', [{data}]);
  let saves = 0;
  fix.button(fix.form, 'btnEdit', () => {
    const modal = fix.modal('UserListForm;UserForm', 'bg.admin.view.UserForm');
    fix.field(modal, 'edtLogin', data.Title, {readOnly: false, inputEl: {dom: {readOnly: true}}});
    const flags = Object.fromEntries(Object.keys(data).filter(key => key.startsWith('chk'))
      .map(tid => [tid, fix.field(modal, tid, data[tid])]));
    flags.chkDesigner.setValue = value => {
      flags.chkDesigner.getValue = () => value;
      flags.chkViewer.setValue(value);
      flags.chkAllowPublish.setValue(value);
      flags.chkAllowPasswordSave.setValue(value);
    };
    fix.add(modal, 'edtPassword', {getValue: () => assert.fail('the existing password was read')});
    fix.button(modal, 'btnApply', () => {
      for (const [tid, field] of Object.entries(flags)) data[tid] = field.getValue();
      saves += 1;
      modal.remove();
    });
    fix.button(modal, 'btnCancel', () => modal.remove());
  });
  const result = await fix.run({command: 'user_edit', login: 'test-user', roles: {designer: true},
    permissions: {allow_publish: false}});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(saves, 1);
  assert.equal(data.chkDesigner, true);
  assert.equal(data.chkViewer, true);
  assert.equal(data.chkAllowPublish, false);
  assert.equal(data.chkAllowPasswordSave, true);
});

test('creating an explicitly local administrator requires a password reference at admission', () => {
  const request = {command: 'user_create', login: 'test-user', roles: {admin: true}, auth_mode: 1};
  assert.throws(() => prepare(request), /secretRef/);
  assert.doesNotThrow(() => prepare({...request, auth_mode: 2}));
  assert.doesNotThrow(() => prepare({...request, roles: {viewer: true}}));
});

test('creating an administrator checks the form default and sets a resolved password before Apply', async t => {
  const fix = adminFixture('UserListForm');
  const records = [];
  fix.grid(fix.form, 'cntTile;ListView', records);
  let applied = 0;
  let appliedPasswordMatches = false;
  let savedFullName = '';
  let fullNameReadOnly = false;
  const value = 'synthetic-admin-fixture';
  const inputReadOnly = {readOnly: false, inputEl: {dom: {readOnly: true}}};
  const open = creating => {
    const modal = fix.modal('UserListForm;UserForm', 'bg.admin.view.UserForm');
    const login = fix.field(modal, 'edtLogin', creating ? '' : 'test-user', {readOnly: !creating});
    const fullName = fix.field(modal, 'UserListForm;UserForm;edtFullName', savedFullName,
      {...inputReadOnly, readOnly: fullNameReadOnly});
    const auth = fix.field(modal, 'cbxAuthMode', 1, {
      ...inputReadOnly,
      valueField: 'Id',
      getStore: () => fix.makeStore([{data: {Id: 1}}]),
      select: option => auth.setValue(option.data.Id),
    });
    fix.field(modal, 'chkAdmin', !creating);
    for (const tid of ['chkDesigner', 'chkViewer', 'chkRunner', 'chkAllowPublish', 'chkAllowPasswordSave',
      'chkGlobalFileStorage', 'chkSchedulerFullAccess', 'chkBlocked', 'chkMustChangePassword']) {
      fix.field(modal, tid, false);
    }
    const password = fix.field(modal, 'edtPassword', '', inputReadOnly);
    fix.button(modal, 'btnCancel', () => modal.remove());
    fix.button(modal, 'btnApply', () => {
      applied += 1;
      appliedPasswordMatches = password.getValue() === value;
      savedFullName = fullName.getValue();
      records.push({data: {Title: login.getValue()}});
      modal.remove();
    });
  };
  fix.button(fix.form, 'btnAdd', () => open(true));
  fix.button(fix.form, 'btnEdit', () => open(false));
  const request = {command: 'user_create', login: 'test-user', roles: {admin: true}};
  const refused = await fix.run(request);
  assert.equal(applied, 0, 'Apply must stay untouched without a password');
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'ADMIN_PASSWORD_REQUIRED');
  assert.equal(refused.cleanup_complete, true);

  const secretRef = {env_var: 'LOGINOM_ADMIN_SECRET_USER_FIXTURE'};
  const previous = process.env[secretRef.env_var];
  t.after(() => {
    if (previous === undefined) delete process.env[secretRef.env_var];
    else process.env[secretRef.env_var] = previous;
  });
  for (const invalid of [undefined, '', String.fromCharCode(27).repeat(8)]) {
    if (invalid === undefined) delete process.env[secretRef.env_var];
    else process.env[secretRef.env_var] = invalid;
    await assert.rejects(() => fix.run({...request, secretRef}), /ADMIN_SECRET_REF_UNAVAILABLE/);
    assert.equal(applied, 0);
  }
  process.env[secretRef.env_var] = value;
  const createRequest = {...request, secretRef, full_name: 'Test User', auth_mode: 1};
  await t.test('rejects a read-only ExtJS field and identifies it by data-tid suffix', async () => {
    fullNameReadOnly = true;
    const result = await fix.run(createRequest);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'ADMIN_FIELD_READONLY:edtFullName');
    assert.equal(result.effect_possible, false);
    assert.equal(applied, 0);
    assert.equal(JSON.stringify(result).includes(createRequest.full_name), false);
  });
  await t.test('creates a user when the ExtJS controls are writable and their DOM inputs are read-only', async () => {
    fullNameReadOnly = false;
    const result = await fix.run(createRequest);
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(applied, 1);
    assert.equal(savedFullName, createRequest.full_name);
    assert.equal(appliedPasswordMatches, true);
    assert.equal(JSON.stringify(result).includes(value), false);
  });
});

test('folder permissions address one row and preserve Everyone on apply and cancel', async () => {
  const fix = adminFixture('SharedDirectoriesForm');
  const folders = [{data: {Title: 'Test-folder'}}];
  fix.grid(fix.form, 'grdSharedDirectories', folders, [{itemId: 'colDirName', dataIndex: 'Title'}]);
  let persisted = false;
  let headerClicks = 0;
  const clicked = [];
  fix.button(fix.form, 'btnEdit', () => {
    const modal = fix.modal('SharedDirectoriesForm;SharedDirectoryForm', 'bg.admin.view.SharedDirectoryForm');
    fix.field(modal, 'edtName', 'Test-folder', {readOnly: true});
    fix.field(modal, 'edtPath', '/Test-folder', {readOnly: true});
    const users = [{data: {Title: 'Все', Granted: true, Data: {UserKind: 2}}},
      {data: {Title: 'test-user', Granted: persisted, Data: {UserKind: 1}}}];
    const column = {itemId: 'colAccessGranted'};
    const cells = new Map(users.map(record => [record, fix.button(modal, 'cell_' + record.data.Title, () => {
      record.data.Granted = !record.data.Granted;
      clicked.push(record.data.Title);
    })]));
    fix.button(modal, 'colAccessGranted', () => { headerClicks += 1; });
    fix.grid(modal, 'grdUsers', users, [column], {getView: () => ({getCell: row => cells.get(row)})});
    fix.button(modal, 'btnApply', () => {
      assert.equal(users[0].data.Granted, true);
      persisted = users[1].data.Granted;
      modal.remove();
    });
    fix.button(modal, 'btnCancel', () => modal.remove());
  });
  const request = {command: 'shared_dir_permissions_edit', name: 'Test-folder'};
  const cancelled = await fix.run({...request, mode: 'cancel', grants: [{login: 'test-user', granted: true}]});
  assert.equal(cancelled.output.result, 'cancelled');
  assert.equal(persisted, false);
  const applied = await fix.run({...request, mode: 'apply', grants: [{login: 'test-user', granted: true}]});
  assert.equal(applied.output.result, 'applied');
  assert.equal(persisted, true);
  assert.equal(headerClicks, 0);
  assert.deepEqual(clicked, ['test-user', 'test-user']);
});

test('user password input accepts only an environment reference', () => {
  const request = {...identity, command: 'user_edit', login: 'test-user'};
  const plaintext = {...request, password: 'synthetic-private-value'};
  assert.throws(() => validateActionParameters(op.tool.inputSchema, plaintext), /unknown field password/);
  assert.throws(() => prepare(plaintext), /Unexpected admin command parameter/);
  const secretRef = {env_var: 'LOGINOM_ADMIN_SECRET_FIXTURE'};
  assert.doesNotThrow(() => validateActionParameters(op.tool.inputSchema, {...request, secretRef}));
  assert.throws(() => prepare({...request, secretRef: {env_var: 'HOME'}}), /secretRef/);
});

test('admin and REST accept separate environment reference prefixes', () => {
  const admin = {...identity, command: 'user_edit', login: 'test-user'};
  const restSchema = findStudioOp('dock_connection_rest').tool.inputSchema;
  const rest = {...identity, action: 'update'};
  const adminRef = 'LOGINOM_ADMIN_SECRET_FIXTURE';
  const restRef = 'LOGINOM_REST_SECRET_ADMIN_FIXTURE';
  const adminInput = env_var => ({...admin, secretRef: {env_var}});
  const restInput = env => ({...rest, auth: {mode: 'oauth', token_ref: {env}}});

  assert.doesNotThrow(() => validateActionParameters(op.tool.inputSchema, adminInput(adminRef)));
  assert.throws(() => validateActionParameters(op.tool.inputSchema, adminInput(restRef)));
  assert.doesNotThrow(() => validateActionParameters(restSchema, restInput(restRef)));
  assert.throws(() => validateActionParameters(restSchema, restInput(adminRef)));
});

test('admin input schema rejects inline values for private settings before prepare', () => {
  const schema = op.tool.inputSchema;
  const validate = new AjvJsonSchemaValidator().getValidator(schema);
  const request = {...identity, command: 'server_settings_edit', category: 'Synthetic category'};
  for (const name of ['OpenIDSecret', ' openidSECRET ', 'Password', 'SSLPrivateKeyFile']) {
    for (const value of ['synthetic-private-value', null, 1, false]) {
      const input = {...request, name, value};
      assert.equal(validate(input).valid, false, name);
      assert.throws(() => validateActionParameters(schema, input));
    }
  }
  const ordinary = {...request, name: 'RAMLimitKB', value: 307200};
  assert.equal(validate(ordinary).valid, true);
  assert.doesNotThrow(() => validateActionParameters(schema, ordinary));
});

test('OpenAI schema lowering preserves the public and private setting boundaries', () => {
  // ProviderTransform.schema for OpenAI and Azure drops pattern and not.
  const lowered = JSON.parse(JSON.stringify(op.tool.inputSchema),
    (key, value) => (key === 'pattern' || key === 'not') ? undefined : value);
  const validate = new AjvJsonSchemaValidator().getValidator(lowered);
  const setting = {...identity, category: 'Параметры OpenID', name: 'OpenIDSecret'};
  const publicEdit = {...setting, command: 'server_settings_edit'};
  const privateEdit = {...setting, command: 'server_settings_edit_secret'};
  const secretRef = {env_var: 'LOGINOM_ADMIN_SECRET_FIXTURE'};

  assert.equal(validate({...publicEdit, value: 'synthetic'}).valid, false, 'private name in public edit');
  assert.equal(validate({...privateEdit, value: 'synthetic'}).valid, false, 'inline value in private edit');
  assert.equal(validate({...privateEdit, secretRef, value: 'synthetic'}).valid, false, 'inline value with reference');
  assert.equal(validate({...privateEdit, clear: true, value: 'synthetic'}).valid, false, 'inline value with clear');
  assert.equal(validate({...privateEdit, secretRef, clear: true}).valid, false, 'ambiguous private edit');
  assert.equal(validate({...privateEdit, clear: false}).valid, false, 'clear requires true');
  const ordinary = {...publicEdit, name: 'OpenIDScope', value: 'openid profile'};
  assert.equal(validate({...ordinary, secretRef}).valid, false, 'reference in public edit');
  assert.equal(validate({...ordinary, clear: true}).valid, false, 'clear in public edit');
  assert.equal(validate({...privateEdit, name: ordinary.name, secretRef}).valid, false, 'public name in private edit');
  assert.equal(validate(ordinary).valid, true, 'public scalar edit');
  assert.equal(validate({...privateEdit, secretRef}).valid, true, 'private reference edit');
  assert.equal(validate({...privateEdit, clear: true}).valid, true, 'private clear edit');
});

test('clear=true empties a private setting draft without an environment reference', async () => {
  const fix = adminFixture('ServerSettingsForm');
  const record = {data: {Category: 'Synthetic category', Name: 'OpenIDSecret', Value: 'synthetic-current-value'}};
  const plugin = cellEditor(fix, row => fix.field(fix.form, 'txt', row.data.Value));
  fix.grid(fix.form, 'grdSettings', [record], [{itemId: 'colValue', dataIndex: 'Value'}], {findPlugin: () => plugin});
  const request = {command: 'server_settings_edit_secret', category: record.data.Category, name: record.data.Name};
  const schema = op.tool.inputSchema;
  const validate = new AjvJsonSchemaValidator().getValidator(schema);
  assert.equal(validate({...identity, ...request, clear: true}).valid, true);
  const outcome = await fix.run({...request, clear: true});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
  assert.equal(outcome.output.result, 'draft');
  assert.equal(record.data.Value, '');

  for (const invalid of [
    {clear: false},
    {clear: true, secretRef: {env_var: 'LOGINOM_ADMIN_SECRET_FIXTURE'}},
    {clear: true, value: ''},
    {clear: true, name: 'RAMLimitKB'},
  ]) {
    const input = {...identity, ...request, ...invalid};
    assert.equal(validate(input).valid, false);
    assert.throws(() => validateActionParameters(schema, input));
    assert.throws(() => prepare(input, fix), /secretRef|Unexpected admin command parameter|private server setting name/);
  }
});

test('private settings require references and omit resolved values from preparation, receipts and logs', async t => {
  const mask = String.fromCharCode(27).repeat(8);
  const fix = adminFixture('ServerSettingsForm');
  const names = ['Password', 'OpenIDSecret', 'LogFileName', 'Bind', 'UnixSocket', 'SSLCertificateFile', 'SSLPrivateKeyFile'];
  const records = names.map(Name => ({data: {Category: 'Synthetic category', Name, Value: mask}}));
  const plugin = cellEditor(fix, record => fix.field(fix.form, 'txt', record.data.Value));
  fix.grid(fix.form, 'grdSettings', records, [{itemId: 'colValue', dataIndex: 'Value'}], {findPlugin: () => plugin});
  const value = 'synthetic-private-value';
  const secretRef = {env_var: 'LOGINOM_ADMIN_SECRET_FIXTURE'};
  const previous = process.env[secretRef.env_var];
  process.env[secretRef.env_var] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[secretRef.env_var];
    else process.env[secretRef.env_var] = previous;
  });
  for (const record of records) {
    const request = {command: 'server_settings_edit_secret', category: record.data.Category, name: record.data.Name};
    assert.throws(() => prepare({...request, value}), /Unexpected admin command parameter/);
    assert.throws(() => prepare({...request, secretRef, value}), /Unexpected admin command parameter/);
    const admitted = prepare({...request, secretRef});
    assert.equal(JSON.stringify(admitted).includes(value), false);
    assert.equal(JSON.stringify(admitted.parameters).includes(secretRef.env_var), false);
    const redactor = createRedactor();
    op.beforeExecute({id: identity.operation_id, ...admitted}, fix.workspaceContext.studioWorkspace, redactor);
    assert.equal(redactor.text(value), '[redacted]');
    op.cleanup(admitted);
    const outcome = await fix.run({...request, secretRef});
    assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
    assert.equal(record.data.Value, value);
    const logged = op.redactForLog({...admitted, outcome});
    const text = JSON.stringify(logged);
    assert.equal(JSON.stringify(outcome).includes(value), false);
    assert.equal(text.includes(secretRef.env_var), false);
    assert.equal(text.includes(value), false);
    assert.equal(text.includes(record.data.Name), false);
    assert.equal(text.includes('\\u001b'), false);
  }
});

test('provider test returns only observed error status and leaves token values unread', async () => {
  const fix = adminFixture('ServerSettingsForm');
  const record = {data: {Category: 'Параметры OpenID', Name: 'openid-test'}};
  const cell = fix.button(fix.form, 'colValue_openid-test', () => {
    const modal = fix.modal('OpenIDTestForm', 'bg.admin.view.OpenIDTestForm');
    fix.add(modal, 'txtToken', {getValue: () => assert.fail('token value read')},
      {className: 'x-form-invalid-field', attrs: {'data-errorqtip': 'synthetic-private-error'}});
    fix.button(modal, 'p.h;close', () => modal.remove());
  });
  fix.grid(fix.form, 'grdSettings', [record], [{itemId: 'colValue'}], {getView: () => ({getCell: () => cell})});
  const outcome = await fix.run({command: 'server_settings_test', category: record.data.Category, name: record.data.Name});
  assert.equal(outcome.status, 'SUCCEEDED', outcome.error?.code);
  assert.equal(outcome.output.error_detected, true);
  assert.equal(JSON.stringify(outcome).includes('synthetic-private-error'), false);
});

test('RoleMapingForm keeps all eight positions and reopens the applied draft', async () => {
  const fix = adminFixture('ServerSettingsForm');
  const column = {itemId: 'colValue', dataIndex: 'Value'};
  const record = {data: {Category: 'Параметры OpenID', Name: 'UserRoleNameMap', Value: Array(8).fill('')}};
  const plugin = cellEditor(fix, row => {
    const control = fix.field(fix.form, 'txt', row.data.Value);
    fix.button(control.el.dom, 'trg_roles', () => {
      const modal = fix.modal('ServerSettingsForm;RoleMapingForm', 'bg.admin.view.RoleMapingForm');
      const slots = row.data.Value.map(Value => ({data: {Value}}));
      const positionEditor = cellEditor(fix, slot => fix.field(modal, 'txt', slot.data.Value));
      fix.grid(modal, 'grdPermissions', slots, [column], {findPlugin: () => positionEditor});
      fix.button(modal, 'btnApply', () => {
        control.setValue(slots.map(slot => slot.data.Value));
        modal.remove();
      });
      fix.button(modal, 'btnCancel', () => modal.remove());
    });
    return control;
  });
  fix.grid(fix.form, 'grdSettings', [record], [column], {findPlugin: () => plugin});
  const request = {command: 'server_settings_nested_edit', category: record.data.Category, name: record.data.Name,
    items: ['Role One', '', 'Role Three', '', '', '', '', '']};
  const cancel = await fix.run({...request, mode: 'cancel'});
  assert.equal(cancel.output.result, 'cancelled');
  assert.deepEqual(record.data.Value, Array(8).fill(''));
  const applied = await fix.run({...request, mode: 'apply'});
  assert.equal(applied.status, 'SUCCEEDED', applied.error?.code);
  assert.deepEqual(record.data.Value, request.items);
  assert.throws(() => prepare({...request, mode: 'apply', items: ['Role One', 'Role Three']}), /editor inputs/);
});

test('from Administration home, the command opens the exact tile before using the page', async () => {
  const fix = adminFixture('AdminStartForm');
  const other = fix.add(fix.form, 'title_0', null, {text: 'Пользователи'});
  other.dispatchEvent = () => assert.fail('wrong Administration tile');
  const tile = fix.add(fix.form, 'title_3', null, {text: 'Параметры'});
  const settings = fix.add(fix.document.body, 'MF;TF-1;ServerSettingsForm', null);
  const save = fix.add(settings, 'btnSave', {disabled: true});
  save.click = () => assert.fail('attempted to save a clean settings form');
  tile.dispatchEvent = event => {
    assert.equal(event.type, 'dblclick');
    fix.controller.FController = {FView: {el: {dom: settings}}};
  };
  fix.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const result = await fix.run({command: 'server_settings_save', ...isolated});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.result, 'unchanged');
});

test('settings save requires both acknowledgements and waits for the dirty button to clear', async () => {
  const fix = adminFixture('ServerSettingsForm');
  fix.grid(fix.form, 'grdSettings', []);
  let saves = 0;
  const save = fix.button(fix.form, 'btnSave', () => {
    saves += 1;
    fix.timers.push(tick => {
      if (tick >= 2) fix.components.get(save.id).disabled = true;
    });
  });
  const result = await fix.run({command: 'server_settings_save', ...isolated});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.result, 'applied');
  assert.equal(result.output.package_saved, false);
  assert.equal(saves, 1);
  assert.ok(fix.tickCount() >= 2);
});

test('ClaimsToVariables and PythonEnvs edit the same StringListEditorForm contract', async () => {
  for (const [Name, Category, tid] of [
    ['ClaimsToVariables', 'Параметры OpenID', 'ClaimsToVariablesForm'],
    ['PythonEnvs', '\u200BПараметры компонента: Python', 'StringListEditorForm'],
  ]) {
    const fix = adminFixture('ServerSettingsForm');
    const column = {itemId: 'colValue', dataIndex: 'Value'};
    const deletion = {itemId: 'colDelete'};
    const record = {data: {Name, Category, Value: ['old']}};
    const plugin = cellEditor(fix, row => {
      const field = fix.field(fix.form, 'txt', row.data.Value);
      fix.button(field.el.dom, 'trg_roles', () => {
        const modal = fix.modal('ServerSettingsForm;' + tid, 'bg.admin.view.StringListEditorForm');
        const entries = row.data.Value.map(Value => ({data: {Value}}));
        const editor = cellEditor(fix, item => fix.field(modal, 'txt', item.data.Value));
        const view = {getCell: item => fix.button(modal, 'item-delete', () => {
          entries.splice(entries.indexOf(item), 1);
        })};
        fix.grid(modal, 'grdList', entries, [column, deletion], {findPlugin: () => editor, getView: () => view});
        fix.button(modal, 'btnAdd', () => {
          const item = {data: {Value: ''}};
          entries.push(item);
          editor.startEdit(item, column);
        });
        fix.button(modal, 'btnApply', () => {
          field.setValue(entries.map(item => item.data.Value));
          modal.remove();
        });
        fix.button(modal, 'btnCancel', () => modal.remove());
      });
      return field;
    });
    fix.grid(fix.form, 'grdSettings', [record], [column], {findPlugin: () => plugin});
    const request = {command: 'server_settings_nested_edit', name: Name, category: Category, mode: 'apply'};
    const added = await fix.run({...request, items: ['alpha', 'beta']});
    assert.equal(added.output.result, 'draft', added.error?.code);
    assert.deepEqual(record.data.Value, ['alpha', 'beta']);
    const removed = await fix.run({...request, items: ['gamma']});
    assert.equal(removed.output.result, 'draft', removed.error?.code);
    assert.deepEqual(record.data.Value, ['gamma']);
  }
});

test('AllowURLsForm switches rbAny and rbList and preserves the exact list draft', async () => {
  const fix = adminFixture('ServerSettingsForm');
  const Name = 'AllowedLinkURLs';
  const Category = 'Параметры безопасности';
  const record = {data: {Name, Category, Value: {any: true, text: ''}}};
  const column = {itemId: 'colValue', dataIndex: 'Value'};
  const plugin = cellEditor(fix, row => {
    const top = fix.field(fix.form, 'txt', row.data.Value);
    fix.button(top.el.dom, 'trg_roles', () => {
      const modal = fix.modal('ServerSettingsForm;AllowURLsForm', 'bg.admin.view.AllowURLsForm');
      const any = fix.field(modal, 'rbAny', row.data.Value.any);
      const list = fix.field(modal, 'rbList', !row.data.Value.any);
      const text = fix.field(modal, 'txtURLs', row.data.Value.text);
      fix.button(modal, 'rbList;DisplayEl', () => { any.setValue(false); list.setValue(true); });
      fix.button(modal, 'rbAny;DisplayEl', () => { any.setValue(true); list.setValue(false); });
      fix.button(modal, 'btnApply', () => {
        top.setValue({any: any.getValue(), text: text.getValue()});
        modal.remove();
      });
      fix.button(modal, 'btnCancel', () => modal.remove());
    });
    return top;
  });
  fix.grid(fix.form, 'grdSettings', [record], [column], {findPlugin: () => plugin});
  const base = {command: 'server_settings_nested_edit', name: Name, category: Category, mode: 'apply'};
  const result = await fix.run({...base, url_mode: 'list', items: ['https://example.invalid/', 'ftp://']});
  assert.equal(result.output.result, 'draft', result.error?.code);
  assert.deepEqual(record.data.Value, {any: false, text: 'https://example.invalid/\nftp://'});
  const any = await fix.run({...base, url_mode: 'any'});
  assert.equal(any.output.result, 'draft', any.error?.code);
  assert.equal(record.data.Value.any, true);
});
