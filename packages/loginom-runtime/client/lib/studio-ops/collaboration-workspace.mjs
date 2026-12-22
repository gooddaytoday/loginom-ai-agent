import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {collaborationContext, runCollaboration} from './collaboration-workspace-inspect.mjs';
import {collaborationWorkspaceInStudio} from './collaboration-workspace-browser.mjs';

const actionKey = 'collaboration.workspace';
const command = {enum: ['inspect_state', 'inspect_publish', 'inspect_password_dialog', 'inspect_library_candidates', 'save_all']};
const bool = {type: 'boolean'};
const text = {type: 'string'};
const integer = {type: 'integer'};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const list = items => ({type: 'array', items});
const controls = names => studioObjectSchema(Object.fromEntries(names.map(name =>
  [name, studioObjectSchema({visible: bool, disabled: bool})])));
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command};
const notices = list(studioObjectSchema({title: text, text, severity: {enum: ['warning', 'info', 'error', 'unknown']}}));
const summary = {path: text, name: text};
const passwordField = studioObjectSchema({visible: bool, html_readonly: nullable(bool), cmp_readonly: nullable(bool),
  max_length: nullable(integer), is_valid: nullable(bool)});
const outputByCommand = {
  inspect_state: {
    packages: list(studioObjectSchema({...summary, path: nullable(text), persisted: bool, modified: bool,
      read_only: bool, has_running_nodes: bool, is_active: bool})),
    package_menu: controls(['btnOpenPackage', 'btnSavePackage', 'btnSaveAsPackage', 'btnSaveAllPackages',
      'btnClosePackage', 'btnCloseAllPackages']),
    toolbar: controls(['btnPackagesMenu', 'btnNavigator', 'btnFilestorage', 'btnWebService', 'btnAvatar']),
    app_menu: controls(['btnLock', 'btnChangePassword', 'btnLogOut']),
    toasts: notices, storage_roots: list(text),
  },
  inspect_publish: {
    web_services_available: bool, can_publish: bool,
    buttons: controls(['btnAdd', 'btnUpdatePublication', 'btnEdit', 'btnFinish', 'btnRefresh']),
    publication_count: integer,
  },
  inspect_password_dialog: {
    fields: studioObjectSchema({edtOldPassword: passwordField, edtNewPassword1: passwordField, edtNewPassword2: passwordField}),
    apply_disabled: bool, cancel_disabled: bool, focus_probe: passwordField,
  },
  inspect_library_candidates: {
    candidates: list(studioObjectSchema({text, package_name: text, filename: nullable(text), selectable_path: bool})),
  },
  save_all: {
    saved_packages: list(studioObjectSchema(summary)), skipped_read_only_packages: list(studioObjectSchema(summary)), notices,
  },
};
const args = [makeStudioReceipt, collaborationContext, collaborationWorkspaceInStudio];

export const collaborationWorkspaceOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_collaboration_workspace',
    description: 'Inspect Studio packages, menus, publishing controls, password dialog metadata or shared library candidates. Use save_all with confirm_save:true only on an explicit user request to save all open packages. See references/studio/collaboration-session.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...identity, dismiss_read_only_toast: bool, probe_focus: bool,
      confirm_save: {const: true},
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 30_000,
    output_schema: studioObjectSchema({
      ...identity, package_saved: bool, ...Object.assign({}, ...Object.values(outputByCommand)),
    }, [...Object.keys(identity), 'package_saved']),
  },
  prepare(request, context) {
    if (request.command === 'save_all' && request.confirm_save !== true) throw Error('save_all requires confirm_save:true');
    for (const [key, command] of [['confirm_save', 'save_all'], ['probe_focus', 'inspect_password_dialog'],
      ['dismiss_read_only_toast', 'inspect_state']]) {
      if (Object.hasOwn(request, key) && request.command !== command) throw Error(key + ' requires ' + command);
    }
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey}});
  },
  browserCode: task => makeStudioBrowserCode(runCollaboration, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runCollaboration, task, ...args),
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    const save = parameters.command === 'save_all';
    let required = Object.keys(outputByCommand[parameters.command]);
    if (parameters.command === 'inspect_publish' && output.web_services_available === false) {
      required = ['web_services_available', 'can_publish'];
    }
    if (parameters.command === 'inspect_password_dialog' && !parameters.probe_focus) {
      required = required.filter(key => key !== 'focus_probe');
    }
    if (output.command !== parameters.command || output.document_id !== parameters.document_id
      || output.workflow_id !== parameters.workflow_id || result.effect_possible !== save
      || required.some(key => !Object.hasOwn(output, key))
      || output.package_saved !== (save && output.saved_packages.length > 0)
      || (output.web_services_available === false && output.can_publish !== false)
      || (output.focus_probe && output.focus_probe.html_readonly !== false)) {
      throw Error('Collaboration workspace receipt differs from the admitted request');
    }
  },
  uncertainCode: 'COLLABORATION_WORKSPACE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and Studio state before repeating an unconfirmed Save All.',
};
