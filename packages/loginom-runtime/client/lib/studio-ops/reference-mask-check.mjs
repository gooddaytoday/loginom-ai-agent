import {makeAccessCode} from './access-manage.mjs';
import {prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {referenceMaskCheckInStudio} from './reference-mask-check-browser.mjs';

const id = STUDIO_ID_SCHEMA;
const name = {type: 'string', minLength: 1, maxLength: 240};
const text = {type: 'string', maxLength: 4096};
const actionKey = 'reference.mask.check';

export const referenceMaskCheckOp = {
  tool: {
    name: 'dock_reference_mask_check',
    description: 'Check the syntax of one existing package reference version mask in the Studio editor and cancel. Use the prepared writable consumer scenario and exactly one of name or hint_path. An empty version_mask is checked by Studio. See references/studio/reference-mask-check.md.',
    inputSchema: studioObjectSchema({
      operation_id: id, document_id: id, workflow_id: id, name, hint_path: text, version_mask: text,
    }, ['operation_id', 'document_id', 'workflow_id', 'version_mask']),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, capability: actionKey, revision: '1', timeout_ms: 30_000,
    output_schema: studioObjectSchema({
      document_id: id, workflow_id: id, action: {const: 'reference_mask_check'},
      version_mask: text, validation: {enum: ['valid', 'invalid_format', 'required']},
      reference: studioObjectSchema({name, hint_path: text, version_mask: text}),
      applied: {const: false}, package_saved: {const: false},
    }),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    if ((request.name === undefined) === (request.hint_path === undefined))
      throw Error('Provide exactly one of name or hint_path');
    return prepareStudioScenario(request, context, {extraTask: {writable: true, actionKey}});
  },
  browserCode: task => makeAccessCode(task, referenceMaskCheckInStudio),
  verifyCode: task => makeAccessCode(task, referenceMaskCheckInStudio, true),
  validateReceipt({parameters}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const out = outcome.output;
    const selector = parameters.name === undefined ? 'hint_path' : 'name';
    if (out.document_id !== parameters.document_id || out.workflow_id !== parameters.workflow_id
      || out.version_mask !== parameters.version_mask || out.reference[selector] !== parameters[selector]
      || outcome.effect_possible !== false || (out.validation === 'required') !== (out.version_mask === ''))
      throw Error('Reference mask check receipt differs from the admitted request');
  },
  uncertainCode: 'REFERENCE_MASK_CHECK_UNCONFIRMED',
  inspectInstruction: 'Inspect the original reference mask check and the current Studio view before making more changes.',
};
