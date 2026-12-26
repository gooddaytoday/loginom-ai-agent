import {validateActionParameters} from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

import {adminManageUsers} from './admin-manage-users.mjs';
import {adminManageServer} from './admin-manage-server.mjs';

const key = 'admin.manage';
const modes = {
  user_delete: ['cancel', 'user_only', 'user_and_data'],
  shared_dir_delete: ['cancel', 'unregister_only', 'with_data'],
  session_stop: ['confirm', 'cancel'],
  session_close: ['confirm', 'cancel'],
};
const userFields = ['full_name', 'roles', 'permissions', 'blocked', 'auth_mode', 'external_name', 'secretRef', 'must_change_password'];
const inputs = {
  user_create: ['login', ...userFields],
  user_edit: ['login', ...userFields],
  user_set_roles: ['login', 'roles'],
  user_set_permissions: ['login', 'permissions'],
  user_set_blocked: ['login', 'blocked'],
  user_set_auth_mode: ['login', 'auth_mode', 'external_name', 'secretRef', 'must_change_password'],
  user_delete: ['login', 'mode'],
  shared_dir_create: ['name', 'grants'],
  shared_dir_permissions_edit: ['name', 'grants', 'mode'],
  shared_dir_delete: ['name', 'mode'],
  session_stop: ['session_key', 'node_type', 'child_count', 'mode'],
  session_close: ['session_key', 'node_type', 'child_count', 'mode'],
  pool_clean: [],
  maintenance_set: ['enabled', 'message'],
  send_message_to_all: ['message', 'allow_broadcast'],
  server_settings_edit: ['category', 'name', 'value'],
  server_settings_edit_secret: ['category', 'name', 'secretRef', 'clear'],
  server_settings_nested_edit: ['category', 'name', 'items', 'url_mode', 'mode'],
  server_settings_save: [],
  server_settings_test: ['category', 'name'],
};
const roleNames = ['designer', 'viewer', 'runner', 'admin'];
const permissionNames = ['allow_publish', 'allow_password_save', 'global_file_storage', 'scheduler_full_access'];
const flags = ['allow_server_mutation', 'confirm_isolated_stand'];
const bool = {type: 'boolean'};
const string = (maxLength, minLength = 0) => ({type: 'string', minLength, maxLength});
const secretRefSchema = studioObjectSchema({
  env_var: {...string(128, 1), pattern: '^LOGINOM_ADMIN_SECRET_[A-Z0-9_]+$'},
});
const privateSettings = [
  'Password', 'OpenIDSecret', 'LogFileName', 'Bind', 'UnixSocket', 'SSLCertificateFile', 'SSLPrivateKeyFile',
  'UserStorageDirectory', 'SessionBackupDirectory', 'Host', 'Account', 'BaseDN', 'Filter',
  'RedirectURI', 'OpenIDClient', 'AuthEndpoint', 'TokenEndpoint', 'UserInfoEndpoint', 'PythonExe',
];
// Distinct non-private ServerSettingsForm Name keys from administration/technical.md (E101–E131).
const publicSettings = [
  'Port', 'ConnectionSecurity', 'UseSASL', 'NoCheckCertificate', 'AccountAuth',
  'NameAttribute', 'FullNameAttribute', 'DefaultUserRole', 'ldap-test',
  'OpenIDProviderName', 'OpenIDScope', 'UserNameFromToken', 'UserNameClaim', 'UserFullNameClaim',
  'RolesClaim', 'UserRoleNameMap', 'ClaimsToVariables', 'FoldersClaim', 'AutoGetToken',
  'UpdateUserName', 'UpdateUserRole', 'AllowUsersWithoutRole', 'ResponseMode', 'openid-test',
  'AlwaysVerifySSLCerts', 'AlwaysVerifyHTTPSCerts', 'IdleLockTimeout', 'IdleDisconnectTimeout',
  'ProhibitReconnectChangeIP', 'ReconnectRequiresAuth', 'FailedLoginCountLimit', 'FailedLoginTimeout',
  'DisableUserMultiSession', 'AdminMultiSessionRestriction', 'AllowedImageURLs', 'AllowedLinkURLs',
  'PolicyPreset', 'MinLength', 'MaxLength', 'Digits', 'Lowercase', 'Uppercase', 'Special',
  'LoggerType', 'MinLogLevel', 'TraceExceptions', 'NeedPackageName', 'LogRowCount', 'LogFileOperations',
  'NeedDN', 'LogFileRewrite', 'LogFileMaxSize', 'LogFileMaxIndex',
  'UnixSocketMode', 'WSPort', 'WSSPort', 'PingPeriod', 'SessionKeepAlive',
  'RAMLimitKB', 'RAMLimitRatio', 'PackagePoolSize', 'ThreadPoolSize', 'PublishedPackagesUpdatePeriod',
  'StopTimeout', 'MaxSchedulerHistoryDays', 'DeactivateUpstreamOnCompletion', 'LocaleName',
  'Disabled', 'PythonExePassEnv', 'PythonPyEnv', 'PythonEnvs', 'PythonAllowUnknownEnvs',
  'PythonPyEnvUsageType', 'PythonContainerCLI',
];
const resolvedSecrets = new WeakMap();
const checks = keys => studioObjectSchema(Object.fromEntries(keys.map(name => [name, bool])), []);
const command = {enum: Object.keys(inputs)};
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command};
const required = ['operation_id', ...Object.keys(identity)];
const properties = {
  operation_id: STUDIO_ID_SCHEMA, ...identity,
  login: string(127, 1), full_name: string(255), auth_mode: {enum: [1, 2, 3, 4]}, external_name: string(255),
  secretRef: secretRefSchema, must_change_password: bool, blocked: bool,
  roles: checks(roleNames), permissions: checks(permissionNames),
  name: string(256, 1), category: string(256, 1),
  grants: {type: 'array', minItems: 1, maxItems: 200, items: studioObjectSchema({
    login: string(127, 1), granted: bool,
  })},
  session_key: string(1024, 1), node_type: {oneOf: [string(128, 1), {type: 'integer'}]},
  child_count: {type: 'integer', minimum: 0},
  mode: {enum: [...new Set(Object.values(modes).flat().concat('apply'))]},
  enabled: bool, message: string(5000), allow_broadcast: {const: true},
  allow_server_mutation: {const: true}, confirm_isolated_stand: {const: true},
  value: {description: 'Public server setting value only.',
    oneOf: [string(8192), {type: 'number'}, bool, {const: null}]},
  clear: {const: true, description: 'Clear a private server setting without a secretRef.'},
  items: {type: 'array', maxItems: 200, items: string(2048)},
  url_mode: {enum: ['list', 'any']},
};
const {value: scalarValue, clear: clearPrivate, ...nonScalarProperties} = properties;
const setting = {
  operation_id: properties.operation_id, ...identity, category: properties.category,
};
const privateSetting = {
  ...setting, command: {const: 'server_settings_edit_secret'}, name: {enum: privateSettings},
};
const settingRequired = [...required, 'category', 'name'];
// OpenAI and Azure preserve enums and object closure when lowering schemas.
const inputSchema = {
  ...studioObjectSchema(properties, required),
  oneOf: [
    studioObjectSchema({
      ...nonScalarProperties,
      command: {enum: command.enum.filter(name => name !== 'server_settings_edit' && name !== 'server_settings_edit_secret')},
    }, required),
    studioObjectSchema({...setting, command: {const: 'server_settings_edit'}, name: {enum: publicSettings}, value: scalarValue},
      [...settingRequired, 'value']),
    studioObjectSchema({...privateSetting, secretRef: secretRefSchema}, [...settingRequired, 'secretRef']),
    studioObjectSchema({...privateSetting, clear: clearPrivate}, [...settingRequired, 'clear']),
  ],
};
const needsIsolation = ({command, mode}) => ['shared_dir_create', 'pool_clean', 'maintenance_set', 'server_settings_save'].includes(command)
  || command === 'user_delete' && mode === 'user_and_data' || command === 'shared_dir_delete' && mode !== 'cancel';
const normalizedLogin = value => String(value ?? '').trim().toLowerCase();

export const adminManageOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_admin_manage',
    description: 'Manage Studio users, shared folders, sessions and server settings from a prepared Administrator session. '
      + 'E299 can leave Studio unresponsive: user_and_data deletion, shared-folder creation/deletion, pool cleanup, maintenance and server settings Save '
      + 'require explicit approval and both allow_server_mutation=true and confirm_isolated_stand=true on a temporary isolated stand. '
      + 'Broadcast requires allow_broadcast=true and reaches the sender too. Use server_settings_edit for public scalar settings. '
      + 'Use server_settings_edit_secret with secretRef.env_var or clear=true for private settings. '
      + 'For secretRef, supply only a LOGINOM_ADMIN_SECRET_* variable name. '
      + 'Creating a local administrator requires a password reference. '
      + 'See references/studio/admin-manage.md.',
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 30000,
    output_schema: studioObjectSchema({
      ...identity, package_saved: {const: false},
      result: {enum: ['applied', 'cancelled', 'draft', 'unchanged', 'test_observed']},
      error_detected: bool, enabled: bool,
    }, [...Object.keys(identity), 'package_saved', 'result']),
  },
  prepare(request, context) {
    const {command, login, name, category, mode, message, value, items, grants, secretRef, clear} = request;
    if (!Object.hasOwn(inputs, command)) throw Error('Choose an admin command');
    if (modes[command] && !modes[command].includes(mode)) throw Error('Choose an explicit mode for this command');
    if (needsIsolation(request) && !flags.every(flag => request[flag] === true)) {
      throw Error('E299 requires allow_server_mutation=true and confirm_isolated_stand=true');
    }
    const accepted = ['operation_id', ...Object.keys(identity), ...inputs[command], ...(needsIsolation(request) ? flags : [])];
    if (Object.keys(request).some(field => !accepted.includes(field))) throw Error('Unexpected admin command parameter');
    if (Object.hasOwn(request, 'secretRef')) {
      try { validateActionParameters(secretRefSchema, secretRef, 'secretRef'); }
      catch { throw Error('Specify secretRef.env_var with a LOGINOM_ADMIN_SECRET_* variable name'); }
    }
    if ([login, name, category, message, value, ...(items ?? [])]
      .some(field => typeof field === 'string' && field.includes('\u001b'))) throw Error('Masked input is forbidden');
    if (command.startsWith('user_')) {
      if (!login?.trim() || login.length > 127) throw Error('Choose one exact login of up to 127 characters');
      if (command === 'user_create' && request.auth_mode === 1 && request.roles?.admin === true && !secretRef)
        throw Error('Creating a local administrator requires a password via secretRef');
      if (command === 'user_edit' && !userFields.some(field => Object.hasOwn(request, field))) throw Error('Specify user edits');
      for (const [suffix, field] of [['roles', 'roles'], ['permissions', 'permissions']]) {
        if ((request[field] || command === 'user_set_' + suffix) && !Object.keys(request[field] ?? {}).length)
          throw Error('Specify at least one requested flag');
      }
      if (command === 'user_set_blocked' && typeof request.blocked !== 'boolean') throw Error('Specify blocked');
      if (command === 'user_set_auth_mode' && ![1, 2, 3, 4].includes(request.auth_mode)) throw Error('Specify auth_mode');
    }
    if (command.startsWith('shared_dir_')) {
      if (!name?.trim()) throw Error('Choose one exact shared directory name');
      if (command === 'shared_dir_create' && (name !== name.trim() || name.endsWith('.') || /[\\/:*?"<>|\x00-\x1f]/.test(name)
        || ['.', '..', 'sys', 'service', 'dis', 'vcs'].includes(name.toLowerCase()))) throw Error('Invalid shared directory name');
      if (command === 'shared_dir_permissions_edit' && (!['apply', 'cancel'].includes(mode) || !grants?.length))
        throw Error('Specify grants and mode=apply or cancel');
      if (grants && new Set(grants.map(grant => normalizedLogin(grant.login))).size !== grants.length)
        throw Error('Choose unique access entries');
    }
    if (command.startsWith('session_') && (!request.session_key || request.node_type === undefined
      || !Number.isSafeInteger(request.child_count) || request.child_count < 0))
      throw Error('Specify session_key, node_type and child_count');
    if (command === 'maintenance_set' && (typeof request.enabled !== 'boolean'
      || (message !== undefined && (typeof message !== 'string' || message.length > 512 || !request.enabled))))
      throw Error('Specify enabled and a message of at most 512 characters only when enabling maintenance');
    if (command === 'send_message_to_all' && (request.allow_broadcast !== true || !message?.trim() || message.length > 5000))
      throw Error('Broadcast requires allow_broadcast=true and a nonempty message of at most 5000 characters');
    if (inputs[command].includes('category') && (!category?.replace(/^\u200B+/, '') || !name?.trim()))
      throw Error('Choose the exact category and setting name');
    if (command === 'server_settings_edit') {
      if (!publicSettings.includes(name)) throw Error('Choose a public server setting name');
      validateActionParameters(scalarValue, value, 'value');
    }
    if (command === 'server_settings_edit_secret') {
      if (!privateSettings.includes(name)) throw Error('Choose a private server setting name');
      if (Object.hasOwn(request, 'clear') ? clear !== true || secretRef : !secretRef)
        throw Error('Private server settings require exactly one of secretRef or clear=true');
    }
    if (command === 'server_settings_test' && !['ldap-test', 'openid-test'].includes(name))
      throw Error('Choose ldap-test or openid-test');
    if (command === 'server_settings_nested_edit' && (!['apply', 'cancel'].includes(mode)
      || (!['AllowedImageURLs', 'AllowedLinkURLs'].includes(name) && request.url_mode !== undefined)
      || (['AllowedImageURLs', 'AllowedLinkURLs'].includes(name) && (!request.url_mode
        || request.url_mode === 'any' && items?.length))
      || (request.url_mode !== 'any' && !Array.isArray(items))
      || (request.url_mode === 'list' && items?.some(item => /[\r\n]/.test(item)))
      || (name === 'UserRoleNameMap' && items?.length !== 8)))
      throw Error('Choose mode and the matching list or URL editor inputs');
    const prepared = prepareStudioScenario(request, context, {writable: false, extraTask: {key, writable: false}});
    if (command === 'user_delete' && normalizedLogin(login) === normalizedLogin(prepared.checkpoint.account))
      throw Error('Self-deletion is forbidden');
    const {secretRef: _secretRef, ...parameters} = prepared.parameters;
    return {...prepared, parameters};
  },
  beforeExecute({browserTask}, _workspace, redactor) {
    const {command, secretRef} = browserTask.parameters;
    if (!secretRef) return;
    const value = process.env[secretRef.env_var];
    const password = command.startsWith('user_');
    if (value === undefined || value.includes('\u001b') || value.length > (password ? 1024 : 8192)
      || (password && !value.trim())) throw Error('ADMIN_SECRET_REF_UNAVAILABLE');
    redactor?.prime?.({secret: value});
    resolvedSecrets.set(browserTask.parameters, value);
  },
  browserCode(task) {
    const {secretRef, clear, ...parameters} = task.parameters;
    const value = resolvedSecrets.get(task.parameters);
    resolvedSecrets.delete(task.parameters);
    if (secretRef && value === undefined) throw Error('ADMIN_SECRET_REF_UNAVAILABLE');
    return makeStudioBrowserCode(runAdminManage, {...task, parameters}, makeStudioReceipt, adminInStudio,
      adminManageUsers, adminManageServer, clear === true ? '' : value ?? null);
  },
  cleanup({browserTask}) {
    resolvedSecrets.delete(browserTask.parameters);
  },
  redactForLog(record) {
    if (record.parameters) {
      const {browserTask: _browserTask, ...entry} = record;
      return {...entry, parameters: {command: record.parameters.command}, checkpoint: null};
    }
    return record;
  },
  validateReceipt({parameters}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const {output} = outcome;
    const expected = parameters.mode === 'cancel' ? ['cancelled']
      : parameters.command === 'server_settings_test' ? ['test_observed']
        : ['server_settings_edit', 'server_settings_edit_secret', 'server_settings_nested_edit'].includes(parameters.command) ? ['draft']
          : ['server_settings_save', 'maintenance_set'].includes(parameters.command) ? ['applied', 'unchanged'] : ['applied'];
    if (output.command !== parameters.command || output.document_id !== parameters.document_id
      || output.workflow_id !== parameters.workflow_id || output.package_saved
      || !expected.includes(output.result) || outcome.effect_possible !== !['cancelled', 'unchanged'].includes(output.result)
      || (parameters.command === 'server_settings_test') !== (typeof output.error_detected === 'boolean')
      || (parameters.command === 'maintenance_set' && output.enabled !== parameters.enabled))
      throw Error('Admin receipt differs from the admitted request');
  },
  uncertainCode: 'ADMIN_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original receipt and current Studio state before repeating an admin action.',
};

async function runAdminManage(page, task, runtime, poll, _evaluate, receipt, operate, adminUsers, adminServer, privateValue) {
  try {
    const code = `(${operate})(${runtime},${poll},${JSON.stringify(task)},${adminUsers},${adminServer},${JSON.stringify(privateValue)})`;
    return receipt(task, {actionKey: task.key, ...await page.evaluate(code)});
  } catch {
    return receipt(task, {actionKey: task.key, status: 'AMBIGUOUS', effectPossible: true,
      cleanupComplete: false, code: 'ADMIN_MANAGE_UNCONFIRMED'});
  }
}

async function adminInStudio(runtime, poll, task, users, server, privateValue) {
  const ui = runtime(task);
  const input = task.parameters;
  let started = false;
  let effectPossible = false;
  let reason = 'ADMIN_MANAGE_UNCONFIRMED';
  let message;
  const cleanup = [];
  function require(condition, code = 'ADMIN_CONTROL_UNVERIFIED') {
    if (!condition) {
      reason = code;
      throw Error(code);
    }
  }

  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const initial = prep?.receipts?.get(task.sourceOperation);
  const owner = initial?.stepSession;
  const workspace = main?.Items?.Workspace;
  const activeTab = () => workspace?.getActiveTab?.();
  const activeView = () => activeTab()?.Controller?.FController;
  let boundTab;
  let boundView;
  const guard = () => require(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
    && app?.Version === task.build && globalThis.__loginomDockPreparationV1 === prep && prep?.document === document
    && prep.id === task.documentId && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && prep.receipts.get(task.sourceOperation) === initial && initial?.phase === 'verified'
    && initial.workflowId === task.workflowRef.workflow_id
    && JSON.parse(initial.request ?? '{}').session === task.sessionId
    && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
    && conn?.Connected === true && conn.Session && main.FReconnecting !== true && main.FMapTree.FServerConnection === conn
    && conn.UserName === task.account && owner?.account === task.account && owner.connection === conn
    && owner.nativeSession === conn.Session && owner.remote === conn.FRemoteSession && owner.local === conn.FSession
    && (!boundTab || activeTab() === boundTab && activeView() === boundView
      && ui.visible(boundTab.tab?.el?.dom) && boundTab.tab.el.dom.classList.contains('x-tab-active')),
  'ADMIN_SESSION_CHANGED');

  const matching = (tid, root = document) => ui.one(ui.all('[data-tid]', root).filter(element => {
    const tag = element.getAttribute('data-tid').replace(/^msgbox-\d+(?=;|$)/, 'msgbox');
    return tag === tid || tag.endsWith(';' + tid);
  }));
  const cmp = (root, tid) => ui.native(matching(tid, root));
  const usable = (element, control = ui.native(element)) => ui.visible(element) && element.disabled !== true
    && !element.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')
    && control?.isDisabled?.() !== true && control?.disabled !== true;
  const owned = new Set();
  const ready = (modal = null, menu = null) => {
    const state = ui.classifyOverlays({prep, expectedModal: modal, ownedWizard: modal});
    return (!modal || ui.visible(modal))
      && !state.errorDialogs.some(el => el !== modal)
      && state.foreignDialogs.every(el => modal && owned.has(el))
      && state.menus.every(el => el === menu || menu?.contains(el))
      && state.blockingMasks.length === 0;
  };
  const wait = async (probe, code, ms = 3500, describe) => {
    reason = code;
    return poll({waitForTimeout: delay => new Promise(resolve => setTimeout(resolve, delay))},
      Math.min(task.deadline - 100, Date.now() + ms), () => {
        guard();
        return probe();
      }, {intervalMs: 40}).catch(error => {
      if (reason === code) message = describe?.();
      throw error;
    });
  };
  const mark = () => { effectPossible = true; };
  const click = (element, {modal, menu, effect = false} = {}) => {
    guard();
    require(ready(modal, menu) && usable(element));
    if (effect) mark();
    element.click();
  };
  const button = (root, tid, options) => {
    const element = matching(tid, root);
    require(ui.native(element));
    click(element, options);
  };
  const field = (root, tid) => {
    const control = cmp(root, tid);
    require(typeof control?.getValue === 'function');
    return control;
  };
  // ExtJS can lock the DOM input for anti-autofill or picker-only controls.
  const editable = control => usable(control?.el?.dom, control) && control.readOnly !== true;
  const valid = (root, control) => !ui.all('.x-form-invalid-field[data-errorqtip]', root).length
    && control?.isValid?.() !== false && !control?.getActiveErrors?.()?.length;
  const set = (control, value) => {
    guard();
    if (!editable(control) || typeof control.setValue !== 'function') {
      const tid = control?.el?.dom?.getAttribute('data-tid')?.split(';').at(-1);
      require(false, /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(tid ?? '')
        ? 'ADMIN_FIELD_READONLY:' + tid : 'ADMIN_FIELD_READONLY');
    }
    control.setValue(value);
    require(control.getValue() === value && valid(control.el.dom, control), 'ADMIN_VALUE_REJECTED');
  };
  const rows = component => {
    const snapshot = ui.readCompleteStoreRows(component?.getStore?.(), {maxItems: 10000});
    return snapshot.complete ? snapshot.items : null;
  };
  const select = (component, row, modal) => {
    guard();
    const selection = component?.getSelectionModel?.();
    require(ready(modal) && row && typeof selection?.select === 'function', 'ADMIN_TARGET_UNVERIFIED');
    selection.select(row);
    require(selection.getSelection()?.length === 1 && selection.getSelection()[0] === row, 'ADMIN_TARGET_UNVERIFIED');
    return selection;
  };
  const unique = matches => {
    require(matches?.length === 1, 'ADMIN_TARGET_UNVERIFIED');
    return matches[0];
  };
  const currentForm = name => {
    const view = activeView();
    const card = activeTab();
    const root = view?.FView?.el?.dom ?? view?.View?.el?.dom ?? card?.el?.dom;
    const tid = root?.getAttribute('data-tid');
    if (!ui.visible(root)) return null;
    return tid === name || tid?.endsWith(';' + name) ? root : matching(name, root);
  };
  const form = name => {
    guard();
    const element = currentForm(name);
    require(element, 'ADMIN_PAGE_REQUIRED');
    return element;
  };
  const ensureForm = async (name, label) => {
    if (currentForm(name)) return;
    if (!currentForm('AdminStartForm')) {
      const current = activeTab()?.el?.dom ?? activeView()?.FView?.el?.dom;
      const crumb = current && matching('cnrNaviMode;b.s_Сервер>Администрирование', current);
      const admin = ui.one(ui.exact('MF;cntMain;tlbMainToolbar;btnAdmin'));
      click(crumb ?? admin);
    }
    const start = await wait(() => ready() && currentForm('AdminStartForm'), 'ADMIN_NAVIGATION_UNCONFIRMED');
    const tile = unique(ui.all('[data-tid]', start).filter(el => /(?:^|;)title_[0-3]$/.test(el.getAttribute('data-tid'))
      && ui.text(el) === label));
    guard();
    require(ready() && usable(tile), 'ADMIN_NAVIGATION_UNCONFIRMED');
    tile.dispatchEvent(new MouseEvent('dblclick', {bubbles: true, cancelable: true, detail: 2}));
    await wait(() => ready() && currentForm(name), 'ADMIN_NAVIGATION_UNCONFIRMED');
  };
  const closed = (modal, parent = null) =>
    wait(() => !ui.visible(modal) && ready(parent), 'ADMIN_DIALOG_UNCONFIRMED');
  const dialog = (find, cancel, className) => wait(() => {
    const modal = find();
    if (!modal || owned.has(modal) || (className && ui.native(modal)?.$className !== className) || !ready(modal)) return null;
    owned.add(modal);
    if (cancel) cleanup.push(() => {
      if (ui.visible(modal)) button(modal, cancel, {modal});
    });
    return modal;
  }, 'ADMIN_DIALOG_UNVERIFIED');

  const labels = {yes: ['Да'], no: ['Нет'], cancel: ['Отмена'], ok: ['OK', 'ОК']};
  const messageBox = async (signature, captions = labels) => {
    const matches = root => Object.keys(labels).every(id => {
      const element = matching('msgbox;tlb;' + id, root);
      if (!signature.includes(id)) return !element;
      return usable(element) && ui.native(element) && captions[id].includes(ui.text(element));
    });
    const modal = await dialog(() => {
      const candidate = ui.one(ui.all('.x-message-box').filter(el => !owned.has(el)));
      return candidate && matches(candidate) ? candidate : null;
    }, signature.includes('cancel') ? 'msgbox;tlb;cancel' : signature.includes('no') ? 'msgbox;tlb;no' : null,
    'Ext.window.MessageBox');
    return {modal, choose: (id, effect = false) => {
      require(signature.includes(id) && matches(modal), 'ADMIN_DIALOG_UNVERIFIED');
      button(modal, 'msgbox;tlb;' + id, {modal, effect});
    }};
  };

  try {
    guard();
    require(ready(), 'ADMIN_PAGE_BUSY');
    started = true;
    const api = {ui, input, task, privateValue, require, guard, ready, wait, matching, cmp, usable, field, editable, valid,
      set, rows, select, unique, form, click, button, dialog, closed, messageBox, mark, cleanup};
    const section = [
      ['user_', 'UserListForm', 'Пользователи', users],
      ['shared_dir_', 'SharedDirectoriesForm', 'Общие папки', users],
      ['server_settings_', 'ServerSettingsForm', 'Параметры', server],
    ].find(([prefix]) => input.command.startsWith(prefix));
    const [, name, label, run] = section ?? ['', 'SessionsManagerForm', 'Диспетчер', server];
    await ensureForm(name, label);
    boundTab = activeTab();
    boundView = activeView();
    const output = await run(api);
    guard();
    require(ready(), 'ADMIN_PAGE_BUSY');
    return {status: 'SUCCEEDED', effectPossible, output: {
      document_id: task.documentId, workflow_id: input.workflow_id, command: input.command, ...output,
    }};
  } catch {
    let cleanupComplete = true;
    for (const close of cleanup.reverse()) {
      try { guard(); close(); } catch { cleanupComplete = false; }
    }
    cleanupComplete &&= !started || [...owned].every(el => !ui.visible(el)) && ready();
    return {status: effectPossible || !cleanupComplete ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible, cleanupComplete,
      code: reason, message};
  }
}
