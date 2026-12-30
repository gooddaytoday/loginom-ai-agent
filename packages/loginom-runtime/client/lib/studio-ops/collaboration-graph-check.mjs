import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {runGraphCheck, graphCheckInStudio} from './collaboration-graph-check-browser.mjs';

const actionKey = 'collaboration.graph_check';
const string = {type: 'string'};
const boolean = {type: 'boolean'};
const labels = {type: 'array', items: string};
const nullable = schema => ({oneOf: [schema, {const: null}]});
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};

export const collaborationGraphCheckOp = {
  mutates_package: false,
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_collaboration_graph_check',
    description: 'Read the active prepared Studio scenario’s package path, read-only mode, Save and Save As availability, visible graph labels and a matching visible warning. Optionally compare exact label counts by text. See references/studio/collaboration-graph-check.md.',
    inputSchema: studioObjectSchema({
      operation_id: {...STUDIO_ID_SCHEMA, description: 'Unique Dock operation ID. Use a fresh ID for a new observation.'},
      document_id: {...STUDIO_ID_SCHEMA, description: 'Exact document ID of the prepared active Studio scenario.'},
      workflow_id: {...STUDIO_ID_SCHEMA, description: 'Exact workflow ID of the prepared active Studio scenario.'},
      expected_labels: {...labels, description: 'Optional array of exact visible label strings. Order is ignored, repeats count, and [] expects an empty canvas.'},
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 15_000,
    output_schema: studioObjectSchema({
      ...identity, active_tab_tid: string, canvas_tid: string,
      package_ref: studioObjectSchema({path: nullable(string), persisted: boolean, read_only: boolean}),
      save_enabled: boolean, save_as_enabled: boolean, labels, label_count: {type: 'integer', minimum: 0},
      read_only_warning: nullable(string),
      comparison: nullable(studioObjectSchema({matches: boolean, missing_labels: labels, extra_labels: labels})),
      package_saved: {const: false},
    }),
  },
  prepare(request, context) {
    try {
      return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey}});
    } catch (error) {
      const metadata = context.studioWorkspace?.metadata;
      const state = metadata?.workspacePreparation?.state;
      if (!metadata?.workspaceReady || state?.status !== 'READY') {
        throw Error('No Studio scenario is prepared. Open and prepare the intended Studio 7.4.2 scenario, then use its document_id and workflow_id.', {cause: error});
      }
      if (state.document_id !== request.document_id || state.workflow_ref?.workflow_id !== request.workflow_id) {
        throw Error('The requested IDs do not match the prepared Studio scenario. Use both IDs from the preparation of the intended scenario.', {cause: error});
      }
      throw Error('Dock could not bind the request to its prepared Studio session. Check the connection to Studio 7.4.2 and prepare the intended scenario again.', {cause: error});
    }
  },
  browserCode: task => makeStudioBrowserCode(runGraphCheck, task, graphCheckInStudio, makeStudioReceipt, compareGraphLabels),
  validateReceipt({parameters, checkpoint}, {status, output, effect_possible}) {
    if (status !== 'SUCCEEDED') return;
    if (effect_possible || output.document_id !== parameters.document_id || output.workflow_id !== parameters.workflow_id
      || output.active_tab_tid !== checkpoint.workflowRef.tab_tid
      || output.canvas_tid !== checkpoint.workflowRef.prefix + ';ModelForm;cmpDiagram'
      || output.package_ref.path !== checkpoint.packagePath
      || output.package_ref.persisted !== (output.package_ref.path !== null)
      || output.label_count !== output.labels.length) {
      throw Error('Collaboration graph receipt differs from the prepared scenario');
    }
  },
  uncertainCode: 'COLLABORATION_GRAPH_UNCONFIRMED',
  inspectInstruction: 'Inspect the original Dock operation and confirm the Studio package menu is closed before a new observation.',
};

function compareGraphLabels(actual, expected) {
  if (expected === undefined) return null;
  const counts = new Map();
  for (const label of expected) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const label of actual) counts.set(label, (counts.get(label) ?? 0) - 1);

  const missing_labels = [];
  const extra_labels = [];
  for (const label of [...counts.keys()].sort()) {
    const count = counts.get(label);
    for (let index = 0; index < Math.abs(count); index++) {
      (count > 0 ? missing_labels : extra_labels).push(label);
    }
  }
  return {matches: missing_labels.length === 0 && extra_labels.length === 0, missing_labels, extra_labels};
}
