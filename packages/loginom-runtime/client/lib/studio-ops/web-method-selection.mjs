import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {selectWebMethodInStudio} from './web-method-selection-browser.mjs';

const actionKey = 'web_services.method_selection';
const id = STUDIO_ID_SCHEMA;
const path = {type: 'string', maxLength: 4096};
const commands = ['btnAdd', 'btnRefresh', 'btnEdit', 'btnUpdatePublication', 'btnFinish'];
const identity = {document_id: id, workflow_id: id, file_name: path, global_node_id: id};
const bool = {type: 'boolean'};
const button = studioObjectSchema({visible: bool, disabled: bool});
const observation = studioObjectSchema({
  selection: {type: 'array', items: studioObjectSchema({
    file_name: path, leaf: bool, global_node_id: {oneOf: [{type: 'string'}, {const: null}]},
  })},
  buttons: studioObjectSchema(Object.fromEntries(commands.map(name => [name, button]))),
});

async function run(page, task, runtime, poll, _evaluate, receipt, browser, buttons) {
  const serialized = JSON.stringify(task);
  const result = await page.evaluate(`(${browser})((${runtime})(${serialized}), ${serialized}, ${poll}, ${JSON.stringify(buttons)})`);
  return receipt(task, {...result, actionKey: task.actionKey});
}

export const webMethodSelectionOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_web_method_selection',
    description: 'Click a published Web Services method and then its own publication root. Use the exact ' +
      'publication file_name and method global_node_id from the registry. Read the actual selection and the five ' +
      'toolbar controls after each click, then return to the prepared scenario. See references/studio/web-method-selection.md.',
    inputSchema: studioObjectSchema({operation_id: id, ...identity}),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, capability: actionKey, revision: '1', timeout_ms: 30_000,
    output_schema: studioObjectSchema({
      ...identity, after_method: observation, after_root: observation,
      registry_unchanged: {const: true}, workflow_restored: {const: true}, package_saved: {const: false},
    }),
  },
  prepare(request, context) {
    const file = request.file_name;
    if (!/^\/[^\\\u0000-\u001f]+\.lgp$/i.test(file) ||
        file.slice(1).split('/').some(part => !part || part === '.' || part === '..') || /[*?]/.test(file)) {
      throw Error('file_name must be an exact absolute Studio .lgp path');
    }
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey}});
  },
  browserCode: task => makeStudioBrowserCode(run, task, makeStudioReceipt, selectWebMethodInStudio, commands),
  verifyCode: task => makeStudioVerifyCode(run, task, makeStudioReceipt, selectWebMethodInStudio, commands),
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    const [root] = output.after_root.selection;
    if (Object.keys(identity).some(name => output[name] !== parameters[name]) ||
        output.after_root.selection.length !== 1 || root.file_name !== parameters.file_name ||
        root.leaf !== false || root.global_node_id !== null || result.effect_possible !== false) {
      throw Error('Web Services selection receipt differs from the admitted request');
    }
  },
  redactForLog: outcome => ({...outcome, output: {registry_unchanged: outcome.output?.registry_unchanged}}),
  uncertainCode: 'WEB_METHOD_SELECTION_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and Studio scenario before trying another selection.',
};
