import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {collaborationContext, runCollaboration} from './collaboration-workspace-inspect.mjs';
import {collaborationAutosaveInStudio} from './collaboration-autosave-browser.mjs';

const actionKey = 'collaboration.autosave';
const command = {enum: ['read', 'configure', 'recovery_files']};
const bool = {type: 'boolean'};
const integer = {type: 'integer'};
const text = {type: 'string'};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command};
const fields = {
  ...identity, package_saved: {const: false},
  enabled: nullable(bool), period_minutes: nullable(integer), period_disabled: nullable(bool),
  button_pressed: nullable(bool), valid: nullable(bool), button_available: bool, applied: bool,
  package_path: text,
  files: {type: 'array', items: studioObjectSchema({
    kind: {enum: ['package', 'autosave', 'backup', 'autosave_backup']}, path: text,
    size_bytes: integer, modified_at: text,
  })},
};
const args = [makeStudioReceipt, collaborationContext, collaborationAutosaveInStudio];

export const collaborationAutosaveOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_collaboration_autosave',
    description: 'Read or explicitly configure the Studio autosave timer, or inspect recovery files for the prepared package. See references/studio/collaboration-session.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...identity, enabled: bool, period_minutes: {type: 'integer', description: 'An integer from 1 to 35000. Out-of-range integers return AUTOSAVE_INVALID_PERIOD; non-integers fail schema validation (REQUEST_REJECTED).'}, apply: bool,
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 20_000,
    output_schema: studioObjectSchema(fields, [...Object.keys(identity), 'package_saved']),
  },
  prepare(request, context) {
    const {command, enabled, period_minutes, apply} = request;
    if (command === 'configure' && typeof enabled !== 'boolean') throw Error('Provide enabled for configure');
    if (command !== 'configure' && [enabled, period_minutes, apply].some(value => value !== undefined)) {
      throw Error('Timer settings require configure');
    }
    const invalidPeriod = period_minutes !== undefined
      && (!Number.isInteger(period_minutes) || period_minutes < 1 || period_minutes > 35000);
    return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey, invalidPeriod}});
  },
  browserCode(task) {
    if (task.invalidPeriod) {
      const spec = {actionKey, status: 'NOT_APPLIED', code: 'AUTOSAVE_INVALID_PERIOD'};
      return `(${makeStudioReceipt})(${JSON.stringify(task)},${JSON.stringify(spec)})`;
    }
    return makeStudioBrowserCode(runCollaboration, task, ...args);
  },
  verifyCode: task => makeStudioVerifyCode(runCollaboration, task, ...args),
  validateReceipt({parameters, checkpoint}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    if (output.command !== parameters.command || output.document_id !== parameters.document_id
      || output.workflow_id !== parameters.workflow_id || output.package_saved !== false
      || result.effect_possible !== (parameters.command === 'configure' && parameters.apply !== false)
      || (parameters.command === 'recovery_files' && (output.package_path !== checkpoint.packagePath
        || !Array.isArray(output.files)))
      || (parameters.command === 'read' && typeof output.button_available !== 'boolean')
      || (parameters.command === 'configure' && (!output.button_available || output.applied !== (parameters.apply !== false)
        || (output.applied && (output.enabled !== parameters.enabled
          || (parameters.enabled && parameters.period_minutes !== undefined
            && output.period_minutes !== parameters.period_minutes)))))) {
      throw Error('Autosave receipt differs from the admitted request');
    }
  },
  uncertainCode: 'AUTOSAVE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and read the actual timer before attempting another change.',
};
