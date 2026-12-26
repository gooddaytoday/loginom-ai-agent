import { validateActionParameters } from '../action-catalog.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';

const key = 'connection.postgres';
const actions = ['create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect'];
const statuses = ['untested', 'on', 'off', 'error'];
const bool = { type: 'boolean' };
const string = { type: 'string' };
const nullableString = { oneOf: [string, { const: null }] };
const timeout = { type: 'integer', minimum: 0, maximum: 2073600 };
const testErrors = {
  invalid_port: /порт указан неверно|invalid port/i,
  unknown_host: /unknown host|could not translate host|name or service not known/i,
  database_not_found: /database "[^"]*" does not exist|база данных [^\n]+ не существует/i,
  missing_login: /no postgresql user name specified|не указано имя пользователя|role "" does not exist/i,
  ssl_key_mismatch: /key values mismatch|private key[^\n]*mismatch|does not match the certificate/i,
  ssl_file_missing: /(?=[^\n]*(?:certificate|private key|\bca\b|сертификат|ключ))(?=[^\n]*(?:no such file|файл не найден|cannot open|не существует))|файл [^\n]+ не найден/i,
  ssl_key_password_required: /bad decrypt|wrong password|pass phrase|pem[^\n]*decrypt/i,
  ssl_unavailable: /does not support ssl|не поддерживает ssl|ssl is not enabled|ssl connection is not allowed/i,
  ssl_cert_verify_failed: /certificate verify failed|ip address mismatch|hostname|self.signed|unknown ca|ssl certificate|failed to verify ssl connection|x509_v error|unable to get local issuer certificate/i,
  auth_failed: /password authentication failed|no password supplied|authentication failed|\bscram\b|\bmd5\b/i,
  timeout: /\btimeout\b|timed out|истекло время/i,
  connection_refused: /connection refused|could not connect to server|econnrefused/i,
};
const testCategories = [...Object.keys(testErrors), 'other'];
const maxConnectionTimeout = 45;
const infiniteLockTimeout = 2147483647;
const numericLockTimeout = { type: 'integer', minimum: 1, maximum: infiniteLockTimeout };
const lockNames = { default: 'По умолчанию', infinite: '∞' };
const labelModes = { auto: 'Автоматическая метка', custom: 'Пользовательская метка' };
const certModes = { disable: 'Отключена', ca_only: 'Только подпись', full: 'Полная' };
const flags = {
  login_prompt: 'LoginPrompt', system_tables: 'SystemTables', quote_names: 'QuotedObjectNames',
  without_client: 'WithoutClient', clear_pool: 'ClearPoolOnDeactivate', single_session: 'SingleConnectionMode',
  use_ssl: 'UseSSL',
};
const fieldNames = {
  label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
  connection_string: 'DatabasePath', login: 'Login', session_timeout: 'BusyTimeout',
  connection_timeout: 'ConnectionTimeout', lock_timeout: 'LockTimeout', cert_check_mode: 'CertCheckMode',
  ca_cert_path: 'SSLCA', client_cert_path: 'SSLCert', client_key_path: 'SSLKey', ...flags,
};
const ssl = {
  use_ssl: bool, cert_check_mode: { enum: Object.keys(certModes) },
  ca_cert_path: string, client_cert_path: string, client_key_path: string,
};
const fields = {
  label_mode: { enum: Object.keys(labelModes) }, title: { ...string, maxLength: 5000 }, comment: string, login: string,
  connection_string: string, login_prompt: bool, system_tables: bool, quote_names: bool,
  clear_pool: bool, single_session: bool, session_timeout: timeout, connection_timeout: timeout,
  lock_timeout: { oneOf: [{ enum: Object.keys(lockNames) }, numericLockTimeout] },
};
const sslPatch = studioObjectSchema(ssl, []);
const common = [...Object.keys(fields), 'without_client'];
const settings = studioObjectSchema({
  ...fields, lock_timeout: { oneOf: [{ enum: [...Object.keys(lockNames), 'empty'] }, numericLockTimeout] },
  without_client: bool, ssl: studioObjectSchema(ssl),
});
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: {
  enum: actions,
  description: 'Create a card, read or update settings, cancel a trial patch, test connectivity, connect, or disconnect.',
} };
const label = { ...string, minLength: 1, maxLength: 512 };
const enabled = studioObjectSchema({
  ...Object.fromEntries([...common, 'test', 'connect', 'finish', 'connection_dialog', 'password'].map(name => [name, bool])),
  ssl: studioObjectSchema(Object.fromEntries([...Object.keys(ssl), 'key_password'].map(name => [name, bool]))),
});
const inputSchema = studioObjectSchema({
  operation_id: STUDIO_ID_SCHEMA, ...scope,
  connection_id: { ...STUDIO_GUID_SCHEMA, description: 'Select exactly one card by GUID or label. Omit for create.' },
  label: { ...label, description: 'Exact card label. Prefer connection_id for duplicate or address-derived labels.' },
  settings: { ...studioObjectSchema({ ...fields, ssl: sslPatch }, []),
    description: 'Partial settings for create, update, cancel or test. No passwords. without_client is read-only.' },
  ssl: { ...sslPatch, description: 'Partial SSL options. Supply here or in settings.ssl. Paths are absolute Studio storage paths or empty strings.' },
  connection_dialog: studioObjectSchema({
    server: { ...string, description: 'Host with optional port.' }, database: string,
    action: { enum: ['inspect', 'apply', 'cancel'] },
  }, []),
  allow_deactivate: { ...bool, description: 'Read, update, cancel or test. Allow Studio to deactivate the card for editing.' },
  include_properties: { ...bool, description: 'Read only. Include the quote setting from the Studio property inspector.' },
  refresh_title: { ...bool, description: 'Update only. Reset a custom title to the Studio default.' },
}, ['operation_id', ...Object.keys(scope)]);
inputSchema.description = 'Use an inactive card for connection tests and activation unless the action supports allow_deactivate.';

function guid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function safeAddress(value) {
  return typeof value === 'string' && value.length <= 2048 &&
    !/[@;=\/\\\p{Cc}]/u.test(value);
}

export const connectionPostgresOp = {
  tool: {
    name: 'dock_connection_postgres',
    description: [
      'Edit a PostgreSQL connection in the prepared writable Studio module. create adds a card, read inspects it,',
      'update patches it, cancel discards a trial patch, test tries it without retaining the patch,',
      'connect tests the existing settings before activating the card, and disconnect deactivates it.',
      `test and connect require an effective connection_timeout of at most ${maxConnectionTimeout} seconds.`,
      'Except for create, select exactly one connection_id or exact label.',
      'read, update, cancel and test accept allow_deactivate for an active card.',
      'For create, update, cancel or test pass settings, ssl (also accepted inside settings), or connection_dialog.',
      'The dialog supports inspect, apply and cancel. Omitted server and database keep the Studio-parsed values.',
      'read supports connection_dialog inspect and include_properties. update accepts refresh_title for a custom label.',
      'clear_pool is available only in pool mode (single_session: false).',
      'without_client is read-only. Zero-secret: do not supply passwords or embed credentials in connection_string.',
      'Use absolute Studio storage paths or empty strings for SSL files.',
      'Refusals: POSTGRES_PASSWORD_PROMPT_REQUIRED, CONNECTION_NOT_FOUND, CONNECTION_LABEL_AMBIGUOUS,',
      'POSTGRES_CONNECT_TEST_FAILED, POSTGRES_VALIDATION_FAILED, POSTGRES_EDIT_UNAVAILABLE, CONNECTION_CAPACITY.',
      'Inspect the same operation_id after uncertainty.',
    ].join(' '),
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, connection_id: STUDIO_GUID_SCHEMA, provider: { const: 'postgres' }, label: string,
      status: { enum: statuses }, active: bool, settings, tested_settings: settings, enabled, test_passed: bool,
      properties: studioObjectSchema({ quote_setting: string }), ssl_summary_present: bool,
      deactivated_for_edit: { const: true },
      test_error_category: { enum: testCategories }, live_verified: { const: true },
      connection_dialog_state: studioObjectSchema({
        initial_server: string, initial_database: string, applied_server: nullableString, applied_database: nullableString,
      }),
      package_saved: { const: false },
    }, [...Object.keys(scope), 'connection_id', 'provider', 'status', 'active', 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    // All objects are closed, including both locations where SSL settings are accepted.
    try { validateActionParameters(inputSchema, request); } catch { throw Error('Invalid zero-secret PostgreSQL request'); }
    const { action, connection_id, label, connection_dialog: dialog, settings: patch, ssl: tls, refresh_title, include_properties, allow_deactivate } = request;
    if (Number(connection_id !== undefined) + Number(label !== undefined) !== Number(action !== 'create') ||
        (connection_id !== undefined && !guid(connection_id)) || (label !== undefined && !label.trim()) ||
        ((patch || tls) && !['create', 'update', 'cancel', 'test'].includes(action)) ||
        (dialog && !['create', 'update', 'cancel', 'test'].includes(action) &&
          !(action === 'read' && dialog.action === 'inspect')) ||
        (dialog?.action === 'inspect' && (dialog.server !== undefined || dialog.database !== undefined)) ||
        (allow_deactivate !== undefined && !['read', 'update', 'cancel', 'test'].includes(action)) ||
        (include_properties !== undefined && action !== 'read') ||
        (refresh_title !== undefined && action !== 'update') || (refresh_title && Object.hasOwn(patch ?? {}, 'title')) ||
        (patch?.ssl && tls) || (patch?.label_mode === 'auto' && Object.hasOwn(patch, 'title'))) {
      throw Error('Supply only the PostgreSQL arguments required by the selected action');
    }
    if (patch?.single_session === true && patch.clear_pool === true)
      throw Error('clear_pool requires pool mode (single_session: false)');
    if (action === 'test' && patch?.connection_timeout > maxConnectionTimeout)
      throw Error(`test requires connection_timeout <= ${maxConnectionTimeout} seconds`);
    if (!safeAddress(patch?.connection_string ?? '') || !safeAddress(dialog?.server ?? '') ||
        !safeAddress(dialog?.database ?? '') || dialog?.database?.includes(':') ||
        Object.entries(tls ?? patch?.ssl ?? {}).some(([name, path]) => name.endsWith('_path') && path !== '' &&
          (!/^\/(?!\/)/.test(path) || /\.\.|[\\|*?%\p{Cc}]/u.test(path)))) {
      throw Error('Use a zero-secret connection string and absolute Studio SSL paths');
    }
    const prepared = prepareStudioScenario(request, context);
    const { label: _label, settings: _settings, ssl: _ssl, connection_dialog: _dialog, ...recordParameters } = prepared.parameters;
    return { ...prepared, parameters: recordParameters };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runPostgres, task, postgresSurface, makeStudioReceipt, guid, safeAddress, {
      fieldNames, flags, labelModes, certModes, lockNames, statuses, common, maxConnectionTimeout, infiniteLockTimeout,
      ssl: Object.keys(ssl), testErrors: Object.entries(testErrors).map(([name, pattern]) => [name, pattern.source]),
    });
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action ||
        (p.connection_id && o.connection_id !== guid(p.connection_id)) || o.provider !== 'postgres' ||
        o.active !== (p.action === 'connect') || o.active !== (o.status === 'on') ||
        (o.deactivated_for_edit === true && p.allow_deactivate !== true) ||
        Boolean(o.live_verified) !== (p.action === 'connect') ||
        Boolean(o.test_error_category) !== (o.test_passed === false) ||
        Boolean(o.settings) !== (p.action !== 'disconnect') || Boolean(o.enabled) !== (p.action === 'read') ||
        (typeof o.ssl_summary_present === 'boolean') !== (p.action === 'read') ||
        Boolean(o.properties) !== (p.include_properties === true) ||
        Boolean(o.tested_settings) !== (p.action === 'test') || (typeof o.test_passed === 'boolean') !== (p.action === 'test')) {
      throw Error('PostgreSQL receipt differs from the admitted action');
    }
  },
  redactForLog(outcome) {
    const hidden = new Set(['label', 'connection_string', 'title', 'comment', 'login',
      'ca_cert_path', 'client_cert_path', 'client_key_path', 'connection_dialog_state']);
    const strip = value => {
      if (Array.isArray(value)) return value.map(strip);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).filter(([name]) => !hidden.has(name)).map(([name, item]) => [name, strip(item)]));
    };
    return outcome.output ? { ...outcome, output: strip(outcome.output) } : outcome;
  },
  uncertainCode: 'POSTGRES_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before retrying.',
};

async function runPostgres(page, task, runtime, poll, _evaluate, surface, receipt, guid, safeAddress, fields) {
  const p = task.parameters, { action, document_id, workflow_id } = p;
  const { ssl: nested, ...patch } = p.settings ?? {};
  const tls = nested ?? p.ssl ?? {};
  let handle, initial, target, output, failure, attemptedCreate = false, effect = false, committed = false, clean = false;
  let restoring = false, testErrorCategory, pathState, invalidFields, deactivatedForEdit = false;
  const dispatch = (name, value) => handle.evaluate((fn, args) => fn(...args), [name, value]);
  const wait = (fn, ms = 4500) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 8000)), fn);
  const options = () => ({ timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) });
  const control = name => dispatch('control', name);
  const gesture = async (name, method = 'click', value, before) => {
    const selector = await wait(async () => {
      // The result can arrive while cleanup is waiting for the wizard to become actionable.
      if (restoring && name === 'btnClose' && await control('resultOK')) await gesture('resultOK');
      return control(name);
    });
    const locator = page.locator(selector);
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options(), trial: true });
    if (await control(name) !== selector) throw Error('Studio control changed');
    if (['btnConfigConnection', 'btnClose', 'btnDone', 'btnTestConnection', 'btnExecute', 'btnDeleteConnection', 'promptCancel'].includes(name))
      await dispatch('arm', name);
    before?.();
    if (method === 'fill') {
      await locator.fill(String(value), options());
      await locator.press('Tab', options());
    } else if (method === 'focus') {
      await locator.focus(options());
      await locator.press('Tab', options());
    } else await locator[method](options());
  };
  const requireState = where => wait(async () => await dispatch('where') === where && await dispatch('quiet'));
  const module = async () => {
    if (await control('crumb')) await gesture('crumb');
    else {
      if (await control('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await requireState('module');
  };
  const rows = () => wait(() => dispatch('rows'));
  const select = async row => {
    await dispatch('target', row.connection_id);
    await gesture('row');
  };
  const open = async (row, allowDeactivate = false) => {
    if (row.status === 'on' && !allowDeactivate) return false;
    await select(row);
    await gesture('btnConfigConnection', 'click', undefined, () => { if (row.status === 'on') effect = true; });
    const stage = await wait(async () => await dispatch('where') === 'wizard' ? 'wizard'
      : await control('deactivateNo') ? 'deactivate' : null);
    if (stage === 'deactivate' && !allowDeactivate) {
      await gesture('deactivateNo');
      await requireState('list');
      if ((await rowAfter()).status !== 'on') {
        effect = true;
        throw Error('Card changed when deactivation was declined');
      }
      return false;
    }
    if (stage === 'deactivate') await gesture('deactivateYes', 'click', undefined, () => { effect = true; });
    await requireState('wizard');
    if (stage === 'deactivate' || row.status === 'on') deactivatedForEdit = true;
    return true;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const close = async () => {
    await gesture('btnClose');
    if (await wait(async () => await dispatch('where') === 'list' ? 'list' : await control('confirm') && 'confirm') === 'confirm')
      await gesture('confirm');
    await requireState('list');
  };
  const cancelPrompt = async () => {
    await gesture('promptCancel');
    await gesture('promptOK');
  };
  const edit = async (name, value) => {
    const field = await wait(() => dispatch('field', name));
    if (field.value === value) return;
    if (field.kind === 'choice' && typeof value !== 'number') {
      await gesture(['picker', name]);
      await gesture(['option', name, value]);
    } else if (field.kind === 'check') await gesture(['check', name]);
    else await gesture(['input', name], 'fill', value);
    await wait(async () => (await dispatch('field', name))?.value === value);
  };
  const sslForm = async apply => {
    await gesture('sslOpen');
    if (apply) {
      // Enable first so Studio exposes editable certificate fields, and disable last.
      if (tls.use_ssl === true) await edit('use_ssl', true);
      for (const [name, value] of Object.entries(tls)) if (name !== 'use_ssl') await edit(name, value);
      if (tls.use_ssl === false) await edit('use_ssl', false);
      await gesture('sslApply');
      await requireState('wizard');
      await gesture('sslOpen');
    }
    const result = await wait(() => dispatch('ssl'));
    await gesture('sslCancel');
    await requireState('wizard');
    return result;
  };
  const read = async () => {
    const common = await wait(() => dispatch('common'));
    const ssl = await sslForm(false);
    return { settings: { ...common.settings, ssl: ssl.settings }, enabled: { ...common.enabled, ssl: ssl.enabled },
      ssl_summary_present: common.ssl_summary_present };
  };
  const pathDialog = async ({ server, database, action = 'apply' }) => {
    await gesture('pathOpen');
    const before = await wait(() => dispatch('path'));
    if (server !== undefined) await gesture(['input', 'server'], 'fill', server);
    if (database !== undefined) await gesture(['input', 'database'], 'fill', database);
    const applied = action === 'apply' ? await wait(() => dispatch('path')) : null;
    await gesture(applied ? 'pathApply' : 'pathCancel');
    await requireState('wizard');
    return { initial_server: before.server, initial_database: before.database,
      applied_server: applied?.server ?? null, applied_database: applied?.database ?? null };
  };
  const configure = async before => {
    const singleSession = patch.single_session ?? before.single_session;
    const appliedDialog = Boolean(p.connection_dialog && (p.connection_dialog.action ?? 'apply') === 'apply');
    const autoDialogTitle = appliedDialog && (patch.label_mode ?? before.label_mode) === 'auto';
    if (singleSession && patch.clear_pool) throw Error('clear_pool requires pool mode');
    if (Object.hasOwn(patch, 'label_mode')) await edit('label_mode', patch.label_mode);
    const leavingSingleSession = before.single_session && !singleSession;
    const editsSessionTimeout = Object.hasOwn(patch, 'session_timeout');
    // Apply the timeout while its control is still enabled when returning to pool mode.
    if (leavingSingleSession && editsSessionTimeout) await edit('session_timeout', patch.session_timeout);
    if (singleSession !== before.single_session) {
      await edit('single_session', singleSession);
      await wait(async () => (await dispatch('field', 'clear_pool'))?.enabled === !singleSession, 2500);
    }
    const lockTimeout = patch.lock_timeout === fields.infiniteLockTimeout ? 'infinite' : patch.lock_timeout;
    for (const [name, value] of Object.entries(patch)) {
      if (['label_mode', 'title', 'single_session', 'session_timeout'].includes(name) || (name === 'clear_pool' && singleSession)) continue;
      await edit(name, name === 'lock_timeout' ? lockTimeout : value);
    }
    if (!leavingSingleSession && editsSessionTimeout) await edit('session_timeout', patch.session_timeout);
    if (p.connection_dialog) {
      pathState = await pathDialog(p.connection_dialog);
      if (autoDialogTitle) await gesture(['input', 'connection_string'], 'focus');
    }
    const manualTitle = Object.hasOwn(patch, 'title') ? patch.title || 'PostgreSQL' : undefined;
    if (manualTitle !== undefined) {
      const addressEdited = appliedDialog || Object.hasOwn(patch, 'connection_string');
      await edit('title', manualTitle);
      if (addressEdited) {
        // Studio can finish a queued generated-title update after address blur or dialog apply.
        await page.waitForTimeout(250);
        await edit('title', manualTitle);
      }
    }
    if (p.refresh_title) await gesture('refresh');
    const ssl = await sslForm(Object.keys(tls).length > 0);
    const expected = { ...before, ...before.ssl, ...patch, ...tls };
    if (manualTitle !== undefined) expected.title = manualTitle;
    if (Object.hasOwn(patch, 'lock_timeout')) expected.lock_timeout = lockTimeout;
    if (singleSession) expected.clear_pool = false;
    // The disabled field in the original snapshot masks the saved pool flag.
    if (leavingSingleSession && !Object.hasOwn(patch, 'clear_pool')) delete expected.clear_pool;
    delete expected.ssl;
    if (p.refresh_title || (expected.label_mode === 'auto' && !Object.hasOwn(patch, 'title'))) delete expected.title;
    if (appliedDialog) {
      const { applied_server: server, applied_database: database } = pathState;
      expected.connection_string = database ? server + ':' + database : server;
    }
    const defaultTitle = expected.connection_string || 'PostgreSQL';
    const switchedToAuto = before.label_mode !== 'auto' && expected.label_mode === 'auto';
    if (switchedToAuto && (await wait(() => dispatch('field', 'title'))).value !== defaultTitle)
      await gesture(['input', 'connection_string'], 'focus');
    const autoTitle = expected.label_mode === 'auto' &&
      (switchedToAuto || appliedDialog || Object.hasOwn(patch, 'connection_string'));
    const checkInlineValidation = action === 'create' || action === 'update';
    const { settings } = await wait(async () => {
      const current = await dispatch('common', checkInlineValidation);
      if (!current || current.invalid || (!autoTitle && !p.refresh_title)) return current;
      const { title } = current.settings;
      return title === defaultTitle || (p.refresh_title && title === 'PostgreSQL') ? current : null;
    });
    if (Object.entries(expected).some(([name, value]) => ({ ...settings, ...ssl.settings })[name] !== value))
      throw Error('PostgreSQL patch was not applied');
    return { ...settings, ssl: ssl.settings };
  };
  const newBlank = async () => {
    const current = await rows();
    const added = current.filter(row => !initial.some(old => old.connection_id === row.connection_id));
    return added.length === 1 && (!target || target.connection_id === added[0].connection_id) && current.length === initial.length + 1 &&
      initial.every(old => current.some(row => same(row, old))) && added[0].blank ? added[0] : null;
  };
  const rowAfter = () => wait(async () => (await rows()).find(row => row.connection_id === target.connection_id));
  const requireUnchangedRow = async (allowInactiveStatus = deactivatedForEdit) => {
    const row = await rowAfter();
    const expected = allowInactiveStatus && row.status !== 'on' ? { ...target, status: row.status } : target;
    if (!same(row, expected)) throw Error('PostgreSQL card changed after rejection');
  };
  const requireSettings = async expected => {
    if (!await open(await rowAfter())) throw Error('Could not reopen the PostgreSQL card');
    const actual = await read();
    await close();
    if (!same(actual.settings, expected)) throw Error('Reopened PostgreSQL settings differ');
    return actual.settings;
  };
  const inspectProperties = async () => {
    await select(target);
    const button = await wait(() => dispatch('inspector'));
    try {
      if (!button.pressed) await gesture('inspectorToggle');
      const properties = await wait(async () => await dispatch('properties') ??
        (await control('inspectorExpand') ? 'expand' : null));
      if (properties !== 'expand') return properties;
      await gesture('inspectorExpand');
      return await wait(() => dispatch('properties'));
    } finally {
      if (!button.pressed && (await dispatch('inspector'))?.pressed) {
        await gesture('inspectorToggle');
        await wait(async () => (await dispatch('inspector'))?.pressed === false);
      }
    }
  };
  const apply = async () => {
    handle = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${safeAddress},${JSON.stringify(fields)})`);
    await requireState('scenario');
    await module();
    await gesture('connections', 'dblclick');
    await requireState('list');
    initial = await rows();
    if (action === 'create') {
      if (initial.length >= 200) { failure = 'CONNECTION_CAPACITY'; return; }
      if (patch.label_mode === 'custom' && patch.title && initial.some(row => row.label === patch.title)) {
        failure = 'CONNECTION_LABEL_AMBIGUOUS'; return;
      }
      await gesture('postgres', 'dblclick', undefined, () => { attemptedCreate = true; effect = true; });
      target = await wait(newBlank);
    } else {
      const matches = initial.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
      if (matches.length !== 1) { failure = matches.length ? 'CONNECTION_LABEL_AMBIGUOUS' : 'CONNECTION_NOT_FOUND'; return; }
      target = matches[0];
    }
    if (!target.postgres || (target.status === 'on' && action !== 'disconnect' && !p.allow_deactivate)) {
      failure = 'POSTGRES_EDIT_UNAVAILABLE';
      return;
    }
    if (action === 'disconnect') {
      if (target.status === 'on') {
        await select(target);
        await gesture('btnConnect', 'click', undefined, () => { effect = true; });
        await wait(() => dispatch('icon', 'off'));
      }
      output = {};
      return;
    }
    const properties = p.include_properties ? await inspectProperties() : null;
    if (!await open(target, p.allow_deactivate)) {
      failure = 'POSTGRES_EDIT_UNAVAILABLE';
      return;
    }
    const before = await read();
    if (action === 'read') {
      if (p.connection_dialog) pathState = await pathDialog(p.connection_dialog);
      await close();
      output = properties ? { ...before, properties } : before;
      return;
    }
    const editRequested = Object.keys(patch).length || Object.keys(tls).length || p.connection_dialog || p.refresh_title;
    const trial = editRequested ? await configure(before.settings) : before.settings;
    if (action === 'create' || action === 'update') {
      // The last field edit can invalidate the wizard while Done is still enabled.
      let result = await wait(async () => (await dispatch('done')) ?? (await control('btnDone') ? 'ready' : null));
      if (result === 'ready') {
        await gesture('btnDone', 'click', undefined, () => { effect = true; committed = true; });
        result = await wait(() => dispatch('done'));
      }
      if (result !== 'list') {
        if (result.modal) await gesture('validationOK');
        await close();
        // Studio can cache the generated title before validation and leave it after rollback.
        if (before.settings.label_mode === 'auto') {
          const row = await rowAfter();
          const expectedRow = deactivatedForEdit && row.status !== 'on' ? { ...target, status: row.status } : target;
          if (row.label !== expectedRow.label &&
            same({ ...row, label: expectedRow.label, blank: expectedRow.blank }, expectedRow)) {
            if (!await open(row)) throw Error('Could not reopen the PostgreSQL card');
            const actual = await read();
            if (actual.settings.label_mode !== 'auto' ||
              actual.settings.connection_string !== before.settings.connection_string ||
              !same({ ...actual.settings, title: before.settings.title }, before.settings)) {
              await close();
              throw Error('Reopened PostgreSQL settings differ');
            }
            if (actual.settings.title !== before.settings.title) {
              await edit('label_mode', 'custom');
              await edit('label_mode', 'auto');
              await wait(async () => (await dispatch('common'))?.settings?.title === before.settings.title);
            }
            await gesture('btnDone', 'click', undefined, () => { effect = true; committed = true; });
            if (await wait(() => dispatch('done')) !== 'list') throw Error('Could not restore PostgreSQL generated title');
          }
        }
        await requireSettings(before.settings);
        await requireUnchangedRow();
        if (action === 'update') effect = deactivatedForEdit;
        committed = false;
        invalidFields = result.fields;
        failure = 'POSTGRES_VALIDATION_FAILED';
        return;
      }
      output = { settings: await requireSettings(trial) };
      return;
    }
    let testPassed;
    if (action === 'test' || action === 'connect') {
      if (trial.connection_timeout > fields.maxConnectionTimeout) {
        await close();
        await requireSettings(before.settings);
        await requireUnchangedRow();
        effect = deactivatedForEdit;
        invalidFields = ['connection_timeout'];
        failure = 'POSTGRES_VALIDATION_FAILED';
        return;
      }
      await gesture('btnTestConnection', 'click', undefined, () => { effect = true; });
      const result = await poll(page, task.deadline - 8000, () => dispatch('result'));
      if (result === 'prompt') {
        await cancelPrompt();
        await close();
        await requireSettings(before.settings);
        await requireUnchangedRow();
        effect = deactivatedForEdit;
        failure = 'POSTGRES_PASSWORD_PROMPT_REQUIRED';
        return;
      }
      testPassed = result === 'passed';
      if (!testPassed) {
        if (await control('resultDetails')) {
          await gesture('resultDetails');
          testErrorCategory = await wait(() => dispatch('testErrorCategory', true), 2500).catch(() => null);
        }
        testErrorCategory ??= await wait(() => dispatch('testErrorCategory'));
      }
      await gesture('resultOK');
      await requireState('wizard');
      if (action === 'connect' && testPassed) {
        await gesture('btnExecute');
        await requireState('list');
        await wait(() => dispatch('icon', 'on'));
        output = { settings: before.settings, live_verified: true };
        return;
      }
    }
    await close();
    const settings = await requireSettings(before.settings);
    if (action === 'connect') {
      await requireUnchangedRow(true);
      effect = false;
      failure = 'POSTGRES_CONNECT_TEST_FAILED';
      return;
    }
    output = { settings };
    if (action === 'test') {
      Object.assign(output, { test_passed: testPassed, tested_settings: trial });
      if (!testPassed) output.test_error_category = testErrorCategory;
    }
  };
  try { await apply(); } catch {
    failure ??= effect && (!attemptedCreate || committed) ? 'POSTGRES_UNCONFIRMED' : 'POSTGRES_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (await control('promptCancel')) await cancelPrompt();
        else if (await control('promptOK')) await gesture('promptOK');
        if (await control('deactivateNo')) await gesture('deactivateNo');
        if (await control('validationOK')) await gesture('validationOK');
        for (const name of ['sslCancel', 'pathCancel']) if (await control(name)) await gesture(name);
        if (await control('confirm')) await gesture('confirm');
        if (await dispatch('where') === 'wizard') await close();
        else if (await control('resultOK')) await gesture('resultOK');
        if (failure && attemptedCreate && !committed && target) {
          const blank = await wait(newBlank);
          await select(blank);
          await gesture('btnDeleteConnection');
          await gesture('deleteConfirm');
          await wait(async () => same(initial, await rows()));
          effect = false;
        }
        if (deactivatedForEdit) await wait(async () => (await rowAfter()).status !== 'on');
        if (output && !failure) {
          const row = await rowAfter();
          if (pathState) output.connection_dialog_state = pathState;
          output = { ...output, document_id, workflow_id, action, connection_id: row.connection_id,
            provider: 'postgres', label: row.label, active: row.status === 'on', status: row.status };
        }
        if (await dispatch('where') === 'list') await module();
        if (await dispatch('where') === 'module') await gesture('scenario', 'dblclick');
        await requireState('scenario');
      }
      clean = !(attemptedCreate && !target);
    } catch { failure ??= 'POSTGRES_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }
  if (failure && attemptedCreate && effect) failure = 'POSTGRES_UNCONFIRMED';
  const failedConnect = clean && failure === 'POSTGRES_CONNECT_TEST_FAILED';
  const failedValidation = clean && failure === 'POSTGRES_VALIDATION_FAILED';
  const resultOutput = clean && !failure ? output : failedConnect ? { test_passed: false, test_error_category: testErrorCategory }
    : failedValidation ? { invalid_fields: invalidFields } : {};
  if (clean && deactivatedForEdit) resultOutput.deactivated_for_edit = true;
  const status = !clean || failure === 'POSTGRES_UNCONFIRMED' ? 'AMBIGUOUS'
    : failure ? (effect ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED';
  return receipt(task, {
    message: failedConnect ? 'PostgreSQL connection test failed (' + testErrorCategory + ')'
      : failedValidation ? 'PostgreSQL settings failed validation' + (invalidFields.length ? ' (' + invalidFields.join(', ') + ')' : '')
      : null,
    actionKey: 'connection.postgres', status,
    output: resultOutput,
    cleanupComplete: clean, effectPossible: effect || !clean, code: failure,
  });
}

function postgresSurface(task, runtime, guid, safeAddress, fields) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const exact = tid => ui.one(ui.exact(tid));
  const tid = el => el?.getAttribute('data-tid');
  const within = (root, name) => root && ui.one(ui.all('[data-tid$=' + JSON.stringify(';' + name) + ']', root));
  const enabled = cmp => Boolean(cmp && !cmp.disabled && !cmp.readOnly);
  const selector = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || cmp?.disabled || el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const messageBoxTid = /^msgbox(?:-\d+)?(?:;|$)/;
  const testErrors = fields.testErrors.map(([name, source]) => [name, new RegExp(source, 'i')]);
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  let target, submission, promptCancelled;
  const status = row => fields.statuses[row.ConnectionStatus];
  const postgres = row => row.IconCls === 'bg-vendor-icon-postgresunidacdbconnection' && row.Group === 'PostgreSQL';
  const blank = row => postgres(row) && row.Title === 'PostgreSQL' && row.ConnectionPath === '' &&
    row.GeneratedTitle === true && row.ConnectionStatus === 0 && row.Deletable === true;
  const id = async node => guid(await node?.Guid) ?? guid(await node?.FConnectionNode?.Guid);
  const lockWire = { '-1': 'default', [fields.infiniteLockTimeout]: 'infinite' };
  const choices = { label_mode: fields.labelModes, cert_check_mode: fields.certModes, lock_timeout: fields.lockNames };

  return async (phase, value) => {
    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === false && pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
    const wizardNode = current?.ParentNode;
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : wizardNode?.ParentNode === connections && view?.FModelNode === wizardNode.FConnectionNode &&
        await id(wizardNode) === target ? 'wizard' : null;
    if (card.Controller !== controller || controller.Node?.data?.node !== current || controller.FController !== view) return null;
    const wizard = where === 'wizard' ? exact(wizardTid) : null, root = view?.FView?.el?.dom;
    const overlays = ui.classifyOverlays();
    const [dialog] = overlays.dialogs;
    const rootMask = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
    const cardRoot = card?.el?.dom;
    const ownedWizard = where === 'list' && cardRoot?.matches?.(rootMask)
      ? cardRoot
      : wizard ?? root?.closest?.(rootMask) ?? root;
    const listMasks = where === 'list'
      ? new Set([cardRoot, root?.closest?.(rootMask) ?? root].filter(el => el?.matches?.(rootMask)))
      : null;
    const overlayCheck = dialog ? ui.classifyOverlays({ ownedWizard, expectedModal: dialog }) : null;
    const owned = dialog && overlays.dialogs.length === 1 && overlayCheck && (listMasks
      ? overlayCheck.foreignDialogs.length === 0 && overlayCheck.menus.length === 0 &&
        overlayCheck.blockingMasks.every(mask => listMasks.has(mask))
      : !overlayCheck.hasBlockingOverlay);
    const form = owned && ui.native(dialog), title = form?.cfg?.title ?? form?.title;
    const sslForm = wizard && form?.$className === 'bg.wizards.connection.view.SSLParamsForm' &&
      dialog === exact(wizardTid + ';SSLParamsForm') && title === 'Настройки SSL';
    const pathForm = wizard && form?.$className === 'bg.wizards.connection.view.DatabasePathForm' &&
      tid(dialog)?.startsWith(wizardTid + ';') && tid(dialog).endsWith(';pedDatabasePath;DatabasePathForm') &&
      title === 'Строка подключения';
    const promptForm = submission?.connectionString !== undefined && form?.$className === 'bg.app.view.DBLoginPromptForm' &&
      title === 'Подключение к БД' && dialog === exact('DBLoginPromptForm') && form.modal === true;
    const promptPath = promptForm && ui.native(within(dialog, 'edtDatabasePath'));
    const promptAddress = promptPath?.readOnly === true ? promptPath.getValue?.() : undefined;
    const prompt = promptForm && ui.native(within(dialog, 'edtDatabaseTag'))?.readOnly === true &&
      (promptAddress === submission.connectionString || promptAddress === '') &&
      ui.native(within(dialog, 'edtPassword'))?.inputType === 'password' &&
      ui.text(within(dialog, 'btnCancel')) === 'Отмена' && ui.text(within(dialog, 'btnApply')) === 'Подключиться';
    const messageBox = form && (messageBoxTid.test(tid(dialog) ?? '') ||
      ui.all('[data-tid]', dialog).some(el => /^msgbox(?:-\d+)?;tlb(?:;|$)/.test(tid(el))));
    const error = messageBox && form === errorBox() && submission && form.cfg !== submission.error && title === 'Loginom ' + task.build;
    const message = ui.text(form?.msg?.el?.dom ?? dialog);
    const passed = messageBox && form === globalThis.Ext.Msg && submission?.button === 'btnTestConnection' &&
      form.cfg !== submission.normal && title === 'Тестирование соединения' && message === 'Тестирование соединения прошло успешно';
    const failed = error && (submission.button === 'btnExecute' || (wizard && submission.button === 'btnTestConnection'));
    const deactivateModal = where === 'list' && submission?.button === 'btnConfigConnection' && messageBox &&
      form === globalThis.Ext.Msg && form.cfg !== submission.normal && title === 'Loginom ' + task.build &&
      message.includes('Настройка узла приведет к его деактивации.');
    const validationModal = wizard && error && submission.button === 'btnDone';
    const details = failed && within(dialog, 'MessagesView');
    const detailsButton = failed && within(dialog, 'DetailPanel;btnDetais');
    const msg = (button, caption) => {
      const el = dialog && ui.one(ui.all('[data-tid]', dialog).filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + button + '$').test(tid(el))));
      return ui.text(el) === caption && ui.native(el) ? selector(el) : null;
    };
    const sslSummary = () => {
      const cmp = ui.native(within(wizard, 'edtSSLParams'));
      return typeof cmp?.getValue === 'function' ? Boolean(cmp.getValue()) : null;
    };
    const [command, name, choice] = Array.isArray(value) ? value : [value];
    const field = name => {
      const fieldName = fields.fieldNames[name];
      if (name === 'server' || name === 'database') return pathForm && within(dialog, name === 'server' ? 'cbxPathServer' : 'txtPathTable');
      return fieldName && within(fields.ssl.includes(name) ? sslForm && dialog : wizard,
        /^(fld|cbx)/.test(fieldName) ? fieldName : 'ped' + fieldName + ';ValueControl');
    };
    const fieldState = name => {
      const cmp = ui.native(field(name)), raw = cmp?.getValue?.();
      if (raw === undefined && (name !== 'lock_timeout' || typeof cmp?.getValue !== 'function')) return null;
      const value = name === 'label_mode' ? (raw === true ? 'auto' : raw === false ? 'custom' : null)
        : name === 'cert_check_mode' ? Object.keys(fields.certModes)[raw]
        : name === 'lock_timeout' ? (raw == null || raw === '' ? 'empty' : lockWire[raw] ?? Number(raw))
        : name === 'clear_pool' && cmp.disabled === true && ui.native(field('single_session'))?.getValue?.() === true ? false
        : ['session_timeout', 'connection_timeout'].includes(name) ? raw ?? 0 : raw ?? '';
      return { value, enabled: enabled(cmp), kind: choices[name] ? 'choice' : fields.flags[name] ? 'check' : 'input' };
    };
    const snapshot = names => {
      const states = names.map(name => [name, fieldState(name)]);
      if (states.some(([, state]) => state?.value == null)) return null;
      return { settings: Object.fromEntries(states.map(([name, state]) => [name, state.value])),
        enabled: Object.fromEntries(states.map(([name, state]) => [name, state.enabled])) };
    };
    const fieldInvalid = name => {
      const el = field(name), cmp = ui.native(el);
      if (!enabled(cmp)) return false;
      if (cmp.isValid?.() === false || cmp.getActiveErrors?.()?.length > 0) return true;
      const container = el.closest('.propedit') ?? el.closest('.x-form-item');
      if (!container) return false;
      const editor = ui.native(container);
      return editor?.hasActiveError?.() === true || editor?.getActiveErrors?.()?.length > 0 ||
        container.classList.contains('propedit-invalid') ||
        ui.all('.x-form-invalid-icon[data-errorqtip], .x-form-error-msg[data-errorqtip]', container)
          .some(icon => icon.getAttribute('data-errorqtip')?.trim());
    };

    if (phase === 'where') return where;
    if (phase === 'quiet') return !overlays.hasBlockingOverlay;
    if (phase === 'target') { target = value; return true; }
    if (phase === 'testErrorCategory' && failed) {
      if (value && !ui.visible(details)) return null;
      const text = ui.visible(details) ? message + '\n' + ui.text(details) : ui.text(dialog);
      return testErrors.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other';
    }
    if (phase === 'done') {
      if (where === 'list' && !overlays.hasBlockingOverlay && submission?.button === 'btnDone') return 'list';
      if (!wizard || (overlays.hasBlockingOverlay && !validationModal)) return null;
      const invalid = fields.common.filter(fieldInvalid);
      return invalid.length || validationModal ? { fields: invalid, modal: Boolean(validationModal) } : null;
    }
    if (phase === 'result') {
      if (prompt) return 'prompt';
      if (passed || failed) return passed ? 'passed' : 'failed';
      return null;
    }
    if (phase === 'arm') {
      if (value === 'promptCancel') promptCancelled = errorBox()?.cfg ?? null;
      else {
        const connectionString = ['btnTestConnection', 'btnExecute'].includes(value) ?
          fieldState('connection_string')?.value : undefined;
        submission = { button: value, error: errorBox()?.cfg, normal: globalThis.Ext.Msg?.cfg, connectionString };
        promptCancelled = undefined;
      }
      return true;
    }

    async function currentControl(value) {
      if (sslForm && ['sslApply', 'sslCancel'].includes(value))
        return selector(within(dialog, value === 'sslApply' ? 'btnApply' : 'btnCancel'));
      if (pathForm && ['pathApply', 'pathCancel'].includes(value))
        return selector(within(dialog, value === 'pathApply' ? 'btnApply' : 'btnCancel'));
      if (value === 'promptCancel') return prompt && selector(within(dialog, 'btnCancel'));
      if (value === 'promptOK') return error && promptCancelled !== undefined && form.cfg !== promptCancelled &&
        (message.includes('Подключение прервано') || ui.text(dialog).includes('Подключение прервано')) && msg('ok', 'OK');
      if (value === 'resultDetails') return detailsButton && !ui.visible(details) &&
        detailsButton.getAttribute('aria-expanded') !== 'true' && selector(detailsButton);
      if (deactivateModal && value === 'deactivateNo') return msg('cancel', 'Нет');
      if (deactivateModal && value === 'deactivateYes') {
        const [record, ...others] = ext.GetSelectedGridRecords(view.ListView) ?? [];
        return record && !others.length && await id(record.data.Data) === target &&
          postgres(record.data) && status(record.data) === 'on' && msg('yes', 'Да');
      }
      if (value === 'validationOK') return validationModal && msg('ok', 'OK');
      if (value === 'resultOK') return (passed || failed) && msg('ok', 'OK');
      if (value === 'confirm') return wizard && messageBox && submission?.button === 'btnClose' && form === globalThis.Ext.Msg &&
        form?.cfg !== submission.normal && title === 'Подтвердить' &&
        message.includes('Вы действительно хотите закрыть мастер настройки?') && msg('yes', 'Да');
      if (value === 'deleteConfirm' && messageBox && where === 'list' && submission?.button === 'btnDeleteConnection' &&
          form === globalThis.Ext.Msg && form?.cfg !== submission.normal && title === 'Удаление подключения' &&
          message === 'Действительно удалить подключение PostgreSQL?') {
        const [record, ...others] = ext.GetSelectedGridRecords(view.ListView) ?? [];
        return record && !others.length && blank(record.data) && await id(record.data.Data) === target && msg('yes', 'Удалить');
      }
      return null;
    }
    if (phase === 'control') {
      const special = await currentControl(value);
      if (special) return special;
    }
    if ((wizard && !overlays.hasBlockingOverlay) || sslForm || pathForm) {
      if (phase === 'field') return fieldState(value);
      if (phase === 'path' && pathForm) {
        const server = fieldState('server')?.value, database = fieldState('database')?.value;
        return safeAddress(server) && safeAddress(database) ? { server, database } : null;
      }
      if (phase === 'ssl' && sslForm) {
        const data = snapshot(fields.ssl);
        if (!data) return null;
        data.enabled.key_password = enabled(ui.native(within(dialog, 'pedSSLKeyPassword;ValueControl')));
        return data;
      }
      if (phase === 'common' && wizard) {
        const data = snapshot(fields.common);
        if (!data || !safeAddress(data.settings.connection_string)) return null;
        for (const [name, button] of Object.entries({ test: 'btnTestConnection', connect: 'btnExecute', finish: 'btnDone' }))
          data.enabled[name] = enabled(ui.native(within(wizard, button)));
        data.ssl_summary_present = sslSummary();
        data.enabled.password = enabled(ui.native(within(wizard, 'pedPassword;ValueControl')));
        data.enabled.connection_dialog = Boolean(selector(within(wizard, 'pedDatabasePath;ValueControl;trg_picker')));
        if (value) data.invalid = fields.common.some(fieldInvalid);
        return data;
      }
      if (phase === 'control' && command === 'input') {
        const cmp = ui.native(field(name));
        return enabled(cmp) && cmp.inputEl?.dom?.type !== 'password' ? selector(cmp.inputEl?.dom) : null;
      }
      if (phase === 'control' && ['check', 'picker', 'option'].includes(command)) {
        const el = field(name), cmp = ui.native(el);
        if (!enabled(cmp)) return null;
        if (command === 'check') return selector(within(el, 'DisplayEl'));
        if (command === 'picker') return selector(within(el, 'trg_picker'));
        const picker = cmp.isExpanded && cmp.getPicker?.()?.el?.dom;
        const caption = choices[name]?.[choice];
        if (!picker || !caption) return null;
        const data = ui.readCompleteStoreRows(cmp.getStore?.());
        if (!data.complete || data.items.filter(row => row.get(cmp.displayField) === caption).length !== 1) return null;
        return selector(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)));
      }
      if (phase === 'control' && wizard && !dialog) {
        const controls = { sslOpen: 'edtSSLParams;trg_btnSSLOpenParams', pathOpen: 'pedDatabasePath;ValueControl;trg_picker',
          refresh: 'fldLabel;trg_trgReturnDefaultConnectionTitle', btnClose: 'btnClose',
          btnDone: 'btnDone', btnExecute: 'btnExecute', btnTestConnection: 'btnTestConnection' };
        const el = controls[value] && within(wizard, controls[value]);
        if (value === 'btnDone' && ui.text(el) !== 'Готово') return null;
        return selector(el);
      }
    }
    if (overlays.hasBlockingOverlay) return null;
    if (phase === 'control' && ['scenario', 'list'].includes(where)) {
      if (value === 'crumb') return selector(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
        .filter(el => ui.native(el)?._node?.data?.node === module)));
      const tree = exact('MF;MapTreeForm;tree');
      if (value === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      if (value === 'navigatorRow' && tree) {
        const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
        return selector(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
          render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
      }
    }
    if (where === 'module' && phase === 'control' && ['connections', 'scenario'].includes(value)) {
      const label = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
      return selector(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === label)));
    }
    if (where !== 'list' || !ui.visible(root)) return null;
    const store = ext.GetStoreSource(view.Store), range = store?.getRange?.();
    if (!Array.isArray(range) || range.length !== store.getCount?.() || store.getTotalCount?.() > range.length ||
        store.isLoading?.() || view.Store.isLoading?.() || store.isBufferedStore || view.Store.getRemoteFilter?.() ||
        view.Store.isBufferedStore || view.Store.getProxy?.()?.enablePaging) return null;
    const records = [...range];
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data), label: data.Title, path: data.ConnectionPath, generated: data.GeneratedTitle,
      postgres: postgres(data), status: status(data), blank: blank(data),
    })));
    if (controller.FController !== view || ext.GetStoreSource(view.Store) !== store || records.length !== store.getCount() ||
        !records.every((record, i) => store.getRange()[i] === record) || rows.some(row => !row.connection_id || !row.status) ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (phase === 'rows') return rows;
    if (phase === 'control' && value === 'postgres') {
      if (rows.length >= 200) return null;
      return selector(exact(listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>PostgreSQL;TreeText'));
    }
    const index = rows.findIndex(row => row.connection_id === target && row.postgres), record = records[index];
    if (!record) return null;
    const list = view.ListView, render = list.getView?.() ?? list, element = render.getNode(record);
    const ownedRow = root.contains(element) && render.getRecord(element) === record;
    if (phase === 'icon') return status(record.data) === value && ownedRow &&
      Boolean(element.matches('.bg-icon-connection_' + value) || ui.all('.bg-icon-connection_' + value, element).length);
    if (phase === 'control' && value === 'row') return ownedRow && selector(element);
    const inspectorButton = within(root, 'ConnectionsViewWizard;btnShowDescription');
    if (inspectorButton && ['inspector', 'properties', 'inspectorToggle', 'inspectorExpand'].includes(phase === 'control' ? value : phase)) {
      const selected = ext.GetSelectedGridRecords(list);
      if (selected?.length !== 1 || selected[0] !== record) return null;
      const pressed = inspectorButton.classList.contains('x-btn-pressed');
      if (phase === 'inspector') return { pressed };
      if (phase === 'control' && value === 'inspectorToggle') return selector(inspectorButton);
      const tree = within(root, 'PropertyInspector;trpInspector');
      if (!pressed || !ui.visible(tree)) return null;
      const name = 'Настройка кавычек';
      const branch = 'DisplayValue_PostgreSQL>Подключение>Настройки_подключения_к_БД';
      const cell = within(tree, branch + '>Настройка_кавычек');
      if (phase === 'control') {
        if (cell) return null;
        const branchCell = within(tree, branch), row = branchCell?.closest('tr');
        if (!row || row.getAttribute('aria-expanded') === 'true' || row.closest('.x-grid-tree-node-expanded')) return null;
        const expander = ui.one(ui.all('.x-tree-expander', row));
        const anchor = selector(branchCell);
        return expander && anchor ? `tr:has(${anchor}) .x-tree-expander` : null;
      }
      if (cell) return { quote_setting: ui.text(cell) };
      const cmp = ui.native(tree), matches = [];
      const rootNode = cmp?.getStore?.()?.getRoot?.() ?? cmp?.getRootNode?.();
      rootNode?.cascadeBy?.(node => {
        if (node.get('text') === name || node.get('name') === name) {
          const value = node.get('DisplayValue') ?? node.get('displayValue') ?? node.get('TuneValue') ?? node.get('value');
          if (typeof value === 'string') matches.push(value);
        }
      });
      return matches.length === 1 ? { quote_setting: matches[0] } : null;
    }
    if (phase !== 'control' || !['btnConfigConnection', 'btnConnect', 'btnDeleteConnection'].includes(value)) return null;
    const selected = ext.GetSelectedGridRecords(list);
    if (selected?.length !== 1 || selected[0] !== record ||
        (value === 'btnConnect' && status(record.data) !== 'on') ||
        (value === 'btnConfigConnection' && status(record.data) === 'on' && !task.parameters.allow_deactivate) ||
        (value === 'btnDeleteConnection' && !blank(record.data))) return null;
    const button = exact(listTid + ';tbrActions;' + value);
    return ui.native(button) && root.contains(button) ? selector(button) : null;
  };
}
