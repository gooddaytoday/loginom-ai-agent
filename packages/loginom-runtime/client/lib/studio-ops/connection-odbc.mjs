import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { connectionCardOp } from './connection-card.mjs';
import { connectionManageOp } from './connection-manage.mjs';
import { connectionUiOp } from './connection-ui.mjs';
import { runOdbc } from './connection-odbc-browser.mjs';
import { bindOdbc } from './connection-odbc-surface.mjs';
import { bindOdbcDialogs } from './connection-odbc-dialogs.mjs';
import { bindOdbcWizard } from './connection-odbc-wizard.mjs';

const described = (schema, description) => ({ ...schema, description });
const scope = {
  document_id: described(STUDIO_ID_SCHEMA, 'Document ID from dock_prepare.'),
  workflow_id: described(STUDIO_ID_SCHEMA, 'ID of the prepared root scenario in the target module.'),
};
const statuses = ['untested', 'on', 'off', 'error'];
const card = studioObjectSchema({
  connection_id: STUDIO_GUID_SCHEMA, status: { enum: statuses }, active: { type: 'boolean' },
  generated_title: { type: 'boolean' }, label_redacted: { const: true },
});
const bool = { type: 'boolean' };
const timeout = { type: 'integer', minimum: 0, maximum: 2073600 };
const settingsView = studioObjectSchema({
  label_mode: { enum: ['auto', 'custom'] }, login_prompt: bool, system_tables: bool, quote_names: bool,
  without_client: bool, clear_pool: bool, single_session: bool, busy_timeout: timeout, connection_timeout: timeout,
  connection_string_set: bool, login_set: bool, comment_set: bool, login_prompt_editable: bool, password_editable: bool,
});
const optional = properties => studioObjectSchema(properties, []);
const text = { type: 'string', maxLength: 4096 };
const editFields = {
  connection_string: described(text, 'DSN or credential-free ODBC attributes. The entire value is private.'),
  login: described(text, 'Login editor value. Kept private. Passwords are unsupported.'),
  title: described(text, 'Nonblank custom label. Setting this selects custom mode.'),
  comment: described(text, 'Optional multiline comment. An empty value clears it.'),
  label_mode: described({ enum: ['auto', 'custom'] }, 'Automatic or custom label mode.'),
  login_prompt: described(bool, 'Ask for login and password if Studio policy allows changing this field.'),
  system_tables: described(bool, 'Show system tables.'),
  quote_names: described(bool, 'Quote object names.'),
  single_session: described(bool, 'Use one database session. Apply pool changes separately when required.'),
  clear_pool: described(bool, 'Clear the pool on deactivation. Subject to single-session availability.'),
  busy_timeout: described(timeout, 'Busy session timeout in whole seconds, from 0 to 2073600.'),
  connection_timeout: described(timeout, 'Connection timeout in whole seconds, from 0 to 2073600.'),
};
const access = { enum: ['private', 'protected', 'internal', 'public'] };
const referenceId = described(STUDIO_GUID_SCHEMA, 'Exact ODBC reference node GUID on the prepared scenario canvas.');
const reference = studioObjectSchema({
  node_id: STUDIO_GUID_SCHEMA, connection_id: { oneOf: [STUDIO_GUID_SCHEMA, { const: null }] },
  broken: bool, consumer_count: { type: 'integer', minimum: 0 },
});
const commonOutputs = {
  connection_id: STUDIO_GUID_SCHEMA, node_id: STUDIO_GUID_SCHEMA, access_modifier: access,
  deleted: { const: true }, consumers_preserved: { const: true },
};
const connectionId = described(STUDIO_GUID_SCHEMA, 'Exact ODBC card GUID obtained by listing the target module.');
const corrections = {
  ODBC_DEPENDENCIES_UNVERIFIED: 'Verify dependencies in the package, including other modules and public references, before deletion.',
  ODBC_HAS_CONSUMERS: 'Move or remove the card’s consumers in Studio before deleting it.',
  ODBC_COMMON_ACTION_REFUSED: 'Check the exact card or reference, its dependencies and the enabled Studio command.',
  ODBC_REFERENCE_NOT_FOUND: 'Inspect the ODBC scenario references and supply the exact reference node GUID.',
  ODBC_VENDOR_UNAVAILABLE: 'Open the ODBC vendor in Sources > Databases and verify it is available in this module.',
  ODBC_CONTROL_CHANGED: 'Wait for the prepared card and its controls to settle before repeating the request.',
  ODBC_FIELD_LOCKED: 'Check the field availability and change the controlling mode in Studio first.',
  ODBC_DSN_UNVERIFIED: 'Check the DSN picker in Studio and wait for its list to load.',
  ODBC_DRAFT_UNVERIFIED: 'Check the requested settings and the field constraints before trying another change.',
  ODBC_EMPTY_ADDRESS: 'Supply a nonempty DSN or credential-free driver string before applying the settings.',
  ODBC_CARD_NOT_FOUND: 'List the prepared module and select the exact ODBC card GUID.',
  ODBC_ACTIVE_CARD: 'Use list for the active card. Get explicit permission before deactivating it for configuration.',
  ODBC_WIZARD_UNAVAILABLE: 'Verify the card is configurable and its ODBC wizard can load in Studio.',
  ODBC_READBACK_UNVERIFIED: 'Check the target card and its status in Studio before continuing.',
  ODBC_WORKSPACE_UNAVAILABLE: 'Open the intended root scenario and verify its tab, version and package access.',
  ODBC_INVENTORY_UNVERIFIED: 'Wait for the connection list to load, clear its filters and verify the prepared module.',
  ODBC_UNCONFIRMED: 'Inspect the original operation_id and the prepared scenario before trying another action.',
};
const testCategories = [
  ['driver_library_unavailable', "can't open lib|cannot open shared object file|не удалось загрузить библиотеку"],
  ['driver_or_dsn_unavailable', 'data source name not found|no default driver specified|не найден.{0,30}драйвер|драйвер.{0,30}не найден'],
  ['empty_connection_string', 'не указана строка подключения|empty connection string'],
  ['invalid_connection_string', 'invalid connection string|неверная строка подключения|не удалось получить путь к бд'],
  ['authentication_failed', 'authentication failed|invalid authorization|login failed|неверн.{0,20}парол'],
  ['connection_timeout', 'timed? out|timeout|время ожидания'],
];
const testMessages = {
  driver_library_unavailable: 'Check the ODBC driver library installed for the Studio service.',
  driver_or_dsn_unavailable: 'Check that the ODBC driver or DSN is registered for the Studio service.',
  empty_connection_string: 'Configure a DSN or credential-free driver string.',
  invalid_connection_string: 'Check the DSN or driver attributes in Studio.',
  authentication_failed: 'Verify credentials in Studio through the authorized sign-in flow.',
  connection_timeout: 'Check the driver, server reachability and connection timeout.',
  prompt_required: 'An authorized operator can complete the database sign-in prompt in Studio.',
  driver_error: 'Check the driver and DSN locally in Studio. Keep the diagnostic private.',
};
const spec = { statuses, corrections, testCategories, testMessages, icon: 'bg-vendor-icon-odbcunidacdbconnection' };

function guid(value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

function safeAddress(value) {
  if (!value || /^[\p{L}\p{N}_. -]+$/u.test(value)) return true;
  const attributes = new Set(['dsn', 'driver', 'server', 'host', 'port', 'database', 'dbq', 'encrypt',
    'trusted_connection', 'integrated security', 'trustservercertificate']);
  const segments = value.trim().replace(/;$/, '').split(';');
  const seen = new Set();
  for (const segment of segments) {
    const pair = /^([a-z_ ]+)\s*=\s*(\{[^{}=@;\p{Cc}]+\}|[^{}=@;\p{Cc}]+)$/iu.exec(segment.trim());
    const key = pair?.[1].trim().toLowerCase();
    if (!attributes.has(key) || seen.has(key) || !pair[2].replace(/[{}]/g, '').trim()) return false;
    seen.add(key);
  }
  return seen.has('dsn') || seen.has('driver');
}

function checkSettings(settings) {
  if (!settings || !Object.keys(settings).length) throw Error('Supply at least one ODBC setting to edit.');
  if (settings.connection_string !== undefined && !safeAddress(settings.connection_string)) {
    throw Error('Use a plain DSN or Driver/DSN attributes without embedded credentials.');
  }
  if (settings.title !== undefined && (!settings.title.trim() || settings.label_mode === 'auto' ||
      /[;=|<>\p{Cc}]/u.test(settings.title))) {
    throw Error('Use a nonblank custom title without connection attributes or Studio delimiters.');
  }
  if (settings.login !== undefined && /[;=\p{Cc}]/u.test(settings.login)) {
    throw Error('Supply a login without connection attributes or control characters.');
  }
  if (settings.single_session === true && settings.clear_pool !== undefined) {
    throw Error('Apply the pool setting in a separate action before enabling one session.');
  }
}

function familyCode(task) {
  const { action, document_id, workflow_id, connection_id, node_id, new_label, access_modifier } = task.parameters;
  const base = { document_id, workflow_id };
  const shared = { ...task, deadline: task.deadline - 6500, readOnly: !task.writable && task.readOnly === true };
  if (action === 'add_reference') {
    return connectionCardOp.browserCode({ ...shared, workflow: task.workflowRef,
      parameters: { ...base, action, connection_id } });
  }
  if (action === 'inspect_references' || action === 'replace_reference') {
    const parameters = action === 'inspect_references' ? { ...base, action: 'inspect_scenario_connections' }
      : { ...base, action: 'repair_reference', node_id, target_connection_id: connection_id };
    return connectionUiOp.browserCode({ ...shared, key: 'connection.ui', parameters });
  }
  if (['delete', 'rename', 'clone', 'read_access', 'set_access'].includes(action)) {
    const parameters = { ...base, action, connection_id,
      ...(action === 'delete' ? { confirm_delete: true } : {}),
      ...(action === 'rename' ? { new_label } : {}),
      ...(action === 'set_access' ? { access_modifier } : {}),
    };
    // Connection management shortens the browser deadline for single-card commands by 55 s.
    return connectionManageOp.browserCode({ ...shared, deadline: shared.deadline + 55_000, key: 'connection.manage', parameters });
  }
  return null;
}

function odbcOperation({ suffix, name, description, actions, input, output, writable, check }) {
  const key = 'connection.odbc' + suffix;
  return {
    tool: {
      name, description,
      inputSchema: studioObjectSchema({
        operation_id: described(STUDIO_ID_SCHEMA, 'Unique Dock operation ID. Inspect this ID after an uncertain result.'),
        ...scope,
        action: described({ enum: actions }, 'ODBC action to perform in the prepared module.'),
        ...input,
      }, ['operation_id', ...Object.keys(scope), 'action']),
      annotations: { readOnlyHint: !writable, destructiveHint: writable, idempotentHint: !writable, openWorldHint: false },
    },
    action: {
      action_key: key, revision: '1', capability: key, timeout_ms: 75_000,
      output_schema: studioObjectSchema({
        ...scope, action: { enum: actions }, provider: { const: 'odbc' },
        package_saved: { const: false }, ...output,
      }, [...Object.keys(scope), 'action', 'provider', 'package_saved']),
    },
    enabled: ({ userProfile }) => userProfile,
    connectionGuard: 'in-receipt',
    mutates_package: writable,
    prepare(request, context) {
      const readOnly = context.studioWorkspace.metadata.workspacePreparation?.state?.package_ref?.read_only;
      if (typeof readOnly !== 'boolean') throw Error('Verify the prepared package access in Studio.');
      const id = guid(request.connection_id);
      check(request, id);
      const settings = request.settings;
      const prepared = prepareStudioScenario({
        ...request, ...(id ? { connection_id: id } : {}), ...(request.node_id ? { node_id: guid(request.node_id) } : {}),
        ...(settings?.title !== undefined && settings.label_mode === undefined
          ? { settings: { ...settings, label_mode: 'custom' } } : {}),
      },
        context, { writable, extraTask: { key, writable, readOnly } });
      const { settings: _settings, new_label, ...parameters } = prepared.parameters;
      return { ...prepared, parameters };
    },
    beforeExecute({ browserTask }, _workspace, redactor) {
      const { settings, new_label } = browserTask.parameters;
      for (const value of [settings?.connection_string, settings?.login, settings?.title, settings?.comment, new_label]) {
        if (typeof value === 'string' && value) redactor?.prime?.({ secret: value });
      }
    },
    browserCode(task) {
      const browser = makeStudioBrowserCode(runOdbc, task, bindOdbc, bindOdbcWizard, bindOdbcDialogs, makeStudioReceipt, guid, spec);
      const family = familyCode(task);
      return family ? `(runFamily => ${browser})(async page => (${family}))` : browser;
    },
    validateReceipt({ parameters }, outcome) {
      if (outcome.status !== 'SUCCEEDED') return;
      const { action, document_id, workflow_id, include_dsn_count } = parameters;
      const o = outcome.output;
      if (action === 'test' && (!o.card || o.card.connection_id !== parameters.connection_id ||
          typeof o.test_passed !== 'boolean' || o.test_passed !== !o.test_category ||
          (o.test_category && o.test_hint !== testMessages[o.test_category]))) {
        throw Error('ODBC test receipt did not confirm the admitted action');
      }
      if (action === 'inspect_references' && !o.references ||
          action === 'delete' && o.deleted !== true ||
          action === 'clone' && (!o.card || o.card.connection_id !== o.connection_id ||
            o.connection_id === parameters.connection_id || o.card.status !== 'untested') ||
          action === 'set_access' && o.access_modifier !== parameters.access_modifier ||
          ['add_reference', 'replace_reference'].includes(action) && !guid(o.node_id) ||
          action === 'replace_reference' && (o.node_id !== parameters.node_id || o.consumers_preserved !== true) ||
          ['read_access', 'set_access'].includes(action) && !access.enum.includes(o.access_modifier) ||
          ['delete', 'rename', 'add_reference', 'replace_reference', 'read_access', 'set_access'].includes(action) &&
            o.connection_id !== parameters.connection_id) {
        throw Error('ODBC management receipt did not confirm the admitted action');
      }
      if (o.action !== action || o.document_id !== document_id || o.workflow_id !== workflow_id ||
          !outcome.cleanup_complete || (!writable && outcome.effect_possible) ||
          o.deactivated_for_edit && !parameters.allow_deactivate ||
          (include_dsn_count === true) !== Object.hasOwn(o, 'dsn_count') ||
          ['read', 'create', 'update', 'cancel'].includes(action) && (!o.card || !o.settings ||
            parameters.connection_id && o.card.connection_id !== parameters.connection_id) ||
          action === 'list' && (!o.connections || new Set(o.connections.map(row => row.connection_id)).size !== o.connections.length ||
            o.connections.some(row => !guid(row.connection_id) || row.active !== (row.status === 'on')))) {
        throw Error('ODBC receipt did not confirm the admitted action');
      }
    },
    uncertainCode: 'ODBC_UNCONFIRMED',
    inspectInstruction: corrections.ODBC_UNCONFIRMED,
  };
}

export const connectionOdbcReadOp = odbcOperation({
  suffix: '.read', name: 'dock_connection_odbc_read', writable: false,
  description: 'List ODBC cards, read settings and access, or inspect scenario references in Studio 7.4.2. Results omit labels and connection strings. See references/studio/connection-odbc.md.',
  actions: ['list', 'read', 'read_access', 'inspect_references'], input: {
    connection_id: connectionId,
    include_dsn_count: described(bool, 'For read, count the available DSNs without returning their names.'),
  },
  check(request, id) {
    if (request.include_dsn_count !== undefined && request.action !== 'read') {
      throw Error('Use include_dsn_count only with read.');
    }
    if (['list', 'inspect_references'].includes(request.action) ? request.connection_id !== undefined : !id) {
      throw Error('Supply the exact ODBC card GUID for read or read_access. Omit it for inventory and references.');
    }
  },
  output: { connections: { type: 'array', maxItems: 200, items: card }, card, settings: settingsView,
    references: { type: 'array', maxItems: 200, items: reference },
    dsn_count: { type: 'integer', minimum: 0 }, ...commonOutputs },
});

export const connectionOdbcOp = odbcOperation({
  suffix: '', name: 'dock_connection_odbc', writable: true,
  description: 'Create, configure, test or manage ODBC cards and scenario references in a writable Studio 7.4.2 module. See references/studio/connection-odbc.md.',
  actions: ['create', 'update', 'cancel', 'test', 'delete', 'add_reference', 'replace_reference', 'rename', 'clone', 'set_access'],
  input: {
    connection_id: connectionId, settings: described(optional(editFields), 'Partial ODBC settings for create, update or cancel.'),
    scope: described({ enum: ['wizard', 'list'] }, 'Where to run test. Defaults to wizard, without saving changes.'),
    allow_empty_path: described({ const: true }, 'Explicit consent to apply an empty path after the specific Studio warning.'),
    allow_deactivate: described(bool, 'Explicit consent to deactivate an active card before update or cancel.'),
    confirm_delete: described({ const: true }, 'Explicit authorization to delete the selected card after checking its dependencies.'),
    node_id: referenceId,
    new_label: described(text, 'New custom label for rename. Use a simple name without addresses or secrets.'),
    access_modifier: described(access, 'Visibility to set for the selected ODBC connection card.'),
  },
  output: { card, settings: settingsView, test_passed: bool, test_category: { enum: Object.keys(testMessages) },
    test_hint: { enum: Object.values(testMessages) }, deactivated_for_edit: { const: true }, ...commonOutputs },
  check(request, id) {
    const { action, connection_id, settings, scope, allow_empty_path, allow_deactivate, confirm_delete, new_label, access_modifier, node_id } = request;
    if (action === 'create' ? connection_id !== undefined : !id) {
      throw Error('Select the exact ODBC card GUID. Omit it for create.');
    }
    const allowed = {
      create: ['settings', 'allow_empty_path'], update: ['settings', 'allow_empty_path', 'allow_deactivate'], cancel: ['settings', 'allow_deactivate'], test: ['scope'],
      delete: ['confirm_delete'], add_reference: [], replace_reference: ['node_id'], rename: ['new_label'],
      clone: [], set_access: ['access_modifier'],
    }[action];
    if (Object.entries({ settings, scope, allow_empty_path, allow_deactivate, confirm_delete, new_label, access_modifier, node_id })
        .some(([name, value]) => value !== undefined && !allowed.includes(name))) {
      throw Error('Supply only the options described for the chosen ODBC action.');
    }
    if (settings || action === 'update' || action === 'cancel') checkSettings(settings);
    if (allow_empty_path && settings?.connection_string !== '') {
      throw Error('Confirm an empty path only with an explicitly empty connection_string.');
    }
    if (action === 'delete' && confirm_delete !== true) throw Error('Set confirm_delete only after the user authorizes deletion.');
    if (action === 'replace_reference' && !guid(node_id)) throw Error('Supply the exact ODBC reference node GUID.');
    if (action === 'set_access' && !access_modifier) throw Error('Supply the intended access modifier.');
    if (action === 'rename' && (!new_label?.trim() || new_label.length > 200 || !/^[\p{L}\p{N} ._-]+$/u.test(new_label))) {
      throw Error('Use a simple custom label up to 200 characters.');
    }
  },
});
