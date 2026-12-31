import { validateActionParameters } from '../action-catalog.mjs';
import { connectionManageOp } from './connection-manage.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { bindFirebird } from './connection-firebird-browser.mjs';

const key = 'connection.firebird';
const commands = ['create', 'read', 'update', 'cancel', 'test', 'delete'];
const protocols = ['tcp', 'netbeui', 'spx'];
const statuses = ['untested', 'on', 'off', 'error'];
const testCategories = [
  'empty_connection_string', 'login_required', 'database_unavailable', 'connection_refused', 'timeout', 'other',
  'unexpected_success',
];
const choices = values => ({ enum: values });
const strings = maxLength => ({ type: 'string', maxLength });
const bool = { type: 'boolean' };
const address = strings(5000);
const label = { ...strings(5000), minLength: 1 };
const fields = {
  label_mode: choices(['auto', 'custom']), title: label, comment: strings(16000),
  connection_string: address, login: strings(5000), character_set: strings(64),
  system_tables: bool, quote_names: bool, clear_pool_on_deactivate: bool, single_session: bool,
  busy_timeout: { type: 'integer', minimum: 0, maximum: 2073600 },
};
const identity = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: choices(commands) };
const dialogFields = { mode: choices(['local', 'remote']), protocol: choices(protocols), server: strings(255), database: address };
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...identity, connection_id: STUDIO_GUID_SCHEMA, label,
  settings: studioObjectSchema(fields, []),
  connection_dialog: studioObjectSchema({ action: choices(['inspect', 'apply', 'cancel']), ...dialogFields }, ['action']),
  allow_deactivate: { const: true }, confirm_delete: { const: true },
}, ['operation_id', ...Object.keys(identity)]);
const snapshot = studioObjectSchema({
  ...fields, title: strings(5000),
  login_prompt: bool,
  without_client: bool,
  editable: studioObjectSchema({ login: bool, login_prompt: bool, password: bool, without_client: bool,
    clear_pool_on_deactivate: bool, busy_timeout: bool }),
});
const ped = name => 'ped' + name + ';ValueControl';
const browserSpec = {
  fields: {
    title: 'fldLabel', label_mode: 'cbxConnectionTitleMode', comment: 'fldDescription',
    connection_string: ped('DatabasePath'), login: ped('Login'), password: ped('Password'),
    login_prompt: ped('LoginPrompt'), without_client: ped('WithoutClient'), system_tables: ped('SystemTables'),
    quote_names: ped('QuotedObjectNames'), character_set: ped('CharacterSet'),
    clear_pool_on_deactivate: ped('ClearPoolOnDeactivate'), single_session: ped('SingleConnectionMode'), busy_timeout: ped('BusyTimeout'),
  },
  types: Object.fromEntries(Object.entries({ ...fields, login_prompt: bool, without_client: bool })
    .map(([name, schema]) => [name, schema.enum ? 'string' : schema.type === 'integer' ? 'number' : schema.type])),
  locks: Object.keys(snapshot.properties.editable.properties),
  statuses, protocols,
};
const outputSchema = studioObjectSchema({
  ...identity, provider: { const: 'firebird' }, connection_id: STUDIO_GUID_SCHEMA, package_saved: { const: false },
  label: strings(5000), status: choices(statuses), active: bool, settings: snapshot, tested_settings: snapshot,
  connection_dialog_state: studioObjectSchema({
    ...dialogFields, applied_string: address, initial_matches_source: bool,
  }, ['initial_matches_source']),
  test_passed: { const: false }, test_error_category: choices(testCategories), live_verified: { const: false },
  rolled_back: { const: true }, deleted: { const: true }, deactivated_for_edit: { const: true },
}, [...Object.keys(identity), 'provider', 'connection_id', 'package_saved']);

function firebirdGuid(value) {
  const match = typeof value === 'string' && /^(\{?)([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function safeFirebirdText(value) {
  if (typeof value !== 'string' || /[\p{Cf}\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|:\/\/|[^\s:@]+:[^\s:@]+@/u.test(value)) {
    return false;
  }
  const credentials = /(?:^|[^\p{L}\p{N}_])(?:(?:password|passwd|pwd|token|secret|(?:api|access|private)[_-]?key|auth(?:orization)?|пароль|токен|секрет|ключ)\s*[:=]|bearer\s+\S)/iu;
  return !credentials.test(value);
}

function firebirdAddress() {
  const hostPattern = '[a-z\\d](?:[a-z\\d-]{0,62})(?:\\.[a-z\\d][a-z\\d-]{0,62})*';
  const server = (value, portAllowed) => {
    if (typeof value !== 'string' || value.length > 255) return false;
    const match = new RegExp('^(' + hostPattern + ')(?:/(\\d{1,5}))?$', 'i').exec(value);
    return Boolean(match && !/^(?:https?|file|ftp|smb|mailto|data|javascript)$/i.test(match[1]) &&
      (!match[2] || (portAllowed && Number(match[2]) >= 1 && Number(match[2]) <= 65535)));
  };
  const database = value => Boolean(typeof value === 'string' && value.trim() === value &&
    /^(?:[a-z]:(?=[/\\]))?[\p{L}\p{N}_./\\ -]+$/iu.test(value) && !/^[/\\]{2}/.test(value) &&
    !/(?:^|[/\\])\.{1,2}(?:$|[/\\])/.test(value) && /[\p{L}\p{N}_]$/u.test(value));
  const compose = ({ mode, protocol, server: name, database: path }) => {
    if (mode === 'local' && path === '') return '';
    if (!database(path)) return null;
    if (mode === 'local') return path;
    if (!server(name ?? '', protocol === 'tcp')) return null;
    if (protocol === 'tcp' && (name.length > 1 || name.includes('/'))) return name + ':' + path;
    if (protocol === 'netbeui') return '\\\\' + name + '\\' + path;
    // A bare user@host is ambiguous. Require an actual database file for SPX.
    if (protocol === 'spx' && /\.(?:fdb|gdb)$/i.test(path)) return name + '@' + path;
    return null;
  };
  const safe = value => {
    if (value === '') return true;
    if (typeof value !== 'string' || value.length > 5000) return false;
    const remote = /^(?:\\\\([^\\]+)\\(.+)|([^@]+)@(.+)|([^:]+):(.+))$/.exec(value);
    if (database(value)) return true;
    return Boolean(remote && compose({ mode: 'remote',
      protocol: remote[1] ? 'netbeui' : remote[3] ? 'spx' : 'tcp',
      server: remote[1] ?? remote[3] ?? remote[5], database: remote[2] ?? remote[4] ?? remote[6],
    }) === value);
  };
  return { compose, safe };
}

export const connectionFirebirdOp = {
  tool: {
    name: 'dock_connection_firebird',
    description: 'Manage Databases → Firebird (UniDAC) in a writable prepared Studio module without saving. ' +
      'Create, read, update, try and roll back settings (cancel), test without entering credentials, or delete ' +
      'with confirm_delete:true. Select by GUID or exact safe label. See references/studio/connections-firebird.md.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: { action_key: key, revision: '1', capability: key, timeout_ms: 85_000, output_schema: outputSchema },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    try { validateActionParameters(inputSchema, request); }
    catch { throw Error('Invalid Firebird request'); }
    const { action, connection_id, label: selectedLabel, settings, connection_dialog: dialog } = request;
    const edits = ['create', 'update', 'cancel', 'test'].includes(action);
    const dialogEdits = dialog && Object.keys(dialog).length > 1;
    const expectsDialogEdits = dialog && (dialog.action === 'apply' || dialogEdits);
    if (Number(connection_id !== undefined) + Number(selectedLabel !== undefined) !== Number(action !== 'create') ||
        (connection_id !== undefined && !firebirdGuid(connection_id)) ||
        (selectedLabel !== undefined && (!selectedLabel.trim() || !safeFirebirdText(selectedLabel) || /[\t\r\n]/u.test(selectedLabel))) ||
        (settings && !edits) || (action === 'update' && !Object.keys(settings ?? {}).length && dialog?.action !== 'apply') ||
        (request.allow_deactivate && !['read', 'update', 'cancel', 'test'].includes(action)) ||
        (request.confirm_delete === true) !== (action === 'delete') ||
        (dialog && !edits && !(action === 'read' && dialog.action === 'inspect')) ||
        (dialog?.action === 'inspect' && dialogEdits) ||
        (expectsDialogEdits && (!dialog.mode || dialog.database === undefined ||
          (dialog.mode === 'local' ? dialog.server !== undefined || dialog.protocol !== undefined : !dialog.server || !dialog.protocol))) ||
        (dialog?.action === 'apply' && settings?.connection_string !== undefined) ||
        (settings?.title !== undefined && (!settings.title.trim() || settings.label_mode === 'auto')) ||
        (settings?.character_set !== undefined && !/^[A-Z\d_]+$/.test(settings.character_set)) ||
        (settings?.login !== undefined && !/^[\p{L}\p{N}_. -]*$/u.test(settings.login)) ||
        [settings?.title, settings?.comment].some(value => value !== undefined && !safeFirebirdText(value))) {
      throw Error('Supply only safe arguments and confirmations for the selected Firebird action');
    }
    const { safe, compose } = firebirdAddress();
    const built = expectsDialogEdits ? compose(dialog) : null;
    if ((settings?.connection_string !== undefined && !safe(settings.connection_string)) ||
        (expectsDialogEdits && built === null)) throw Error('Invalid or unsafe Firebird address');
    if (action === 'create' && (Object.keys(settings ?? {}).length || dialog?.action === 'apply') &&
        !(settings?.connection_string || (dialog?.action === 'apply' && built))) {
      throw Error('Configured Firebird creation requires a nonempty address');
    }
    const prepared = prepareStudioScenario(request, context);
    const { label: _label, settings: _settings, connection_dialog: _dialog, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode(task) {
    const code = makeStudioBrowserCode(runFirebird, task, bindFirebird, makeStudioReceipt, firebirdGuid,
      firebirdAddress, safeFirebirdText, browserSpec);
    if (task.parameters.action !== 'delete') return code;
    const { document_id, workflow_id } = task.parameters;
    // The shared single-card driver removes its unused batch timeout.
    const common = connectionManageOp.browserCode({
      ...task, deadline: task.deadline + connectionManageOp.action.timeout_ms - 35_000,
      key: connectionManageOp.action.action_key, readOnly: false,
      parameters: { document_id, workflow_id, action: 'delete', confirm_delete: true, connection_id: null },
    }).replace('"connection_id":null', '"connection_id":connectionId');
    return '((deleteCard) => ' + code + ')(async (page, connectionId) => ' + common + ')';
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        (p.connection_id !== undefined && o.connection_id !== firebirdGuid(p.connection_id)) ||
        Boolean(o.deleted) !== (p.action === 'delete') || Boolean(o.rolled_back) !== (p.action === 'cancel') ||
        Boolean(o.tested_settings && o.test_error_category && o.test_passed === false && o.live_verified === false) !== (p.action === 'test') ||
        (p.action !== 'delete' && (!o.settings || o.active !== (o.status === 'on'))) ||
        (o.deactivated_for_edit && !p.allow_deactivate)) {
      throw Error('Firebird receipt differs from the admitted request');
    }
  },
  redactForLog(record) {
    // Bridge receipts and executor admission records share this log-only copy.
    const safe = { ...record };
    if (Object.hasOwn(safe, 'parameters')) safe.parameters = {};
    if (Object.hasOwn(safe, 'output')) safe.output = {};
    return safe;
  },
  uncertainCode: 'FIREBIRD_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Firebird operation before repeating any change.',
};

async function runFirebird(page, task, runtime, poll, _evaluate, bind, receipt, guid, addressRules, safeText, spec) {
  const p = task.parameters;
  const { action, document_id, workflow_id } = p;
  const { safe, compose } = addressRules();
  const patch = p.settings ?? {};
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const values = settings => {
    const { editable, ...stored } = settings;
    return stored;
  };
  let handle, target, card, output, failure, sharedResult, dialogState;
  let changed = false, pending = false, clean = false, restoring = false, deactivated = false;
  const fail = code => { throw Error('FIREBIRD_' + code); };
  const ask = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (fn, ms = 5000) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 8000)), fn);
  const control = name => ask('control', name);
  const move = async (name, { method = 'click', effect = false, arm = false, value } = {}) => {
    const selector = await wait(() => control(name));
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await control(name) !== selector || (arm && !await ask('arm', { name, ...arm }))) fail('CONTROL_CHANGED');
    if (effect) pending = true;
    if (method === 'fill') {
      await locator.fill(String(value), options);
      await locator.press('Tab', options);
    } else await locator[method](options);
  };
  const view = () => ask('view');
  const ready = name => wait(async () => await view() === name && await ask('quiet'));
  const current = () => wait(() => ask('row'));
  const inventory = () => wait(() => ask('rows'));
  const snapshot = () => wait(() => ask('snapshot'));
  const enterModule = async () => {
    if (await control('crumb')) await move('crumb');
    else {
      if (await control('navigator')) await move('navigator');
      await move('navigatorRow');
    }
    await ready('module');
  };
  const open = async () => {
    const active = (await current()).status === 'on';
    if (active && !p.allow_deactivate) fail('ACTIVE_DEACTIVATE_REQUIRED');
    if (await control('groupExpand')) await move('groupExpand');
    await move('row');
    await wait(() => ask('selected'));
    const wasPending = pending;
    await move('configure', { arm: true, effect: active });
    const stage = await wait(async () => await view() === 'wizard' ? 'wizard'
      : await control('deactivateNo') ? 'warning' : null);
    if (stage === 'warning') {
      if (!p.allow_deactivate) {
        await move('deactivateNo');
        await ready('list');
        fail('ACTIVE_DEACTIVATE_REQUIRED');
      }
      await move('deactivateYes', { effect: true });
    }
    await ready('wizard');
    if (active || stage === 'warning') deactivated = changed = true;
    pending = wasPending;
  };
  const close = async () => {
    await move('close', { arm: true });
    const confirmation = await wait(async () => await control('closeYes') ? 'confirm'
      : await view() === 'list' && await ask('quiet') && 'closed');
    if (confirmation === 'confirm') await move('closeYes');
    await ready('list');
  };

  const readField = name => wait(() => ask('field', name));
  const set = async (name, value) => {
    const state = await readField(name);
    if (state.value === value) return;
    if (!state.editable) fail('FIELD_DISABLED');
    if (state.choice) {
      await move(['picker', name]);
      await move(['option', name, name === 'label_mode' ? value === 'auto' : name === 'protocol' ? spec.protocols.indexOf(value) : value]);
    } else if (typeof value === 'boolean') await move(['display', name]);
    else await move(['input', name], { method: 'fill', value });
    await wait(async () => (await ask('field', name))?.value === value);
  };
  const editPath = async request => {
    const source = await snapshot();
    if (!safe(source.connection_string)) {
      if (request.action === 'inspect') return { initial_matches_source: false };
      fail('UNSAFE_ADDRESS');
    }
    await move('pathOpen', { arm: true });
    const readParts = () => wait(() => ask('path'));
    const initial = await readParts();
    const matches = compose(initial) === source.connection_string;
    const verified = { initial_matches_source: matches, ...(matches && (initial.mode === 'local'
      ? { mode: initial.mode, database: initial.database } : initial)) };
    if (request.mode) {
      await set(request.mode, true);
      if (request.mode === 'remote') {
        await set('protocol', request.protocol);
        await set('server', request.server);
      }
      await set('database', request.database);
    }
    const apply = request.action === 'apply';
    const applied = apply && compose(request);
    if (apply && compose(await readParts()) !== applied) fail('PATH_UNCONFIRMED');
    await move(apply ? 'pathApply' : 'pathCancel');
    await ready('wizard');
    const after = await snapshot();
    if (apply ? after.connection_string !== applied
      : after.connection_string !== source.connection_string || after.title !== source.title) fail('PATH_UNCONFIRMED');
    return { ...verified, ...(apply && { applied_string: applied }) };
  };
  const configure = async original => {
    const singleSession = patch.single_session ?? original.single_session;
    const clearPool = patch.clear_pool_on_deactivate;
    const clearingChanged = clearPool !== undefined && clearPool !== original.clear_pool_on_deactivate;
    // Done ignores draft changes to the clearing flag while the control is locked.
    if (singleSession && clearingChanged && (action === 'create' || action === 'update' || original.single_session)) {
      fail('POOL_MODE_REQUIRED');
    }
    if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
    if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
    if (patch.label_mode !== undefined || patch.title !== undefined) await set('label_mode', patch.label_mode ?? 'custom');
    for (const name of ['title', 'comment', 'login', 'character_set', 'system_tables', 'quote_names']) {
      if (Object.hasOwn(patch, name)) await set(name, patch[name]);
    }
    const disableSingle = patch.single_session === false;
    if (disableSingle && patch.busy_timeout !== undefined) await set('busy_timeout', patch.busy_timeout);
    if (disableSingle) await set('single_session', false);
    if (clearPool !== undefined && (!original.single_session || disableSingle)) {
      await set('clear_pool_on_deactivate', clearPool);
    }
    if (patch.single_session === true) await set('single_session', true);
    if (!disableSingle && patch.busy_timeout !== undefined) await set('busy_timeout', patch.busy_timeout);
    const trial = await snapshot();
    if (Object.entries(patch).some(([name, value]) => trial[name] !== value) ||
        (clearPool === undefined && trial.clear_pool_on_deactivate !== original.clear_pool_on_deactivate)) {
      fail('SETTINGS_UNCONFIRMED');
    }
    return trial;
  };

  const testConnection = async trial => {
    if (!safe(trial.connection_string)) fail('UNSAFE_ADDRESS');
    if (!trial.login_prompt || trial.editable.login_prompt || trial.editable.password) fail('LOGIN_POLICY_UNVERIFIED');
    await move('test', { arm: { address: trial.connection_string }, effect: true });
    const first = await wait(() => ask('testResult'), 35000);
    if (first === 'prompt') {
      await move('promptCancel');
      const settleAfter = Date.now() + 240;
      const after = await wait(async () => {
        const result = await ask('testResult');
        if (result && result !== 'prompt') return result;
        return Date.now() >= settleAfter && await ask('quiet') && 'closed';
      });
      if (after !== 'closed') await move('testOK');
      await ready('wizard');
      return after === 'closed' ? 'login_required' : after;
    }
    await move('testOK');
    await ready('wizard');
    return first;
  };

  const returnToScenario = async () => {
    if (await view() === 'list') await enterModule();
    if (await view() === 'module') await move('scenario', { method: 'dblclick' });
    await ready('scenario');
  };
  const publicSettings = (settings, rowPath) => {
    const exposed = safe(settings.connection_string) && safe(rowPath);
    const title = settings.label_mode === 'auto' && settings.title !== 'Firebird' &&
      settings.title !== settings.connection_string ? '' : settings.title;
    return {
      ...settings, connection_string: exposed ? settings.connection_string : '',
      title: exposed && title.length <= 5000 && safeText(title) ? title : '',
      comment: exposed && settings.comment.length <= 16000 && safeText(settings.comment) ? settings.comment : '',
      login: exposed && settings.login.length <= 5000 && /^[\p{L}\p{N}_. -]*$/u.test(settings.login) ? settings.login : '',
      character_set: /^[A-Z\d_]{1,64}$/.test(settings.character_set) ? settings.character_set : '',
    };
  };

  try {
    handle = await page.evaluateHandle('(' + bind + ')(' + JSON.stringify(task) + ',' + runtime + ',' + guid +
      ',' + JSON.stringify(spec) + ')');
    await ready('scenario');
    // A new Firebird card starts with clearing disabled.
    if (action === 'create' && patch.single_session === true && patch.clear_pool_on_deactivate === true) {
      fail('POOL_MODE_REQUIRED');
    }
    await enterModule();
    await move('connections', { method: 'dblclick' });
    await ready('list');
    const before = await inventory();
    if (action === 'create') {
      if (before.length >= 200) fail('CAPACITY');
      if (!await control('vendor') && !await control('vendorExpand')) await move('vendorsToggle');
      if (!await control('vendor') && await control('vendorExpand')) await move('vendorExpand');
      await move('vendor', { method: 'dblclick', effect: true });
      const ids = new Set(before.map(row => row.connection_id));
      target = await wait(async () => {
        const rows = await ask('rows');
        if (rows?.length !== before.length + 1) return null;
        const added = rows.filter(row => !ids.has(row.connection_id));
        return added.length === 1 && added[0].firebird && added[0].status === 'untested' && added[0].path === '' && added[0];
      });
      pending = false;
      changed = true;
    } else {
      const matches = before.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
      if (matches.length > 1) fail('LABEL_AMBIGUOUS');
      [target] = matches;
      if (!target?.firebird) fail('NOT_FOUND');
    }
    await ask('target', target.connection_id);
    if (action === 'delete') {
      if (target.status === 'on') fail('ACTIVE_DEACTIVATE_REQUIRED');
      await returnToScenario();
      pending = true;
      sharedResult = await deleteCard(page, target.connection_id);
      changed = sharedResult.effect_possible;
      pending = sharedResult.status === 'AMBIGUOUS';
      clean = sharedResult.cleanup_complete;
      if (sharedResult.status !== 'SUCCEEDED') failure = sharedResult.error?.code ?? 'FIREBIRD_DELETE_UNAVAILABLE';
      else if (sharedResult.output.connection_id !== target.connection_id || sharedResult.output.deleted !== true) fail('UNCONFIRMED');
      else output = { deleted: true };
    } else {
      if (action !== 'read' && !safe(target.path)) fail('UNSAFE_ADDRESS');
      await open();
      const original = await snapshot();
      if (original.connection_string !== target.path) fail('CARD_SETTINGS_MISMATCH');
      if (action !== 'read' && !safe(original.connection_string)) fail('UNSAFE_ADDRESS');
      let applied = original;
      const write = action === 'update' || (action === 'create' &&
        (Object.keys(patch).length > 0 || p.connection_dialog?.action === 'apply'));
      if (!write && ['read', 'create'].includes(action) && p.connection_dialog) {
        dialogState = await editPath(p.connection_dialog);
      }
      if (write) {
        const trial = await configure(original);
        if (!safe(trial.connection_string)) fail('UNSAFE_ADDRESS');
        if (!trial.connection_string) fail('EMPTY_CONNECTION_STRING');
        if (trial.label_mode === 'custom' && !trial.title.trim()) fail('INVALID_TITLE');
        await move('done', { effect: true });
        await ready('list');
        await open();
        applied = await snapshot();
        const expected = values(trial);
        if (expected.label_mode === 'auto') expected.title = expected.connection_string || 'Firebird';
        if (!equal(values(applied), expected)) fail('UNCONFIRMED');
        changed = true;
        pending = false;
      } else if (action === 'cancel' || action === 'test') {
        const trial = await configure(original);
        if (action === 'test') {
          const category = await testConnection(trial);
          output = { test_passed: false, test_error_category: category, live_verified: false,
            tested_settings: publicSettings(trial, trial.connection_string) };
        } else output = { rolled_back: true };
        await close();
        await open();
        applied = await snapshot();
        if (!equal(values(applied), values(original))) fail('UNCONFIRMED');
        pending = false;
      }
      await close();
      card = await current();
      changed ||= card.status !== target.status;
      if (card.status === 'on') fail('UNCONFIRMED');
      if (card.path !== applied.connection_string || card.generated !== (applied.label_mode === 'auto') ||
          (write && card.label !== applied.title)) fail('CARD_SETTINGS_MISMATCH');
      const after = await inventory();
      if (after.length !== before.length + Number(action === 'create') || before.some(row =>
        row.connection_id !== target.connection_id && !equal(row, after.find(item => item.connection_id === row.connection_id)))) {
        fail('UNCONFIRMED');
      }
      output = { ...output, settings: publicSettings(applied, card.path), ...(dialogState && { connection_dialog_state: dialogState }) };
    }
  } catch (error) {
    failure = /^FIREBIRD_[A-Z_]+$/.test(error.message) ? error.message : 'FIREBIRD_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle && !sharedResult) {
        if (await control('deactivateNo')) await move('deactivateNo');
        if (await control('pathCancel')) await move('pathCancel');
        if (await control('promptCancel')) await move('promptCancel');
        if (await control('testOK')) await move('testOK');
        if (await control('closeYes')) await move('closeYes');
        if (await view() === 'wizard') await close();
        await returnToScenario();
        clean = true;
      }
    } catch { failure = 'FIREBIRD_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }

  const uncertain = pending || !clean || failure === 'FIREBIRD_UNCONFIRMED';
  if (!failure && !uncertain) {
    output = { document_id, workflow_id, action, provider: 'firebird', connection_id: target.connection_id, ...output };
    if (card) {
      const autoSafe = card.generated ? card.label === 'Firebird' || card.label === card.path : true;
      output.label = safe(card.path) && safeText(card.label) && card.label.length <= 5000 && autoSafe ? card.label : '';
      output.status = card.status;
      output.active = card.status === 'on';
    }
  } else output = changed && target ? { connection_id: target.connection_id } : {};
  if (clean && deactivated) output.deactivated_for_edit = true;
  const code = uncertain ? 'FIREBIRD_UNCONFIRMED' : failure;
  return receipt(task, {
    actionKey: 'connection.firebird', output,
    status: uncertain ? 'AMBIGUOUS' : failure ? (changed ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    code, effectPossible: uncertain || changed, cleanupComplete: clean,
    message: code === 'FIREBIRD_POOL_MODE_REQUIRED'
      ? 'Apply the clearing flag separately in pool mode (single_session:false), then enable single_session:true.'
      : null,
  });
}
