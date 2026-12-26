import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { bindConnectionUi } from './connection-ui-browser.mjs';
import { bindConnectionDialog, runConnectionDialog } from './connection-dialog-browser.mjs';
import { sqliteValue } from './connection-sqlite.mjs';

const key = 'connection.dialog';
const choices = (...values) => ({ enum: values });
const text = maxLength => ({ type: 'string', maxLength });
const bool = { type: 'boolean' };
const close = choices('confirm_discard', 'keep_then_discard');
const mode = choices('auto', 'manual');
const status = choices('untested', 'on', 'off', 'error');
const target = { connection_id: STUDIO_GUID_SCHEMA, target_label: text(200) };
const actions = {
  inspect_new_wizard: {
    provider_name: text(200), close_action: close, draft_label: text(200), draft_comment: text(500),
  },
  configure_active_warning: {
    ...target, label: text(200), decision: choices('no', 'yes', 'yes_remember'),
    allow_session_suppression: { const: true }, close_action: { const: 'confirm_discard' },
  },
  edit_common_fields: {
    ...target,
    open_via: { ...choices('button', 'enter', 'dblclick'), description: 'Required for edit_common_fields.' },
    label_mode: mode, label: text(200),
    comment: text(500), restore_auto_label: { const: true }, finish: choices('discard', 'apply'),
    verify_sort_preserved: bool,
  },
};
const scope = {
  document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: choices(...Object.keys(actions)),
};
const fields = studioObjectSchema({
  label_mode: mode, label: text(5000), comment: text(5000), label_redacted: { const: true },
  comment_redacted: { const: true }, label_editable: bool,
}, ['label_mode', 'label_editable']);
const buttonNames = ['btnClose', 'btnDone', 'btnTestConnection', 'btnURLTest', 'btnConnect', 'btnExecute'];
const count = { type: 'integer', minimum: 0 };
const outputs = {
  inspect_new_wizard: {
    provider_name: text(200), initial: fields, path_empty: { const: true }, count_before: count, count_after: count,
    kept_open: bool, buttons: studioObjectSchema(Object.fromEntries(buttonNames.map(name => [name, bool]))),
  },
  configure_active_warning: {
    connection_id: STUDIO_GUID_SCHEMA, status, warning_shown: { const: true }, warning_text: text(5000),
    warning_buttons: { type: 'array', items: choices('Да', 'Да, больше не спрашивать', 'Нет'), minItems: 3, maxItems: 3, uniqueItems: true },
  },
  edit_common_fields: {
    connection_id: STUDIO_GUID_SCHEMA, status, initial: fields, edited: fields,
    finish: actions.edit_common_fields.finish, sort_preserved: bool,
  },
};

function guid(value) {
  const pattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (typeof value !== 'string') return null;
  const id = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  return pattern.test(id) ? id.toLowerCase() : null;
}

function sensitive(value) {
  return /[/\\]|\b(?:https?|ftp|mailto|file|data):|\bwww\.|[^\s@]+@[^\s@]+|:\d{2,}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(value)
    || /[^\s:@]+:[^\s:@]+@|^\s*REST:\s*\S/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_])(?:auth(?:orization)?|key)\s*[:=]/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_.-])(?:localhost|[a-z0-9]+(?:[.-][a-z0-9]+)+):\w/iu.test(value)
    || /\b(?:[a-z0-9-]+\.)+(?:local|com|net|org|io|db|sqlite3?|lgp|lgx|xsd)\b/iu.test(value)
    || /(?:pass(?:word|wd)?|pwd|token|secret|(?:api|access|private)[ _-]?key|authorization|парол[ья]|токен|секрет|ключ|connection\s*string|строка\s*подключения)\s*[:=]|bearer\s+\S/iu.test(value);
}

export const connectionDialogOp = {
  tool: {
    name: 'dock_connection_dialog',
    description: 'Inspect and discard a blank provider wizard, handle the warning before configuring an active card, or edit the common connection title and comment. edit_common_fields requires open_via (button, enter, or dblclick). See references/studio/connections-dialogs.md. Never supply secrets. Package changes stay in memory.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...scope, ...Object.assign({}, ...Object.values(actions)),
      close_action: close,
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...scope, ...Object.assign({}, ...Object.values(outputs)), package_saved: { const: false },
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const { operation_id, document_id, workflow_id, action, ...args } = request;
    const allowed = Object.hasOwn(actions, action) && actions[action];
    const has = key => Object.hasOwn(args, key);
    const targetCount = ['connection_id', 'target_label', ...(action === 'configure_active_warning' ? ['label'] : [])]
      .filter(has).length;
    if (!allowed || Object.keys(args).some(name => !Object.hasOwn(allowed, name))
      || (action === 'inspect_new_wizard' ? !has('provider_name') || !has('close_action') : targetCount !== 1)
      || (action === 'configure_active_warning' && (!has('decision')
        || (args.decision === 'yes_remember') !== (args.allow_session_suppression === true)))
      || (action === 'edit_common_fields' && (!has('finish') || !has('open_via')
        || (has('label') && (args.label_mode === 'auto' || args.restore_auto_label))
        || (args.label_mode === 'manual' && args.restore_auto_label)))) {
      throw Error('Supply only the arguments required by the selected connection dialog action');
    }
    for (const [name, value] of Object.entries(args)) {
      const rule = allowed[name];
      if (rule.enum && !rule.enum.includes(value) || 'const' in rule && value !== rule.const
        || rule.type === 'boolean' && typeof value !== 'boolean'
        || name === 'connection_id' && !guid(value)) throw Error('Invalid connection dialog argument');
      if (rule.type === 'string' && (typeof value !== 'string' || value.length > rule.maxLength
        || (['provider_name', 'target_label', 'label', 'draft_label'].includes(name) && !value.trim())
        || sensitive(value) || /[;|<>"'\p{Cc}]/u.test(value))) throw Error('Supply safe text for the connection dialog');
    }
    const prepared = prepareStudioScenario(request, context, { extraTask: { key, writable: true } });
    return { ...prepared, parameters: { document_id, workflow_id, action } };
  },
  browserCode(task) {
    const listTask = { ...task, parameters: { ...task.parameters,
      label: task.parameters.target_label ?? (task.parameters.action === 'configure_active_warning' ? task.parameters.label : undefined),
    } };
    return makeStudioBrowserCode(runConnectionDialog, task, bindConnectionDialog, makeStudioReceipt,
      bindConnectionUi, listTask, guid, sensitive, buttonNames, sqliteValue);
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output, args = browserTask.parameters;
    const keys = Object.keys(outputs[p.action]);
    const allowed = [...Object.keys(scope), 'package_saved', ...keys];
    if (!outcome.cleanup_complete || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || o.action !== p.action || o.package_saved !== false || Object.keys(o).some(name => !allowed.includes(name))
      || keys.some(name => name !== 'sort_preserved' && !Object.hasOwn(o, name))
      || ['initial', 'edited'].some(name => o[name] && ['label', 'comment'].some(field => {
        const value = o[name][field];
        return value === undefined ? o[name][field + '_redacted'] !== true
          : o[name][field + '_redacted'] === true || sensitive(value) || /\p{Cc}/u.test(value);
      }))
      || (o.warning_text && (sensitive(o.warning_text) || /\p{Cc}/u.test(o.warning_text)))
      || (args.connection_id && o.connection_id !== guid(args.connection_id))
      || (p.action === 'inspect_new_wizard' && (o.provider_name !== args.provider_name
        || o.kept_open !== (args.close_action === 'keep_then_discard')
        || o.count_after < o.count_before || o.count_after > o.count_before + 1))
      || (p.action === 'configure_active_warning' && (o.status === 'on') !== (args.decision === 'no'))
      || (p.action === 'edit_common_fields' && (o.finish !== args.finish || o.status === 'on'
        || (args.verify_sort_preserved && o.sort_preserved !== true)))) {
      throw Error('Connection dialog receipt does not match the admitted request');
    }
  },
  redactForLog(outcome) {
    const { document_id, workflow_id, action, package_saved } = outcome.output ?? {};
    if (!action) return outcome;
    return { ...outcome, output: { document_id, workflow_id, action, package_saved } };
  },
  uncertainCode: 'CONNECTION_DIALOG_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and prepared scenario before retrying a change.',
};
