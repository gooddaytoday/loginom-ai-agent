import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {webServicesInStudio} from './web-services-browser.mjs';
import {webServicesForm, webServicesNavigate} from './web-services-form.mjs';

const key = 'web_services.registry';
const command = {enum: ['list', 'refresh', 'expand', 'collapse', 'navigate', 'add', 'edit', 'cancel_form',
  'update_publication', 'finish', 'cancel_finish']};
const navigation = {enum: ['show_in_published', 'open_package', 'reveal_in_explorer', 'open_node']};
const namespaceMode = {enum: ['common', 'package', 'package_version', 'custom']};
const text = {type: 'string', maxLength: 4096};
const bool = {type: 'boolean'};
const count = {type: 'integer', minimum: 0};
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command};
const string = {type: 'string'};
const nullableString = {oneOf: [string, {const: null}]};
const buttonState = studioObjectSchema({visible: bool, disabled: bool});
const menuFields = {btnEdit: buttonState, btnUpdatePublication: buttonState, btnFinish: buttonState};
const method = studioObjectSchema({
  global_node_id: nullableString, name: nullableString, file_name: nullableString,
  label: nullableString, comment: nullableString,
});
const publication = studioObjectSchema({
  name: nullableString, file_name: nullableString, file_age: nullableString,
  namespace: nullableString, version: nullableString, comment: nullableString,
  publish_mcp_server: bool, auto_refresh: bool, is_file_access: bool, icon_cls: nullableString,
  expanded: bool, child_count: count, children: {type: 'array', items: method},
});
const publicationForm = studioObjectSchema({
  namespace_mode: namespaceMode, namespace: string, publish_mcp_server: bool,
  auto_refresh: bool, auto_refresh_disabled: bool, file_locked: bool, file_name: nullableString,
});
const namespacePreview = studioObjectSchema({namespace_mode: namespaceMode, namespace: string});
const destination = studioObjectSchema({
  kind: navigation, file_name: string, global_node_id: string,
}, ['kind', 'file_name']);

function normalizePublishedName(stem) {
  return stem.replaceAll('-', '_');
}

async function runWebServices(page, task, runtime, poll, _evaluate, receipt, browser, form, navigate, normalize) {
  const serialized = JSON.stringify(task);
  const result = await page.evaluate(
    `(${browser})((${runtime})(${serialized}), ${serialized}, ${poll}, ${form}, ${navigate}, ${normalize})`,
  );
  return receipt(task, {
    ...result,
    actionKey: task.key,
    output: {
      document_id: task.documentId, workflow_id: task.parameters.workflow_id,
      command: task.parameters.command, package_saved: false, ...result.output,
    },
  });
}

export const webServicesOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_web_services',
    description: 'Before add, list or refresh without file_name. Check the exact path in publications[].file_name. ' +
      'List with file_name only for the context menu of exactly one existing publication. ' +
      'web_services_available: false means unavailable, never an empty registry. ' +
      'On add/cancel_form (form: add), set compare_namespace_modes: true for four previews. ' +
      'MCP verified in refreshed cell and reopened edit form. Apply/finish only on user request. ' +
      'Never saves packages. See references/studio/web-services.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...identity, file_name: text, name: text, namespace: text,
      namespace_mode: namespaceMode, custom_namespace: text, publish_mcp_server: bool,
      compare_namespace_modes: bool,
      package_source: {enum: ['open', 'file', 'packages_list']},
      form: {enum: ['add', 'edit']}, apply: bool, confirm: bool, navigation, global_node_id: text,
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 60_000,
    output_schema: studioObjectSchema({
      ...identity, package_saved: {const: false}, web_services_available: bool,
      empty: bool, publication_count: count, publications: {type: 'array', items: publication},
      buttons: studioObjectSchema({btnAdd: buttonState, btnRefresh: buttonState, ...menuFields}),
      menu: studioObjectSchema(menuFields), selection: {type: 'array', items: text},
      publication, form: publicationForm, destination,
      namespace_previews: {type: 'array', items: namespacePreview},
      mcp_cell: {enum: ['', '●']}, reopened_form: publicationForm,
      cancelled: bool, removed: bool, remaining_match_count: count, warning: text,
    }, [...Object.keys(identity), 'package_saved']),
  },
  prepare(request, context) {
    const {command, file_name: file, confirm, apply, form, navigation, global_node_id: node} = request;
    const editing = command === 'edit' || command === 'cancel_form' && form === 'edit';
    const adding = command === 'add' || command === 'cancel_form' && form === 'add';
    const formCommand = adding || editing;
    const finishing = command === 'finish' || command === 'cancel_finish';
    const navigating = command === 'navigate';
    const requiresFile = editing || finishing || navigating ||
      ['expand', 'collapse', 'update_publication'].includes(command);
    if (requiresFile && !file) throw Error('Provide exactly one file_name for this command');
    if (file !== undefined && (!/^\/[^\\\u0000-\u001f]+\.lgp$/i.test(file) ||
        file.slice(1).split('/').some(part => !part || part === '.' || part === '..') || /[*?]/.test(file))) {
      throw Error('file_name must be an exact absolute Studio .lgp path');
    }
    if (command === 'cancel_form' ? !form : form !== undefined) throw Error('Specify form only for cancel_form');
    if (command === 'finish' ? typeof confirm !== 'boolean'
      : confirm !== undefined && !(command === 'cancel_finish' && confirm === false)) {
      throw Error('finish requires explicit confirm and cancel_finish accepts only false');
    }
    if (navigating ? !navigation : navigation !== undefined) throw Error('Specify navigation only for navigate');
    if (navigation === 'open_node' ? !node : node !== undefined) throw Error('Provide global_node_id only for open_node');
    if ((!formCommand && ['apply', 'namespace_mode', 'custom_namespace', 'publish_mcp_server']
      .some(field => Object.hasOwn(request, field))) || command === 'cancel_form' && apply === true ||
      !adding && request.package_source !== undefined) throw Error('Unexpected publication form parameters');
    if ((request.namespace_mode === 'custom') !== (request.custom_namespace !== undefined)) {
      throw Error('Provide custom_namespace exactly when namespace_mode is custom');
    }
    if (request.compare_namespace_modes !== undefined &&
        (!adding || !file || request.namespace_mode !== 'custom')) {
      throw Error('compare_namespace_modes requires an add form, file_name and a custom namespace');
    }
    if (!requiresFile && !adding && command !== 'list' && file !== undefined ||
        (request.name !== undefined || request.namespace !== undefined) && (!file || adding)) {
      throw Error('Specify the identity of an existing publication only for a targeted command');
    }
    const prepared = prepareStudioScenario(request, context, {writable: formCommand || finishing ||
      command === 'update_publication', extraTask: {key}});
    if (adding && !file && (prepared.checkpoint.packagePath || request.package_source === 'file')) {
      throw Error('Provide file_name when adding a saved .lgp');
    }
    return prepared;
  },
  browserCode: task => makeStudioBrowserCode(runWebServices, task,
    makeStudioReceipt, webServicesInStudio, webServicesForm, webServicesNavigate, normalizePublishedName),
  verifyCode: task => `async page=>${makeStudioBrowserCode(runWebServices, {...task, verifyOnly: true},
    makeStudioReceipt, webServicesInStudio, webServicesForm, webServicesNavigate, normalizePublishedName)}`,
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    const {command, form, confirm, apply, navigation, file_name: file} = parameters;
    const removed = command === 'finish' && confirm === true;
    const finishing = command === 'finish' || command === 'cancel_finish';
    const formCommand = command === 'add' || command === 'edit' || command === 'cancel_form';
    const cancelled = command === 'cancel_form' || apply === false;
    const writing = removed || formCommand && !cancelled || command === 'update_publication';
    const selectedPublication = ['expand', 'collapse', 'update_publication'].includes(command) ||
      formCommand && !cancelled;
    const mcp = parameters.publish_mcp_server;
    if (formCommand && !cancelled && mcp !== undefined &&
        (output.mcp_cell !== (mcp ? '●' : '') || output.publication?.publish_mcp_server !== mcp ||
          output.reopened_form?.file_name !== file || output.reopened_form.file_locked !== true ||
          output.reopened_form.publish_mcp_server !== mcp)) {
      throw Error('Web Services result does not verify the requested MCP setting');
    }
    if (parameters.compare_namespace_modes === true &&
        (output.namespace_previews?.map(item => item.namespace_mode).join(',') !==
          'custom,common,package,package_version,custom' ||
          output.namespace_previews[3].namespace !== output.namespace_previews[4].namespace ||
          output.form?.namespace !== parameters.custom_namespace)) {
      throw Error('Web Services result does not verify the namespace comparison');
    }
    if (typeof output.web_services_available !== 'boolean' || command !== 'list' && !output.web_services_available ||
        writing !== result.effect_possible ||
        finishing && (output.cancelled !== !removed || output.removed !== removed ||
          output.remaining_match_count !== (removed ? 0 : 1)) ||
        formCommand && (output.form?.file_name !== (file ?? null) ||
          (command === 'edit' || form === 'edit') && output.form.file_locked !== true ||
          cancelled && output.cancelled !== true) ||
        selectedPublication && output.publication?.file_name !== file ||
        navigation && (output.destination?.file_name !== file || output.destination.kind !== navigation ||
          navigation === 'open_node' && output.destination.global_node_id !== parameters.global_node_id)) {
      throw Error('Web Services result does not verify the requested command');
    }
    if (output.command !== parameters.command || output.document_id !== parameters.document_id ||
        output.workflow_id !== parameters.workflow_id || output.package_saved !== false) {
      throw Error('Web Services receipt differs from the admitted request');
    }
  },
  redactForLog: outcome => ({...outcome, output: {command: outcome.output?.command}}),
  uncertainCode: 'WEB_SERVICES_UNCONFIRMED',
  inspectInstruction: 'Inspect the original receipt and publication registry before repeating the request.',
};
